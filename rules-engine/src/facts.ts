// Built-in calculations for calculated_field rows with value_source = 'engine'.
// Fields without a built-in (AI facts, ...) use the caller's overrides, then default_value.
import type { CcpiProject } from '@opportunity-app/shared';
import type { RuleSet } from './ruleSet.js';

/** Values supplied by the caller for engine / ai fields (e.g. AI extraction, client match, or local mock data). */
export type FactOverrides = Record<string, unknown>;

export interface FactContext {
  project: CcpiProject;
  source: 'cc' | 'public';
  derived: Record<string, unknown>;
  settings: Record<string, unknown>;
  ruleSet: RuleSet;
  /** When the source last returned the project (ConstructConnect: batch_start_time of its payload). */
  sourceSeenAt?: Date;
  now: Date;
  /** Lookup values the calculation used, copied into rule_evaluation.lookup_values. */
  lookups: Record<string, unknown>;
}

const norm = (v: unknown) => String(v).trim().toLowerCase();
const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const COMPANY_SUFFIXES = new Set(['llc', 'lc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'lp', 'llp', 'pllc']);

/**
 * The form of a name that the client match compares: lower case, accents and punctuation removed, "&" read as "and",
 * spaces collapsed, trailing company suffixes (LLC, Inc, Corp ...) dropped. Applied to both the list and the owner.
 */
export function normalizeClientName(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, '') // "L.L.C." and "Inc." become "llc" and "inc", not separate letters
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  while (words.length > 1 && COMPANY_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

const CLIENT_TYPES = new Set(['active', 'past', 'known_partner']);

/** Dice coefficient on character pairs of two normalized names: 1 = same, 0 = nothing in common. */
export function nameSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const pa = pairs(a);
  const pb = pairs(b);
  let shared = 0;
  for (const [p, n] of pa) shared += Math.min(n, pb.get(p) ?? 0);
  const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0);
  return total === 0 ? 0 : (2 * shared) / total;
}

/** "active" when the latest win is within `years` of now (a future date counts as recent), else "past". Dates are MM/DD/YYYY or ISO. */
function clientTypeFromDate(latestWon: unknown, now: Date, years: number): 'active' | 'past' | undefined {
  if (typeof latestWon !== 'string') return undefined;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(latestWon.trim());
  const won = us ? new Date(Date.UTC(+us[3]!, +us[1]! - 1, +us[2]!)) : new Date(latestWon);
  if (Number.isNaN(won.getTime())) return undefined;
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  cutoff.setUTCHours(0, 0, 0, 0); // whole days: a win exactly `years` ago is still active
  return won >= cutoff ? 'active' : 'past';
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}

const daysSince = (c: FactContext) =>
  c.sourceSeenAt ? Math.max(0, Math.floor((c.now.getTime() - c.sourceSeenAt.getTime()) / 86_400_000)) : null;

export const ENGINE_FACTS: Record<string, (c: FactContext) => unknown> = {
  /** derived.work_types mapped through project_type_mapping (for the item's source). */
  market_sub_sectors: (c) => {
    const types = new Set(asStrings(c.derived.work_types).map(norm));
    const used = c.ruleSet.typeMappings.filter((m) => m.source === c.source && types.has(norm(m.sourceValue)));
    c.lookups.project_type_mapping = used.map((m) => ({ sourceValue: m.sourceValue, marketSector: m.marketSector, marketSubSector: m.marketSubSector }));
    return [...new Set(used.map((m) => m.marketSubSector))];
  },

  /** Sectors of the mapped sub-sectors. */
  market_sectors: (c) => {
    const subs = new Set(asStrings(c.derived.market_sub_sectors));
    const fromTiers = c.ruleSet.tiers.filter((t) => subs.has(t.marketSubSector)).map((t) => t.marketSector);
    const fromMapping = c.ruleSet.typeMappings.filter((m) => subs.has(m.marketSubSector)).map((m) => m.marketSector);
    return [...new Set([...fromTiers, ...fromMapping])];
  },

  /** PDF S2: highest tier (lowest number) among sub-sectors; any Mixed Use = mixed_use_tier; sector default; else null. */
  project_tier: (c) => {
    const subs = asStrings(c.derived.market_sub_sectors);
    const sectors = asStrings(c.derived.market_sectors);
    if (sectors.some((s) => norm(s) === 'mixed use') || subs.some((s) => norm(s).startsWith('mixed use'))) {
      return Number(c.settings.mixed_use_tier ?? 1);
    }
    const tiers = c.ruleSet.tiers.filter((t) => subs.includes(t.marketSubSector)).map((t) => t.tier);
    if (tiers.length) return Math.min(...tiers);
    const defaults = c.ruleSet.sectorTiers.filter((s) => sectors.includes(s.marketSector)).map((s) => s.defaultTier);
    return defaults.length ? Math.min(...defaults) : null;
  },

  /** Owner company from $expand=projectRoles (role name or group containing "owner"). */
  owner_name: (c) => {
    const roles = Array.isArray(c.project.projectRoles) ? (c.project.projectRoles as Record<string, unknown>[]) : [];
    const owner = roles.find((r) => /owner/i.test(String(r.roleName ?? '')) || /owner/i.test(String(r.roleGroup ?? '')));
    const name = owner?.companyName ?? owner?.name;
    return typeof name === 'string' && name.trim() ? name.trim() : undefined;
  },

  /**
   * M3 client match: the owner (derived.owner_name, calculated first) against the rule_setting "client_list", a list of
   * { "name": ..., "address": ..., "latestWonTime": "MM/DD/YYYY" } (an entry may carry "type" instead of a date). The closest
   * normalized name wins when its similarity reaches client_match_threshold (default 0.85; an exact normalized match is 1). The
   * type comes from latestWonTime: within client_active_years (default 5) of now is "active", older is "past". Returns the type,
   * or nothing, which leaves the field at its default "none". The audit records the type and the similarity, not the name.
   */
  client_relationship: (c) => {
    const owner = c.derived.owner_name;
    const list = c.settings.client_list;
    if (typeof owner !== 'string' || !Array.isArray(list)) return undefined;
    const key = normalizeClientName(owner);
    if (!key) return undefined;
    const years = Number(c.settings.client_active_years ?? 5);
    const threshold = Number(c.settings.client_match_threshold ?? 0.85);
    let best: { type: string; similarity: number } | undefined;
    for (const e of list as { name?: unknown; type?: unknown; latestWonTime?: unknown }[]) {
      if (typeof e?.name !== 'string') continue;
      const type = typeof e.type === 'string' && CLIENT_TYPES.has(e.type) ? e.type : clientTypeFromDate(e.latestWonTime, c.now, years);
      if (!type) continue;
      const similarity = nameSimilarity(key, normalizeClientName(e.name));
      // Strictly closer wins, so a client listed more than once (other address, other date) keeps its first entry; the address is not used.
      if (similarity >= threshold && (!best || similarity > best.similarity)) best = { type, similarity };
    }
    if (!best) return undefined;
    c.lookups.client_match = { clientType: best.type, similarity: Math.round(best.similarity * 100) / 100 };
    return best.type;
  },

  /** Straight-line miles to the nearest active office that has coordinates. */
  distance_miles: (c) => {
    const loc = c.project.location as { latitude?: number | null; longitude?: number | null } | undefined;
    if (loc?.latitude == null || loc?.longitude == null) return undefined;
    let best: { office: string; miles: number } | undefined;
    for (const o of c.ruleSet.offices) {
      if (o.latitude == null || o.longitude == null) continue;
      const miles = haversineMiles(loc.latitude, loc.longitude, o.latitude, o.longitude);
      if (!best || miles < best.miles) best = { office: o.officeName, miles };
    }
    if (!best) return undefined;
    const miles = Math.round(best.miles * 10) / 10;
    c.lookups.nearest_office = { office: best.office, miles };
    return miles;
  },

  /** Days since the source last returned the project. */
  days_since_confirmed: daysSince,

  /**
   * ConstructConnect has no update date; the batch pulls new and changed projects, so the payload time is used.
   * Replace with a stored-facts comparison when rechecks (M5) are built.
   */
  days_since_update: daysSince,
};
