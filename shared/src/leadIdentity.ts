// Identity of a lead.
//   ConstructConnect lead: ccpiProjectId.
//   Public lead: standardized address + cleaned title. publicLeadId = first 16 hex characters of SHA-1 of that key
//   (e.g. 767a8f0b8c865f96); it is a different kind of value from ccpiProjectId and cannot clash with it.
// Ported from the public-source prototype (leadsearch/normalize.py) so ids stay the same as the prototype's lead_id.
import { createHash } from 'node:crypto';
import type { CcpiProject } from './types.js';

const SUFFIX: Record<string, string> = {
  STREET: 'ST', AVENUE: 'AVE', ROAD: 'RD', BOULEVARD: 'BLVD', DRIVE: 'DR', LANE: 'LN', HIGHWAY: 'HWY', PARKWAY: 'PKWY',
  COURT: 'CT', CIRCLE: 'CIR', PLACE: 'PL', TERRACE: 'TER', TRAIL: 'TRL', SUITE: 'STE', NORTH: 'N', SOUTH: 'S', EAST: 'E',
  WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW', PIKE: 'PIKE',
};
const UNIT = /\b(STE|SUITE|UNIT|APT|BLDG|BUILDING|FLOOR|FL|SPACE|RM|ROOM)\b.*$|#.*$/;

/** Words dropped from a title before it becomes part of the key. */
export const DEDUPE_FILLER_WORDS: readonly string[] = ['the', 'project', 'development', 'proposed', 'a', 'an', 'of', 'for', 'and', 'at', 'to'];

/** Upper-case street without punctuation or unit, with common suffixes abbreviated ("150 Crestline Xing" -> "150 CRESTLINE XING"). */
export function normStreet(street: string | null | undefined): string {
  let s = (street ?? '').toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(UNIT, '').trim();
  return s.split(/\s+/).filter(Boolean).map((w) => SUFFIX[w] ?? w).join(' ');
}

/** "STREET|CITY|ST", or '' when there is no street. */
export function addressKey(street: string | null | undefined, city: string | null | undefined, state: string | null | undefined): string {
  const st = normStreet(street);
  if (!st) return '';
  return [st, (city ?? '').toUpperCase().replace(/[^A-Z ]/g, '').trim(), (state ?? '').toUpperCase().trim()].join('|');
}

/** Lower-case words of the title without punctuation and filler words. */
export function titleKey(title: string | null | undefined, fillers: readonly string[] = DEDUPE_FILLER_WORDS): string {
  const drop = new Set(fillers);
  return (title ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !drop.has(w)).join(' ');
}

export const publicLeadIdOf = (dedupeKey: string): string => createHash('sha1').update(dedupeKey).digest('hex').slice(0, 16);

export interface LeadKey {
  dedupeKey: string;
  publicLeadId: string;
}

/**
 * Key from address and title parts. The title is required; a record without a street (a news item, a filing) has an empty
 * address part and is identified by its title alone, as in the prototype.
 */
export function leadKey(parts: { street?: string | null; city?: string | null; state?: string | null; title?: string | null }): LeadKey | null {
  const ak = addressKey(parts.street, parts.city, parts.state);
  const tk = titleKey(parts.title);
  if (!tk) return null;
  const dedupeKey = `${ak}##${tk}`;
  return { dedupeKey, publicLeadId: publicLeadIdOf(dedupeKey) };
}

/**
 * Key of a project JSON. A public project carries a `dedupeKey` worked out from the raw record (stable between runs,
 * unlike Claude's title); otherwise it is worked out from the project's own address and title.
 */
export function leadKeyOfProject(project: CcpiProject): LeadKey | null {
  if (typeof project.dedupeKey === 'string' && project.dedupeKey) return { dedupeKey: project.dedupeKey, publicLeadId: publicLeadIdOf(project.dedupeKey) };
  const a = (Array.isArray(project.address) ? project.address[0] : undefined) as Record<string, unknown> | undefined;
  return leadKey({
    street: typeof a?.AddressLine1 === 'string' ? a.AddressLine1 : null,
    city: typeof a?.City === 'string' ? a.City : null,
    state: typeof a?.StateProvince === 'string' ? a.StateProvince : null,
    title: typeof project.title === 'string' ? project.title : null,
  });
}
