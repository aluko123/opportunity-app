import {
  CalculatedFieldEntity,
  MarketSectorTierEntity,
  OfficeLocationEntity,
  ProjectTypeMappingEntity,
  ProjectTypeTierEntity,
  QualificationRuleEntity,
  RuleSettingEntity,
  ScoringFactorEntity,
  ScoringRuleEntity,
  TerritoryStateEntity,
  methodLogger,
  type CalculatedField,
  type Logger,
  type MarketSectorTier,
  type OfficeLocation,
  type ProjectTypeMapping,
  type ProjectTypeTier,
  type QualificationRule,
  type RuleSetting,
  type ScoringFactor,
  type ScoringRule,
  type TerritoryState,
} from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { compileExpression, createJexl, type CompiledExpression } from './expressions.js';

export class RuleSetError extends Error {}

export interface CompiledField extends CalculatedField {
  compiled?: CompiledExpression;
}
export interface CompiledScoringRule extends ScoringRule {
  compiled: CompiledExpression;
  factor: ScoringFactor;
}
export interface CompiledQualificationRule extends QualificationRule {
  compiled: CompiledExpression;
}

/** Everything one evaluation needs, loaded once from the rules tables and validated. */
export interface RuleSet {
  loadedAt: Date;
  /** Date (YYYY-MM-DD) used to pick effective rows. */
  effectiveDate: string;
  jexl: ReturnType<typeof createJexl>;
  settings: Record<string, RuleSetting>;
  territoryStates: TerritoryState[];
  offices: OfficeLocation[];
  tiers: ProjectTypeTier[];
  sectorTiers: MarketSectorTier[];
  typeMappings: ProjectTypeMapping[];
  fields: CompiledField[];
  factors: ScoringFactor[];
  scoringRules: CompiledScoringRule[];
  /** quick_exclusion, unknown_check, early_stage, hard_stop: run before scoring. */
  preScoreRules: CompiledQualificationRule[];
  /** score_gate: run after scoring. */
  gateRules: CompiledQualificationRule[];
  /** Setting keys referenced by any active expression. */
  settingKeysUsed: string[];
}

interface VersionedRow {
  version: number;
  active: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}
const asDate = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** Active rows effective on `date`; for each key the highest version wins. */
export function selectEffective<T extends VersionedRow>(rows: T[], key: (r: T) => string | number, date: string): T[] {
  const best = new Map<string | number, T>();
  for (const r of rows) {
    if (!r.active) continue;
    const from = asDate(r.effectiveFrom);
    const to = asDate(r.effectiveTo);
    if ((from && from > date) || (to && to < date)) continue;
    const k = key(r);
    const cur = best.get(k);
    if (!cur || r.version > cur.version) best.set(k, r);
  }
  return [...best.values()];
}

function uniqueNames(rows: { name: string }[], table: string) {
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.name)) throw new RuleSetError(`${table}: more than one effective row named "${r.name}"`);
    seen.add(r.name);
  }
}

