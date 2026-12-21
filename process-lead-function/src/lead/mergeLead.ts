// Merge rule M6 ("ConstructConnect wins when writing"): how a new item updates a lead that already exists.
//   For each field of the incoming item:
//     blank incoming value                         -> skip (a stored value is never erased)
//     incoming source is ConstructConnect          -> write
//     incoming is public, stored value is blank    -> write
//     incoming is public, stored came from CC      -> keep the stored value; save the incoming as an alternate;
//                                                     flag "Public source disagrees with ConstructConnect" when they differ
//     incoming is public, stored came from public  -> write when the incoming source ranks higher or the same
//                                                     (it is newer), otherwise keep the stored value and save an alternate
//   Every write records the old value, the new value, the source and the date (lead_field_change).
import type { FieldSource, Lead, LeadFieldChange, LeadSource } from '@opportunity-app/shared';
import type { LeadMapping } from './mapLead.js';

export type MappedLead = LeadMapping['lead'];

/** Lead columns that carry project facts and take part in the merge. */
export const MERGE_FIELDS = [
  'projectId', 'title', 'projectValue', 'projectStatus', 'squareFootage', 'documentCount', 'addendaCount', 'projectUrl',
  'materialDemand', 'projectUpdates', 'ownership', 'contractType', 'listDate', 'stage', 'singleTradeClassification', 'details',
  'categories', 'leedCertificationIntent', 'documentAcqAvailabilityName', 'documentAcqAvailabilityId', 'csiCodes',
  'commenceDate', 'completionDate', 'floorsAboveGround', 'floorsBelowGround', 'parkingSpaces', 'units', 'addressLine1', 'city',
  'stateProvince', 'postalCode', 'latitude', 'longitude',
] as const satisfies readonly (keyof MappedLead)[];
export type MergeField = (typeof MERGE_FIELDS)[number];

/** Describe ConstructConnect's own documents and links: a public source never writes or contests them. */
const CC_ONLY: ReadonlySet<string> = new Set([
  'projectId', 'documentCount', 'addendaCount', 'projectUrl', 'materialDemand', 'projectUpdates', 'documentAcqAvailabilityName', 'documentAcqAvailabilityId',
]);
const DATE_ONLY: ReadonlySet<string> = new Set(['commenceDate', 'completionDate']);

/** ConstructConnect outranks every public source. Public: record (owner, city, permit) > news > social. */
export const CC_RANK = 4;
export const QUALITY_RANK = { record: 3, news: 2, social: 1 } as const;

export const isBlank = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Comparable form of a stored or incoming value (dates by day or instant, numeric strings as numbers, JSON as text). */
function canon(field: string, v: unknown): unknown {
  if (isBlank(v)) return null;
  if (v instanceof Date) return DATE_ONLY.has(field) ? v.toISOString().slice(0, 10) : v.getTime();
  if (DATE_ONLY.has(field) && typeof v === 'string') return v.slice(0, 10);
  if (field === 'projectValue') return Number(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}
export const sameValue = (field: string, a: unknown, b: unknown): boolean => canon(field, a) === canon(field, b);

export interface IncomingSource {
  source: LeadSource;
  rank: number;
  publicSource?: string;
  at: Date;
  payloadId: number;
}

export type MergeChange = Omit<LeadFieldChange, 'id' | 'leadId'>;

export interface MergeResult {
  /** Column values to write. */
  updates: Partial<MappedLead>;
  /** Provenance of the fields written now (merge into lead.field_sources). */
  fieldSources: Record<string, FieldSource>;
  changes: MergeChange[];
  /** Fields that were written. */
  written: string[];
}

const sourceStamp = (src: IncomingSource): FieldSource => ({
  source: src.source,
  rank: src.rank,
  ...(src.publicSource && { publicSource: src.publicSource }),
  at: src.at.toISOString(),
});

/** Provenance for a lead created from `incoming`. */
export function initialFieldSources(incoming: MappedLead, src: IncomingSource): Record<string, FieldSource> {
  const out: Record<string, FieldSource> = {};
  for (const f of MERGE_FIELDS) if (!isBlank(incoming[f]) && !(src.source === 'public' && CC_ONLY.has(f))) out[f] = sourceStamp(src);
  return out;
}

export function mergeLead(stored: Pick<Lead, MergeField | 'source' | 'fieldSources'>, incoming: MappedLead, src: IncomingSource): MergeResult {
  const updates: Record<string, unknown> = {};
  const fieldSources: Record<string, FieldSource> = {};
  const changes: MergeChange[] = [];
  const written: string[] = [];
  const base = { source: src.source, publicSource: src.publicSource ?? null, payloadId: src.payloadId, changedAt: src.at };

  for (const f of MERGE_FIELDS) {
    const inVal = incoming[f];
    const stVal = stored[f];
    if (isBlank(inVal)) continue;
    if (src.source === 'public' && CC_ONLY.has(f)) continue;
    if (sameValue(f, stVal, inVal)) continue;

    const prov = stored.fieldSources?.[f];
    const storedSource: LeadSource = prov?.source ?? stored.source;
    const storedRank = prov?.rank ?? (storedSource === 'cc' ? CC_RANK : QUALITY_RANK.record);

    let action: 'write' | 'alternate' | 'conflict';
    if (src.source === 'cc') action = 'write';
    else if (isBlank(stVal)) action = 'write';
    else if (storedSource === 'cc') action = 'conflict';
    else action = src.rank >= storedRank ? 'write' : 'alternate';

    if (action === 'write') {
      updates[f] = inVal;
      fieldSources[f] = sourceStamp(src);
      written.push(f);
    }
    changes.push({ field: f, kind: action, oldValue: isBlank(stVal) ? null : stVal, newValue: inVal, ...base });
  }
  return { updates: updates as Partial<MappedLead>, fieldSources, changes, written };
}

/** The incoming project with the merged lead's values laid over it, so the rules judge what the lead now holds. */
export function overlayProject(incoming: Record<string, unknown>, merged: Pick<Lead, MergeField | 'ccpiProjectId'>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...incoming };
  for (const f of MERGE_FIELDS) {
    const v = merged[f];
    if (isBlank(v)) continue;
    out[f] = f === 'projectValue' ? Number(v) : v instanceof Date ? v.toISOString() : v;
  }
  if (merged.ccpiProjectId != null) out.ccpiProjectId = merged.ccpiProjectId;
  const a = (Array.isArray(incoming.address) ? incoming.address[0] : undefined) as Record<string, unknown> | undefined;
  if (merged.addressLine1 || merged.city || merged.stateProvince || merged.postalCode) {
    out.address = [{ AddressLine1: merged.addressLine1 ?? a?.AddressLine1 ?? null, City: merged.city ?? null, StateProvince: merged.stateProvince ?? null, PostalCode: merged.postalCode ?? null }];
  }
  if (merged.latitude != null && merged.longitude != null) out.location = { latitude: merged.latitude, longitude: merged.longitude };
  return out;
}
