// Quick exclusions before Claude (step F3), driven by the same settings the rules engine reads (rule_setting), so a number exists once.
// A record is dropped only when the source itself proves it is out of scope. The reason is logged in skipped_item.
import { RuleSettingEntity, type Logger, methodLogger } from '@opportunity-app/shared';
import { selectEffective } from 'rules-engine';
import type { DataSource } from 'typeorm';
import type { RawRecord } from './records.js';

export interface PrefilterRules {
  /** States enabled for public sources (territory_state). */
  enabledStates: ReadonlySet<string>;
  /** Phrases from excluded_work_types. */
  workTypePhrases: string[];
  /** Regular expressions from prefilter_excluded_patterns. */
  patterns: RegExp[];
  /** Stems of excluded_project_statuses ("Canceled" -> "cancel"). */
  statusStems: string[];
  minConstructionValue: number;
  /** For the run log: which setting versions were used. */
  versions: Record<string, number>;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const asList = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`rule_setting "${key}" must be a list of text`);
  return v as string[];
};

export async function loadPrefilterRules(ds: DataSource, publicStates: string[], baseLog: Logger): Promise<PrefilterRules> {
  const log = methodLogger(baseLog, 'Prefilter', 'loadPrefilterRules');
  const rows = selectEffective(await ds.getRepository(RuleSettingEntity).find(), (r) => r.settingKey, new Date().toISOString().slice(0, 10));
  const byKey = new Map(rows.map((r) => [r.settingKey, r]));
  const need = (key: string) => {
    const r = byKey.get(key);
    if (!r) throw new Error(`rule_setting "${key}" is missing: run db/rules_data.sql (the public source pre-filter reads it)`);
    return r;
  };
  const min = Number(need('min_construction_value').value);
  if (!Number.isFinite(min)) throw new Error('rule_setting "min_construction_value" must be a number');
  const phrases = asList(need('excluded_work_types').value, 'excluded_work_types').flatMap((p) =>
    // "Highways and bridges" -> highways, bridges; plural and singular
    words(p).split(/ and /).flatMap((part) => [part.trim(), part.trim().replace(/s$/, '')]),
  );
  const rules: PrefilterRules = {
    enabledStates: new Set(publicStates.map((s) => s.toUpperCase())),
    workTypePhrases: [...new Set(phrases.filter(Boolean))],
    patterns: asList(need('prefilter_excluded_patterns').value, 'prefilter_excluded_patterns').map((p) => new RegExp(p, 'i')),
    statusStems: asList(need('excluded_project_statuses').value, 'excluded_project_statuses').map((s) => s.toLowerCase().replace(/(ed|d)$/, '')),
    minConstructionValue: min,
    versions: Object.fromEntries(['min_construction_value', 'excluded_work_types', 'prefilter_excluded_patterns', 'excluded_project_statuses'].map((k) => [k, byKey.get(k)!.version])),
  };
  log.debug({ states: [...rules.enabledStates], minConstructionValue: min, patterns: rules.patterns.length, phrases: rules.workTypePhrases.length }, 'Pre-filter rules loaded from rule_setting');
  return rules;
}

/**
 * The reason a record is dropped, or null to keep it:
 *   Outside search area -> Excluded work type -> Not active -> Below minimum size.
 * The size check cannot spare a small job of an existing client yet (the client list does not exist); the rules engine's F3
 * rule makes that exception later for ConstructConnect projects.
 */
export function prefilter(item: RawRecord, rules: PrefilterRules): string | null {
  if (item.state && !rules.enabledStates.has(item.state.toUpperCase())) return 'Outside search area';
  const blob = `${item.permitType} ${item.title}`;
  const normalized = ` ${words(blob)} `;
  if (rules.patterns.some((p) => p.test(blob)) || rules.workTypePhrases.some((p) => normalized.includes(` ${p} `))) return 'Excluded work type';
  const status = item.status.toLowerCase();
  if (status && rules.statusStems.some((stem) => status.includes(stem))) return 'Not active';
  if (item.value !== null && item.value < rules.minConstructionValue) return 'Below minimum size';
  return null;
}
