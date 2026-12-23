// Lead processing used by the Azure Function `processLead` (src/functions/processLead.ts)
// and by local-runner's in-memory queue. Keep this file free of Azure code:
// it receives a plain message and a TypeORM DataSource.
//
// A lead is identified by its source:
//   ConstructConnect (payload.source = 'cc')  -> ccpi_project_id
//   public source    (payload.source = 'public') -> dedupe_key = standardized address + cleaned title (public_lead_id = its SHA-1 prefix)
//
// New project:      map -> run the rules -> in ONE transaction write the lead (status from the deciding rule),
//                   its rule_evaluation and one rule_evaluation_detail per rule that ran.
// Existing project: a lead in a final status (Converted, Won, Lost, Rejected, Ignored) is left alone. A project whose hash equals the one
//                   stored for its source (lead.source_hashes) is unchanged. Otherwise the new values are merged
//                   field by field (merge rule M6, ConstructConnect wins), every change is logged in lead_field_change, and when something
//                   changed the rules run again (rule_evaluation trigger 'recheck') and the status is updated.
//                   A public lead that ConstructConnect now has is taken over: ccpi_project_id is set and source becomes 'cc'.
// Any error is thrown, so the queue retries the message and dead-letters it after the max delivery count.
import {
  LeadEntity,
  LeadFieldChangeEntity,
  PayloadEntity,
  RuleEvaluationDetailEntity,
  RuleEvaluationEntity,
  isFinalLeadStatus,
  isUniqueViolation,
  leadKeyOfProject,
  projectHash,
  methodLogger,
  randomId,
  type CcpiProject,
  type Lead,
  type LeadFieldChange,
  type LeadKey,
  type LeadMessage,
  type LeadSource,
  type LeadStatus,
  type Logger,
  type RuleEvaluation,
  type RuleEvaluationDetail,
} from '@opportunity-app/shared';
import { ENGINE_VERSION, evaluateProject, getRuleSet, type Decision, type EvaluationResult, type FactOverrides } from 'rules-engine';
import type { DataSource, EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { mapLead } from './mapLead.js';
import { CC_RANK, QUALITY_RANK, initialFieldSources, mergeLead, overlayProject, type IncomingSource, type MappedLead } from './mergeLead.js';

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
  /** Fields were written and the rules ran again. `takeover`: a public lead that ConstructConnect now has. */
  | { outcome: 'updated'; leadId: number; evaluationId: number; status: LeadStatus; decision: Decision; changed: string[]; takeover: boolean }
  /** Nothing to write (same values, or only alternates kept for review). */
  | { outcome: 'unchanged'; leadId: number; alternates: number }
  /** The lead is in a final status and is never updated. */
  | { outcome: 'skipped'; leadId: number; reason: 'final_status'; status: LeadStatus };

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

function evaluationRow(
  id: number,
  leadId: number,
  message: LeadMessage,
  source: LeadSource,
  trigger: RuleEvaluation['trigger'],
  r: EvaluationResult,
  at: Date,
): RuleEvaluation {
  const ccpi = message.project.ccpiProjectId;
  return {
    id,
    leadId,
    payloadId: message.payloadId,
    ccpiProjectId: typeof ccpi === 'number' ? ccpi : null,
    source,
    transmissionId: message.transmissionId ?? null,
    trigger,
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

/** Office name the rules found closest to the site (lookup `nearest_office`), or null. */
function nearestOfficeOf(lookups: Record<string, unknown>): string | null {
  const office = (lookups.nearest_office as { office?: unknown } | undefined)?.office;
  return typeof office === 'string' && office ? office : null;
}

/** The lead this project belongs to, if any. A ConstructConnect project also finds a public lead with the same key (takeover). */
async function findExisting(ds: DataSource, source: LeadSource, ccpiProjectId: number | null, key: LeadKey | null): Promise<Lead | null> {
  const leads = ds.getRepository(LeadEntity);
  if (source === 'cc') {
    const byId = ccpiProjectId === null ? null : await leads.findOneBy({ ccpiProjectId });
    if (byId) return byId;
    const byKey = key ? await leads.findOneBy({ dedupeKey: key.dedupeKey }) : null;
    return byKey && byKey.source === 'public' ? byKey : null;
  }
  return key ? leads.findOneBy({ dedupeKey: key.dedupeKey }) : null;
}

/** Rows of a rule evaluation, inserted in chunks. */
async function insertEvaluation(m: EntityManager, evaluation: RuleEvaluation, result: EvaluationResult): Promise<void> {
  await m.getRepository(RuleEvaluationEntity).insert(evaluation as QueryDeepPartialEntity<RuleEvaluation>);
  const details = detailRows(evaluation.id, result);
  for (let i = 0; i < details.length; i += DETAIL_CHUNK) {
    await m.getRepository(RuleEvaluationDetailEntity).insert(details.slice(i, i + DETAIL_CHUNK) as QueryDeepPartialEntity<RuleEvaluationDetail>[]);
  }
}

/**
 * Runs the rules for one project and stores or updates the lead with its audit trail (see the header).
 */
export async function processLead(
  ds: DataSource,
  message: LeadMessage,
  baseLog: Logger,
  options: ProcessLeadOptions = {},
): Promise<ProcessLeadResult> {
  const log = methodLogger(baseLog, 'Lead', 'processLead');
  const { lead: mapped, invalidFields } = mapLead(message.project, message.payloadId);

  // Everything that can fail on bad data or rules happens before any write.
  const payload = await ds.getRepository(PayloadEntity).findOne({ where: { id: message.payloadId }, select: { id: true, source: true, batchStartTime: true } });
  if (!payload) throw new Error(`Payload ${message.payloadId} not found`);
  const source: LeadSource = payload.source === 'public' ? 'public' : 'cc';
  const key = leadKeyOfProject(message.project);
  const hash = projectHash(message.project);
  const ccpiProjectId = mapped.ccpiProjectId;
  if (source === 'cc' && ccpiProjectId === null) throw new Error(`ConstructConnect project in payload ${message.payloadId} has no ccpiProjectId`);
  if (source === 'public' && !key) throw new Error(`Public project in payload ${message.payloadId} has no title to identify it`);
  const ctx = { payloadId: message.payloadId, source, ccpiProjectId, publicLeadId: key?.publicLeadId ?? null };
  if (invalidFields.length) log.warn({ ...ctx, invalidFields }, 'Lead fields not converted: stored as null');

  const ruleSet = await getRuleSet(ds, baseLog, options.ruleCacheMs);
  const now = options.now ?? new Date();
  const incoming: IncomingSource = {
    source,
    rank: source === 'cc' ? CC_RANK : QUALITY_RANK[message.publicSource?.quality ?? 'record'],
    publicSource: message.publicSource?.name,
    at: now,
    payloadId: message.payloadId,
  };
  const evaluate = (project: CcpiProject) =>
    evaluateProject(ruleSet, { project, source, sourceSeenAt: payload.batchStartTime, facts: options.facts?.(project), cityCentre: message.cityCentre, now }, baseLog);

  for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
    const existing = await findExisting(ds, source, ccpiProjectId, key);
    if (existing) return updateExisting(ds, existing, mapped, message, incoming, hash, ctx, evaluate, baseLog);

    // New lead. A ConstructConnect lead keeps the key only when no other lead has it (the key then still lets a later public item find it).
    const leadKeyForRow = source === 'public' || !key || !(await ds.getRepository(LeadEntity).existsBy({ dedupeKey: key.dedupeKey })) ? key : null;
    const result = evaluate(message.project);
    const status = leadStatusFor(result.decision);
    const leadId = randomId();
    const evaluationId = randomId();
    const at = new Date();
    try {
      await ds.transaction(async (m) => {
        // Push columns are left out: the database defaults apply (push_status = 'NotPushed').
        const row = {
          ...mapped,
          id: leadId,
          source,
          dedupeKey: leadKeyForRow?.dedupeKey ?? null,
          publicLeadId: leadKeyForRow?.publicLeadId ?? null,
          fieldSources: initialFieldSources(mapped, incoming),
          sourceHashes: { [source]: hash },
          status,
          nearestOffice: nearestOfficeOf(result.lookupValues),
          ruleDecisionId: evaluationId,
          creationDate: at,
          lastUpdateDate: at,
        };
        // jsonb columns need the full-row cast (open-ended JSON values).
        await m.getRepository(LeadEntity).insert(row as QueryDeepPartialEntity<Lead>);
        await insertEvaluation(m, evaluationRow(evaluationId, leadId, message, source, 'new', result, at), result);
      });
      log.info(
        {
          ...ctx, leadId, evaluationId, status, decision: result.decision.ruleName, reason: result.decision.reason,
          leadScore: result.leadScore, confidenceScore: result.confidenceScore, flags: result.flags, rulesRun: result.runs.length,
        },
        `Lead created with status ${status}: rules decided and the audit was stored`,
      );
      return { outcome: 'created', leadId, evaluationId, status, decision: result.decision };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Either the project was stored meanwhile (another delivery: the next loop updates it), or a random id collided.
      log.warn({ ...ctx, attempt }, 'unique violation on insert: looking the lead up again, otherwise retrying with new ids');
    }
  }
  throw new Error(`Could not allocate unique lead / evaluation ids after ${MAX_ID_ATTEMPTS} attempts`);
}

async function updateExisting(
  ds: DataSource,
  existing: Lead,
  mapped: MappedLead,
  message: LeadMessage,
  incoming: IncomingSource,
  hash: string,
  ctx: Record<string, unknown>,
  evaluate: (project: CcpiProject) => EvaluationResult,
  baseLog: Logger,
): Promise<ProcessLeadResult> {
  const log = methodLogger(baseLog, 'Lead', 'updateExisting');
  const leadCtx = { ...ctx, leadId: existing.id, storedSource: existing.source, storedStatus: existing.status };

  if (isFinalLeadStatus(existing.status)) {
    log.info(leadCtx, `Lead not updated: its status ${existing.status} is final`);
    return { outcome: 'skipped', leadId: existing.id, reason: 'final_status', status: existing.status };
  }

  // The same project as last time from this source: nothing to compare (also covers a message delivered twice).
  if (existing.sourceHashes?.[incoming.source] === hash) {
    log.debug(leadCtx, 'Lead unchanged: the project has the same hash as the one stored for this source');
    return { outcome: 'unchanged', leadId: existing.id, alternates: 0 };
  }

  const merge = mergeLead(existing, mapped, incoming);
  const sourceHashes = { ...(existing.sourceHashes ?? {}), [incoming.source]: hash };
  const takeover = incoming.source === 'cc' && existing.source === 'public';
  const changeRows = (m: EntityManager) =>
    m.getRepository(LeadFieldChangeEntity).insert(merge.changes.map((c) => ({ ...c, leadId: existing.id })) as QueryDeepPartialEntity<LeadFieldChange>[]);

  if (merge.written.length === 0 && !takeover) {
    // The project differs from last time (the hash), but nothing is written: the hash is remembered so it is not compared again.
    await ds.transaction(async (m) => {
      await m.getRepository(LeadEntity).update({ id: existing.id }, { sourceHashes } as QueryDeepPartialEntity<Lead>);
      if (merge.changes.length > 0) await changeRows(m);
    });
    if (merge.changes.length > 0) {
      log.info({ ...leadCtx, alternates: merge.changes.length, fields: merge.changes.map((c) => `${c.field}:${c.kind}`) }, 'Lead unchanged: incoming values kept as alternates for review');
    } else {
      log.debug(leadCtx, 'Lead unchanged: the incoming values equal the stored ones (the project differs only in parts the lead does not store)');
    }
    return { outcome: 'unchanged', leadId: existing.id, alternates: merge.changes.length };
  }

  // Something changed: run the rules on what the lead now holds.
  const merged = { ...existing, ...merge.updates, ...(takeover && { ccpiProjectId: mapped.ccpiProjectId, source: 'cc' as const }) } as Lead;
  const result = evaluate(overlayProject(message.project, merged) as CcpiProject);
  const status = leadStatusFor(result.decision);
  const evaluationId = randomId();
  const at = new Date();
  await ds.transaction(async (m) => {
    const update = {
      ...merge.updates,
      ...(takeover && { ccpiProjectId: mapped.ccpiProjectId, source: 'cc' }),
      fieldSources: { ...(existing.fieldSources ?? {}), ...merge.fieldSources },
      sourceHashes,
      status,
      nearestOffice: nearestOfficeOf(result.lookupValues),
      ruleDecisionId: evaluationId,
      payloadId: message.payloadId,
      lastUpdateDate: at,
    };
    await m.getRepository(LeadEntity).update({ id: existing.id }, update as QueryDeepPartialEntity<Lead>);
    if (merge.changes.length > 0) await changeRows(m);
    await insertEvaluation(m, evaluationRow(evaluationId, existing.id, message, incoming.source, 'recheck', result, at), result);
  });
  log.info(
    {
      ...leadCtx, evaluationId, status, takeover, changed: merge.written, alternates: merge.changes.length - merge.written.length,
      decision: result.decision.ruleName, leadScore: result.leadScore, confidenceScore: result.confidenceScore,
    },
    `Lead updated${takeover ? ' (public lead taken over by ConstructConnect)' : ''}: fields merged, rules ran again, status ${status}`,
  );
  return { outcome: 'updated', leadId: existing.id, evaluationId, status, decision: result.decision, changed: merge.written, takeover };
}
