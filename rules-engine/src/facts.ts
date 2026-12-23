// Built-in calculations for calculated_field rows with value_source = 'engine'.
// Fields without a built-in (client_relationship, AI facts, ...) use the caller's overrides, then default_value.
import type { CcpiProject, CityCentre } from '@opportunity-app/shared';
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
  /** The centre of the project's city, used when the project has no coordinates. */
  cityCentre?: CityCentre;
  now: Date;
  /** Lookup values the calculation used, copied into rule_evaluation.lookup_values. */
  lookups: Record<string, unknown>;
}

const norm = (v: unknown) => String(v).trim().toLowerCase();
const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Where distance is measured from: the project's coordinates, else the centre of its city, else nothing. */
function siteOf(c: FactContext): { latitude: number; longitude: number; from: string } | undefined {
  const loc = c.project.location as { latitude?: number | null; longitude?: number | null } | undefined;
  if (loc?.latitude != null && loc?.longitude != null) return { latitude: loc.latitude, longitude: loc.longitude, from: 'location' };
  const centre = c.cityCentre;
  if (!centre || !Number.isFinite(centre.latitude) || !Number.isFinite(centre.longitude)) return undefined;
  return { latitude: centre.latitude, longitude: centre.longitude, from: `city centre (${centre.city}, ${centre.state})` };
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
   * Straight-line miles to the nearest active office that has coordinates, from project.location, or from the centre of the
   * project's city (input.cityCentre) when it has none. lookups.nearest_office.from says which.
   */
  distance_miles: (c) => {
    const site = siteOf(c);
    if (!site) return undefined;
    let best: { office: string; miles: number } | undefined;
    for (const o of c.ruleSet.offices) {
      if (o.latitude == null || o.longitude == null) continue;
      const miles = haversineMiles(site.latitude, site.longitude, o.latitude, o.longitude);
      if (!best || miles < best.miles) best = { office: o.officeName, miles };
    }
    if (!best) return undefined;
    const miles = Math.round(best.miles * 10) / 10;
    c.lookups.nearest_office = { office: best.office, miles, from: site.from };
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
