import { methodLogger, territoryCovers, type CcpiProject, type CityCentre, type Logger, type RuleAction, type RuleKind, type RuleOutcome } from '@opportunity-app/shared';
import type { CompiledExpression } from './expressions.js';
import { ENGINE_FACTS, type FactContext, type FactOverrides } from './facts.js';
import type { CompiledQualificationRule, RuleSet } from './ruleSet.js';

export const ENGINE_VERSION = '0.1.0';

export class RuleEvaluationError extends Error {
  constructor(
    message: string,
    readonly ruleKind: RuleKind,
    readonly ruleName: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface EvaluationInput {
  project: CcpiProject;
  source: 'cc' | 'public';
  /** When the source last returned the project (ConstructConnect: payload batch_start_time). */
  sourceSeenAt?: Date;
  /** Values for engine / ai fields that the engine cannot calculate itself. */
  facts?: FactOverrides;
  /** Where distance is measured from when the project has no coordinates (M4: "or the city centre"). */
  cityCentre?: CityCentre;
  now?: Date;
}

/** One rule or calculated field that ran; becomes a rule_evaluation_detail row. */
export interface RuleRun {
  ruleKind: RuleKind;
  ruleId: number;
  ruleVersion: number;
  ruleName: string;
  executionOrder: number;
  matched: boolean | null;
  result: unknown;
  inputs: Record<string, unknown> | null;
}

export interface Decision {
  ruleId: number;
  ruleVersion: number;
  ruleName: string;
  stepCode: string;
  action: RuleAction;
  outcome: RuleOutcome;
  reason: string;
}

export interface EvaluationResult {
  decision: Decision;
  /** Matching rules that did not stop evaluation (e.g. f4 unknown, f5 early stage). */
  flags: string[];
  leadScore: number | null;
  confidenceScore: number | null;
  factorPoints: Record<string, number>;
  derived: Record<string, unknown>;
  settingsUsed: Record<string, { version: number; value: unknown }>;
  lookupValues: Record<string, unknown>;
  runs: RuleRun[];
  durationMs: number;
}

const toInt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
/** JSON-safe copy of a value for the audit (undefined -> null). */
const auditValue = (v: unknown) => (v === undefined ? null : v);

/**
 * Runs the rule set against one project:
 *   1. calculated fields (before_rules) in execution_order
 *   2. qualification rules before scoring; the first matching stop_on_match rule decides
 *   3. scoring rules: per factor MAX or SUM of matching points, capped at max_points
 *   4. calculated fields (after_scoring): lead_score, confidence_score
 *   5. score gates, unless step 2 already decided
 * Any expression error throws RuleEvaluationError. If no rule decides, it throws too (fail safe, never guess).
 */
export function evaluateProject(ruleSet: RuleSet, input: EvaluationInput, baseLog: Logger): EvaluationResult {
  const log = methodLogger(baseLog, 'RulesEngine', 'evaluateProject');
  const started = Date.now();
  const now = input.now ?? new Date();
  const settings = Object.fromEntries(Object.entries(ruleSet.settings).map(([k, s]) => [k, s.value]));
  // A project is judged by its own source: a 'cc,public' row enables the state for both, a 'cc' row only for ConstructConnect.
  const enabledStates = ruleSet.territoryStates.filter((s) => s.enabled && territoryCovers(s.source, input.source)).map((s) => s.stateCode.trim());
  const ref = { enabled_states: enabledStates };
  const derived: Record<string, unknown> = {};
  const scores: Record<string, number> = {};
  const ctx = { project: input.project, derived, settings, ref, scores };
  const lookups: Record<string, unknown> = { enabled_states: enabledStates };
  const factCtx: FactContext = { project: input.project, source: input.source, derived, settings, ruleSet, sourceSeenAt: input.sourceSeenAt, cityCentre: input.cityCentre, now, lookups };
  const runs: RuleRun[] = [];
  const ccpiProjectId = input.project.ccpiProjectId;

  const run = (kind: RuleKind, name: string, c: CompiledExpression) => {
    try {
      return c.expression.evalSync(ctx) as unknown;
    } catch (err) {
      throw new RuleEvaluationError(`${kind} "${name}" failed for project ${ccpiProjectId}: ${(err as Error).message}`, kind, name, { cause: err });
    }
  };
  const inputsOf = (c: CompiledExpression) => {
    const out: Record<string, unknown> = {};
    for (const p of c.paths) {
      try {
        out[p] = auditValue(ruleSet.jexl.evalSync(p, ctx));
      } catch {
        out[p] = null;
      }
    }
    return out;
  };

  const calc = (phase: 'before_rules' | 'after_scoring') => {
    for (const f of ruleSet.fields.filter((x) => x.evaluationPhase === phase)) {
      let value: unknown;
      let inputs: Record<string, unknown>;
      if (f.valueSource === 'formula' && f.compiled) {
        value = run('calculated_field', f.name, f.compiled);
        inputs = inputsOf(f.compiled);
      } else {
        // An override counts when it is set (null included); undefined means "not supplied".
        const fromOverride = input.facts !== undefined && input.facts[f.name] !== undefined;
        let builtIn: unknown;
        if (!fromOverride && f.valueSource === 'engine' && ENGINE_FACTS[f.name]) {
          try {
            builtIn = ENGINE_FACTS[f.name]!(factCtx);
          } catch (err) {
            throw new RuleEvaluationError(`calculated_field "${f.name}" failed for project ${ccpiProjectId}: ${(err as Error).message}`, 'calculated_field', f.name, { cause: err });
          }
        }
        value = fromOverride ? input.facts![f.name] : builtIn !== undefined ? builtIn : f.defaultValue;
        inputs = { value_source: f.valueSource, from: fromOverride ? 'override' : builtIn !== undefined ? 'engine' : 'default' };
      }
      derived[f.name] = value ?? null;
      runs.push({ ruleKind: 'calculated_field', ruleId: f.id, ruleVersion: f.version, ruleName: f.name, executionOrder: f.executionOrder, matched: null, result: auditValue(value), inputs });
    }
  };

  const flags: string[] = [];
  let decisionRule: CompiledQualificationRule | undefined;
  const qualify = (rules: CompiledQualificationRule[]) => {
    for (const r of rules) {
      const matched = run('qualification_rule', r.name, r.compiled) === true;
      runs.push({ ruleKind: 'qualification_rule', ruleId: r.id, ruleVersion: r.version, ruleName: r.name, executionOrder: r.executionOrder, matched, result: matched ? { action: r.action, outcome: r.outcome } : null, inputs: inputsOf(r.compiled) });
      if (!matched) continue;
      if (r.stopOnMatch) {
        decisionRule = r;
        return;
      }
      flags.push(r.name);
    }
  };

  // 1-2
  calc('before_rules');
  qualify(ruleSet.preScoreRules);

  // 3. Scores are always calculated so stopped projects still show them.
  const points: Record<string, number> = {};
  for (const r of ruleSet.scoringRules) {
    const matched = run('scoring_rule', r.name, r.compiled) === true;
    runs.push({ ruleKind: 'scoring_rule', ruleId: r.id, ruleVersion: r.version, ruleName: r.name, executionOrder: r.executionOrder, matched, result: matched ? r.points : null, inputs: inputsOf(r.compiled) });
    if (!matched) continue;
    const prev = points[r.factorCode] ?? 0;
    points[r.factorCode] = r.factor.aggregation === 'sum' ? prev + r.points : Math.max(prev, r.points);
  }
  const factorPoints: Record<string, number> = {};
  for (const f of ruleSet.factors) factorPoints[f.code] = Math.min(points[f.code] ?? 0, f.maxPoints);
  const leadFactors = ruleSet.factors.filter((f) => f.scoreType === 'lead' && f.code !== 'similar_to_wins');
  scores.lead_raw = leadFactors.reduce((a, f) => a + factorPoints[f.code]!, 0);
  scores.lead_raw_max = leadFactors.reduce((a, f) => a + f.maxPoints, 0);
  scores.similar_to_wins = factorPoints.similar_to_wins ?? 0; // L4 not built: always 0
  scores.confidence_raw = ruleSet.factors.filter((f) => f.scoreType === 'confidence').reduce((a, f) => a + factorPoints[f.code]!, 0);

  // 4-5
  calc('after_scoring');
  if (!decisionRule) qualify(ruleSet.gateRules);
  if (!decisionRule) {
    throw new RuleEvaluationError(`No qualification rule decided project ${ccpiProjectId}; check the score_gate rules`, 'qualification_rule', '(none)');
  }

  const decision: Decision = {
    ruleId: decisionRule.id,
    ruleVersion: decisionRule.version,
    ruleName: decisionRule.name,
    stepCode: decisionRule.stepCode,
    action: decisionRule.action,
    outcome: decisionRule.outcome,
    reason: decisionRule.reason,
  };
  const result: EvaluationResult = {
    decision,
    flags,
    leadScore: toInt(derived.lead_score),
    confidenceScore: toInt(derived.confidence_score),
    factorPoints,
    derived: Object.fromEntries(Object.entries(derived).map(([k, v]) => [k, auditValue(v)])),
    settingsUsed: Object.fromEntries(ruleSet.settingKeysUsed.map((k) => [k, { version: ruleSet.settings[k]!.version, value: ruleSet.settings[k]!.value }])),
    lookupValues: lookups,
    runs,
    durationMs: Date.now() - started,
  };
  log.debug(
    { ccpiProjectId, decision: decision.ruleName, action: decision.action, outcome: decision.outcome, leadScore: result.leadScore, confidenceScore: result.confidenceScore, flags, rulesRun: runs.length },
    'Project evaluated: decision made by the first matching stop rule',
  );
  return result;
}