/** Loads and validates the rule set. Throws RuleSetError when the configuration is inconsistent (fail safe, never guess). */
export async function loadRuleSet(ds: DataSource, baseLog: Logger, now = new Date()): Promise<RuleSet> {
  const log = methodLogger(baseLog, 'RuleSet', 'loadRuleSet');
  const date = now.toISOString().slice(0, 10);
  const [settingRows, territoryStates, offices, tiers, sectorTiers, typeMappings, fieldRows, factors, scoringRows, qualRows] = await Promise.all([
    ds.getRepository(RuleSettingEntity).find(),
    ds.getRepository(TerritoryStateEntity).find(),
    ds.getRepository(OfficeLocationEntity).find({ where: { active: true } }),
    ds.getRepository(ProjectTypeTierEntity).find(),
    ds.getRepository(MarketSectorTierEntity).find(),
    ds.getRepository(ProjectTypeMappingEntity).find(),
    ds.getRepository(CalculatedFieldEntity).find(),
    ds.getRepository(ScoringFactorEntity).find({ order: { displayOrder: 'ASC' } }),
    ds.getRepository(ScoringRuleEntity).find(),
    ds.getRepository(QualificationRuleEntity).find(),
  ]);

  if (qualRows.length === 0 || scoringRows.length === 0 || fieldRows.length === 0) {
    throw new RuleSetError('No rules found in this database: run db/rules_data.sql after db/schema.sql (psql "$DATABASE_URL" -f db/rules_data.sql)');
  }
  const jexl = createJexl();
  const compile = (table: string, name: string, src: string) => {
    try {
      return compileExpression(jexl, src);
    } catch (err) {
      throw new RuleSetError(`${table} "${name}": expression does not compile: ${(err as Error).message}`, { cause: err });
    }
  };
  const byOrder = <T extends { executionOrder: number }>(a: T, b: T) => a.executionOrder - b.executionOrder;

  const settings = Object.fromEntries(selectEffective(settingRows, (r) => r.settingKey, date).map((s) => [s.settingKey, s]));

  const fields: CompiledField[] = selectEffective(fieldRows, (r) => r.id, date).sort(byOrder)
    .map((f) => ({ ...f, compiled: f.valueSource === 'formula' && f.expression ? compile('calculated_field', f.name, f.expression) : undefined }));
  uniqueNames(fields, 'calculated_field');

  const factorByCode = new Map(factors.map((f) => [f.code, f]));
  const scoringRules: CompiledScoringRule[] = selectEffective(scoringRows, (r) => r.id, date).sort(byOrder).map((r) => {
    const factor = factorByCode.get(r.factorCode);
    if (!factor) throw new RuleSetError(`scoring_rule "${r.name}": unknown factor "${r.factorCode}"`);
    return { ...r, factor, compiled: compile('scoring_rule', r.name, r.criteria) };
  });
  uniqueNames(scoringRules, 'scoring_rule');

  const qualRules: CompiledQualificationRule[] = selectEffective(qualRows, (r) => r.id, date).sort(byOrder)
    .map((r) => ({ ...r, compiled: compile('qualification_rule', r.name, r.criteria) }));
  uniqueNames(qualRules, 'qualification_rule');
  const preScoreRules = qualRules.filter((r) => r.ruleGroup !== 'score_gate');
  const gateRules = qualRules.filter((r) => r.ruleGroup === 'score_gate');
  if (gateRules.length === 0) throw new RuleSetError('qualification_rule: no effective score_gate rule, so no project could be decided');

  // Reference checks: settings exist, derived fields exist and are calculated before they are read.
  const settingKeysUsed = new Set<string>();
  const fieldIndex = new Map(fields.map((f, i) => [f.name, { i, phase: f.evaluationPhase }]));
  const check = (table: string, name: string, c: CompiledExpression, opts: { phase: 'before_rules' | 'after_scoring'; position?: number }) => {
    for (const k of c.settings) {
      if (!settings[k]) throw new RuleSetError(`${table} "${name}": setting "${k}" has no effective rule_setting row`);
      settingKeysUsed.add(k);
    }
    for (const d of c.derived) {
      const f = fieldIndex.get(d);
      if (!f) throw new RuleSetError(`${table} "${name}": derived.${d} is not a calculated_field`);
      if (opts.phase === 'before_rules' && f.phase === 'after_scoring') {
        throw new RuleSetError(`${table} "${name}": derived.${d} is only available after scoring`);
      }
      if (opts.position !== undefined && f.phase === opts.phase && f.i >= opts.position) {
        throw new RuleSetError(`${table} "${name}": derived.${d} is calculated later (check execution_order)`);
      }
    }
    if (c.usesScores && opts.phase === 'before_rules') throw new RuleSetError(`${table} "${name}": scores.* are only available after scoring`);
  };
  fields.forEach((f, i) => f.compiled && check('calculated_field', f.name, f.compiled, { phase: f.evaluationPhase, position: i }));
  scoringRules.forEach((r) => check('scoring_rule', r.name, r.compiled, { phase: 'before_rules' }));
  preScoreRules.forEach((r) => check('qualification_rule', r.name, r.compiled, { phase: 'before_rules' }));
  gateRules.forEach((r) => check('qualification_rule', r.name, r.compiled, { phase: 'after_scoring' }));

  log.info(
    {
      effectiveDate: date,
      settings: Object.keys(settings).length,
      calculatedFields: fields.length,
      scoringRules: scoringRules.length,
      qualificationRules: qualRules.length,
      enabledStates: territoryStates.filter((s) => s.enabled).length,
      officesWithCoordinates: offices.filter((o) => o.latitude != null && o.longitude != null).length,
      typeMappings: typeMappings.length,
    },
    'Rule set loaded and validated',
  );

  return {
    loadedAt: now,
    effectiveDate: date,
    jexl,
    settings,
    territoryStates,
    offices,
    tiers,
    sectorTiers,
    typeMappings,
    fields,
    factors,
    scoringRules,
    preScoreRules,
    gateRules,
    settingKeysUsed: [...settingKeysUsed].sort(),
  };
}

/**
 * Cached rule set per DataSource, reloaded after `ttlMs` so admin changes apply without a restart.
 * A failed load is not cached: the next call retries.
 */
const cache = new WeakMap<DataSource, { at: number; promise: Promise<RuleSet> }>();
export function getRuleSet(ds: DataSource, log: Logger, ttlMs = 5 * 60_000): Promise<RuleSet> {
  const hit = cache.get(ds);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = loadRuleSet(ds, log).catch((err: unknown) => {
    cache.delete(ds);
    throw err;
  });
  cache.set(ds, { at: Date.now(), promise });
  return promise;
}
