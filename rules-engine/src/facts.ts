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
   * { "name": ..., "type": "active" | "past" | "known_partner" }. Exact match on the normalized name. Returns the listed type,
   * or nothing, which leaves the field at its default "none". The type is taken as listed; the audit records the type only.
   */
  client_relationship: (c) => {
    const owner = c.derived.owner_name;
    const list = c.settings.client_list;
    if (typeof owner !== 'string' || !Array.isArray(list)) return undefined;
    const key = normalizeClientName(owner);
    if (!key) return undefined;
    const hit = (list as { name?: unknown; type?: unknown }[]).find(
      (e) => typeof e?.name === 'string' && typeof e.type === 'string' && CLIENT_TYPES.has(e.type) && normalizeClientName(e.name) === key,
    );
    if (!hit) return undefined;
    c.lookups.client_match = { clientType: hit.type };
    return hit.type;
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
