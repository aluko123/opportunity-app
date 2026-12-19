// Lead processing used by the Azure Function `processLead` (src/functions/processLead.ts)
// and by local-runner's in-memory queue. Keep this file free of Azure code:
// it receives a plain message and a TypeORM DataSource.
//
// Flow: map the project -> run the rules (rules-engine) -> in ONE transaction write the lead (status from the
// deciding rule), its rule_evaluation and one rule_evaluation_detail per rule that ran.
// Any error is thrown, so the queue retries the message and dead-letters it after the max delivery count.
import {
  LeadEntity,
  PayloadEntity,
  RuleEvaluationDetailEntity,
  RuleEvaluationEntity,
  isUniqueViolation,
  methodLogger,
  randomId,
  type CcpiProject,
  type Lead,
  type LeadMessage,
  type LeadStatus,
  type Logger,
  type RuleEvaluation,
  type RuleEvaluationDetail,
} from '@opportunity-app/shared';
import { ENGINE_VERSION, evaluateProject, getRuleSet, type Decision, type EvaluationResult, type FactOverrides } from 'rules-engine';
import type { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { mapLead } from './mapLead.js';

const MAX_ID_ATTEMPTS = 10;
const DETAIL_CHUNK = 200;

export interface ProcessLeadOptions {
  /**
   * Values for engine / ai calculated fields the engine cannot work out from the JSON yet
   * (client relationship, AI-extracted facts, ...). local-runner passes mock values; Azure passes none.
   */
  facts?: (project: CcpiProject) => FactOverrides | undefined;
  /** How long the loaded rule set is reused (default 5 minutes). */
  ruleCacheMs?: number;
  now?: Date;
}

export type ProcessLeadResult =
  | { outcome: 'created'; leadId: number; evaluationId: number; status: LeadStatus; decision: Decision }
  | { outcome: 'exists' };

/**
 * Lead status from the deciding rule:
 *   action exclude -> Stop
 *   action keep    -> outcome stop -> Stop, early_stage -> Early, research -> Research, push -> Send
 */
export function leadStatusFor(decision: Pick<Decision, 'action' | 'outcome'>): LeadStatus {
  if (decision.action === 'exclude') return 'Stop';
  switch (decision.outcome) {
    case 'stop':
      return 'Stop';
    case 'early_stage':
      return 'Early';
    case 'research':
      return 'Research';
    case 'push':
      return 'Send';
  }
}

function evaluationRow(id: number, leadId: number, message: LeadMessage, source: 'cc' | 'public', r: EvaluationResult, at: Date): RuleEvaluation {
  return {
    id,
    leadId,
    payloadId: message.payloadId,
    ccpiProjectId: Number(message.project.ccpiProjectId),
    source,
    transmissionId: message.transmissionId ?? null,
    trigger: 'new',
    evaluationStatus: 'completed',
    action: r.decision.action,
    outcome: r.decision.outcome,
    reason: r.decision.reason,
    decisionRuleId: r.decision.ruleId,
    decisionRuleVersion: r.decision.ruleVersion,
    leadScore: r.leadScore,
    confidenceScore: r.confidenceScore,
    factorPoints: r.factorPoints,
    flags: r.flags,
    derivedValues: r.derived,
    settingsUsed: r.settingsUsed,
    lookupValues: r.lookupValues,
    factsChanged: true,
    engineVersion: ENGINE_VERSION,
    durationMs: r.durationMs,
    error: null,
    evaluatedAt: at,
  };
}

function detailRows(evaluationId: number, r: EvaluationResult): RuleEvaluationDetail[] {
  return r.runs.map((run) => ({
    evaluationId,
    ruleKind: run.ruleKind,
    calculatedFieldId: run.ruleKind === 'calculated_field' ? run.ruleId : null,
    calculatedFieldVersion: run.ruleKind === 'calculated_field' ? run.ruleVersion : null,
    qualificationRuleId: run.ruleKind === 'qualification_rule' ? run.ruleId : null,
    qualificationRuleVersion: run.ruleKind === 'qualification_rule' ? run.ruleVersion : null,
    scoringRuleId: run.ruleKind === 'scoring_rule' ? run.ruleId : null,
    scoringRuleVersion: run.ruleKind === 'scoring_rule' ? run.ruleVersion : null,
    ruleName: run.ruleName,
    executionOrder: run.executionOrder,
    matched: run.matched,
    result: run.result,
    inputs: run.inputs,
    error: null,
  }));
}

/**
 * Runs the rules for one project and stores the lead with its audit trail.
 * A lead that already exists for the ccpi_project_id is logged and treated as successful (no rules run).
 */
/** Office name the rules found closest to the site (lookup `nearest_office`), or null. */
function nearestOfficeOf(lookups: Record<string, unknown>): string | null {
  const office = (lookups.nearest_office as { office?: unknown } | undefined)?.office;
  return typeof office === 'string' && office ? office : null;
}

export async function processLead(
  ds: DataSource,
  message: LeadMessage,
  baseLog: Logger,
  options: ProcessLeadOptions = {},
): Promise<ProcessLeadResult> {
  const log = methodLogger(baseLog, 'Lead', 'processLead');
  const leads = ds.getRepository(LeadEntity);
  const { lead, invalidFields } = mapLead(message.project, message.payloadId);
  const ctx = { payloadId: message.payloadId, ccpiProjectId: lead.ccpiProjectId };
  if (invalidFields.length) log.warn({ ...ctx, invalidFields }, 'Lead fields not converted: stored as null');

  if (await leads.existsBy({ ccpiProjectId: lead.ccpiProjectId })) {
    log.info(ctx, 'Lead already exists: message treated as successful, rules not run again');
    return { outcome: 'exists' };
  }

  // Everything that can fail on bad data or rules happens here, before any write.
  const payload = await ds.getRepository(PayloadEntity).findOne({ where: { id: message.payloadId }, select: { id: true, source: true, batchStartTime: true } });
  if (!payload) throw new Error(`Payload ${message.payloadId} not found for project ${lead.ccpiProjectId}`);
  const source = payload.source === 'public' ? 'public' : 'cc';
  const ruleSet = await getRuleSet(ds, baseLog, options.ruleCacheMs);
  const now = options.now ?? new Date();
  const result = evaluateProject(
    ruleSet,
    { project: message.project, source, sourceSeenAt: payload.batchStartTime, facts: options.facts?.(message.project), now },
    baseLog,
  );
  const status = leadStatusFor(result.decision);

  for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
    const leadId = randomId();
    const evaluationId = randomId();
    const at = new Date();
    try {
      await ds.transaction(async (m) => {
        // Push columns are left out: the database defaults apply (push_status = 'NotPushed').
        const row = { ...lead, id: leadId, status, nearestOffice: nearestOfficeOf(result.lookupValues), ruleDecisionId: evaluationId, creationDate: at, lastUpdateDate: at };
        // jsonb columns need the full-row cast (open-ended JSON values).
        await m.getRepository(LeadEntity).insert(row as QueryDeepPartialEntity<Lead>);
        await m.getRepository(RuleEvaluationEntity).insert(evaluationRow(evaluationId, leadId, message, source, result, at) as QueryDeepPartialEntity<RuleEvaluation>);
        const details = detailRows(evaluationId, result);
        for (let i = 0; i < details.length; i += DETAIL_CHUNK) {
          await m.getRepository(RuleEvaluationDetailEntity).insert(details.slice(i, i + DETAIL_CHUNK) as QueryDeepPartialEntity<RuleEvaluationDetail>[]);
        }
      });
      log.info(
        {
          ...ctx,
          leadId,
          evaluationId,
          status,
          decision: result.decision.ruleName,
          reason: result.decision.reason,
          leadScore: result.leadScore,
          confidenceScore: result.confidenceScore,
          flags: result.flags,
          rulesRun: result.runs.length,
        },
        `Lead created with status ${status}: rules decided and the audit was stored`,
      );
      return { outcome: 'created', leadId, evaluationId, status, decision: result.decision };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Either the project was stored meanwhile (another delivery), or a random id collided.
      if (await leads.existsBy({ ccpiProjectId: lead.ccpiProjectId })) {
        log.info(ctx, 'Lead already exists: message treated as successful');
        return { outcome: 'exists' };
      }
      log.warn({ ...ctx, attempt }, 'random id collision on insert, retrying with new ids');
    }
  }
  throw new Error(`Could not allocate unique lead / evaluation ids after ${MAX_ID_ATTEMPTS} attempts`);
}
