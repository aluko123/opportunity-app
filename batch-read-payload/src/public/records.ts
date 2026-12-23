// The common shape every collector returns, and the small cleaning helpers they share.
import type { Logger, PublicSource } from '@opportunity-app/shared';
import type { AgentRuntime } from './agent/agent.js';
import type { GuardedFetcher } from './fetcher.js';
import type { LookupFacts } from './lookup.js';

/** One record from a public source, before Claude. Dates are YYYY-MM-DD. */
export interface RawRecord {
  id: string;
  title: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  lat: number | null;
  lon: number | null;
  parcel: string;
  value: number | null;
  permitType: string;
  /** The owner, developer or company the source names as such. Empty when the source does not say who owns the project. */
  owner: string;
  /** A contact, applicant or contractor the source gives (not the owner). */
  contact: string;
  date: string | null;
  /** published = the source's own date; first_seen = the day the engine saw it (the source shows no date). */
  dateBasis: 'published' | 'first_seen';
  url: string;
  description: string;
  status: string;
  // Facts a source states that have a place in the project JSON, copied in code (mapper.normalizeProject). Optional: a source
  // that does not give them leaves them out, so its change-check hashes stay the same.
  /** Square footage of the project (not of the existing building). */
  squareFeet?: number | null;
  /** Residential units. */
  units?: number | null;
  /** Estimated construction start and completion, YYYY-MM-DD. */
  startDate?: string | null;
  endDate?: string | null;
  /** Companies the source names in these roles. */
  contractor?: string;
  architect?: string;
  tenant?: string;
  /** The building use the source gives (e.g. "Public School"); helps Claude choose categories. */
  useType?: string;
  /** Facts looked up after the pre-filter (lookup.ts); not part of the change check. */
  lookup?: LookupFacts;
}

export const blankRecord = (): RawRecord => ({
  id: '', title: '', street: '', city: '', state: '', zip: '', lat: null, lon: null, parcel: '', value: null,
  permitType: '', owner: '', contact: '', date: null, dateBasis: 'published', url: '', description: '', status: '',
});

export interface CollectContext {
  fetcher: GuardedFetcher;
  /** Records dated before `start` are ignored. Dates are UTC days. */
  window: { start: Date; end: Date };
  /** Ids of records stored before; a page check does not fetch their detail pages again. */
  knownIds: ReadonlySet<string>;
  log: Logger;
  /** The model and token budget for the agent collector (kind "agent"); other collectors ignore it. */
  agent?: AgentRuntime;
}

export interface CollectResult {
  items: RawRecord[];
  /** Every problem: one entry per failed request or record. Any entry makes the run of this source "failed". */
  failures: string[];
}

export type Collector = (source: PublicSource, ctx: CollectContext) => Promise<CollectResult>;

/** Source settings (public_source.config). */
export type SourceConfig = Record<string, unknown>;
export const configOf = (source: PublicSource): SourceConfig => source.config ?? {};

const NULLISH = new Set(['NULL', 'NONE', 'N/A']);
export function clean(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return NULLISH.has(s.toUpperCase()) ? '' : s;
}

export function parseValue(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v > 0 ? v : null;
  const s = String(v).trim();
  if (!s || ['NULL', 'N/A', 'NONE', 'UNKNOWN'].includes(s.toUpperCase())) return null;
  const n = Number(s.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/** Formats a day with %m %d %y %Y (e.g. "%m/%d/%y" -> "12/16/26"), the way the source writes dates. */
export function formatDay(d: Date, fmt: string): string {
  const iso = isoDay(d);
  return fmt.replace(/%Y/g, iso.slice(0, 4)).replace(/%y/g, iso.slice(2, 4)).replace(/%m/g, iso.slice(5, 7)).replace(/%d/g, iso.slice(8, 10));
}

/** Reads a date as epoch milliseconds, a %m %d %y %Y pattern, or ISO text. Returns YYYY-MM-DD or null. */
export function parseDay(v: unknown, fmt?: string): string | null {
  if (v === null || v === undefined || v === '' || String(v).toUpperCase() === 'NULL') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? isoDay(new Date(v)) : null;
  const s = String(v).trim();
  if (fmt) {
    const names: string[] = [];
    const pattern = fmt.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/%([mdyY])/g, (_, c: string) => {
      names.push(c);
      return c === 'Y' ? '(\\d{4})' : '(\\d{1,2})';
    });
    const m = new RegExp(`^${pattern}`).exec(s);
    if (!m) return null;
    const get = (c: string) => Number(m[names.indexOf(c) + 1]);
    const year = names.includes('Y') ? get('Y') : names.includes('y') ? 2000 + get('y') : NaN;
    const month = get('m');
    const dom = get('d');
    const day = new Date(Date.UTC(year, month - 1, dom));
    // an impossible date (13/45/26) must not roll over into a real one
    return Number.isNaN(day.getTime()) || day.getUTCMonth() !== month - 1 || day.getUTCDate() !== dom ? null : isoDay(day);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.replace('Z', ''));
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : isoDay(parsed);
}

/** "1902 N CARROLL AVE, Dallas, TX" -> street, city, state. */
export function splitFullAddress(full: string): { street: string; city: string; state: string } {
  const parts = full.split(',').map((p) => p.trim());
  if (parts.length >= 3) return { street: parts[0]!, city: parts[1]!, state: parts[2]!.slice(0, 2) };
  return { street: parts[0] ?? '', city: '', state: '' };
}

const STATE_NAMES: Record<string, string> = {
  ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA', COLORADO: 'CO', CONNECTICUT: 'CT', DELAWARE: 'DE',
  FLORIDA: 'FL', GEORGIA: 'GA', HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL', INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY',
  LOUISIANA: 'LA', MAINE: 'ME', MARYLAND: 'MD', MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN', MISSISSIPPI: 'MS', MISSOURI: 'MO',
  MONTANA: 'MT', NEBRASKA: 'NE', NEVADA: 'NV', 'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', OHIO: 'OH', OKLAHOMA: 'OK', OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC', 'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT', VIRGINIA: 'VA',
  WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY',
};

/** The state a text is about: a state name, ", ST", or a place listed in the source's `places` setting. '' when none. */
export function stateFromText(text: string, places: Record<string, string> = {}): string {
  for (const [name, abbr] of Object.entries(STATE_NAMES)) if (new RegExp(`\\b${name}\\b`, 'i').test(text)) return abbr;
  const m = /,\s*([A-Z]{2})\b/.exec(text);
  if (m && Object.values(STATE_NAMES).includes(m[1]!)) return m[1]!;
  for (const [place, abbr] of Object.entries(places)) if (new RegExp(`\\b${place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) return abbr;
  return '';
}

export const stripTags = (s: string): string =>
  s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** Maps one API row to a record using the source's `fields` setting (public_source.config.fields). */
export function mapRow(config: SourceConfig, row: Record<string, unknown>): RawRecord {
  const f = (config.fields ?? {}) as Record<string, unknown>;
  const a = (f.address ?? {}) as Record<string, unknown>;
  const get = (key: unknown) => (typeof key === 'string' && key ? row[key] : undefined);
  const it = blankRecord();
  it.id = clean(get(f.id));
  // title: one column, or a list of columns where the first one with a value is used
  it.title = Array.isArray(f.title) ? f.title.map((k) => clean(row[k as string])).find(Boolean) ?? '' : clean(get(f.title));
  it.value = parseValue(get(f.value));
  it.date = parseDay(get(f.date), typeof f.date_format === 'string' ? f.date_format : undefined);
  it.permitType = (Array.isArray(f.permit_type) ? f.permit_type : []).map((k) => clean(row[k as string])).filter(Boolean).join(' / ');
  // `owner` only for a column that is the owner; `owner_or_contractor` (older settings) is read as a contact, since it may be either.
  it.owner = clean(get(f.owner));
  it.contact = clean(get(f.contact ?? f.owner_or_contractor));
  it.parcel = clean(get(f.parcel));
  if (typeof a.full === 'string') {
    Object.assign(it, splitFullAddress(clean(row[a.full])));
  } else if (typeof a.city_state_zip === 'string') {
    // a street column and a "Kansas City, MO 64106" column
    it.street = clean(get(a.street));
    const m = /^(.*?),\s*([A-Za-z]{2})\s*(\d{5})?/.exec(clean(row[a.city_state_zip]));
    if (m) Object.assign(it, { city: m[1]!.trim(), state: m[2]!.toUpperCase(), zip: m[3] ?? '' });
  } else {
    it.street = Array.isArray(a.street_parts)
      ? a.street_parts.map((k) => clean(row[k as string])).filter((x) => x && x !== '0').join(' ')
      : clean(get(a.street));
    it.city = clean(get(a.city));
    it.state = clean(get(a.state));
  }
  it.zip = clean(get(a.zip)).slice(0, 5) || it.zip;
  it.state = it.state || String(config.default_state ?? '');
  it.city = it.city || String(config.default_city ?? '');
  if (typeof f.description === 'string') it.description = clean(row[f.description]).slice(0, 500);
  for (const k of ['lat', 'lon'] as const) {
    const n = Number(clean(get(f[k])));
    it[k] = f[k] && clean(get(f[k])) && Number.isFinite(n) ? n : null;
  }
  it.url = typeof f.url === 'string' ? clean(row[f.url]) : '';
  // Optional facts: set only when the source's settings name a column, and only when the row has a value.
  const text = (key: unknown) => clean(get(key));
  const whole = (key: unknown) => {
    const n = parseValue(get(key));
    return n === null ? null : Math.round(n);
  };
  const day = (key: unknown) => parseDay(get(key), typeof f.date_format === 'string' ? f.date_format : undefined);
  const optional: Partial<RawRecord> = {
    status: text(f.status) || it.status,
    squareFeet: f.square_feet ? parseValue(get(f.square_feet)) : undefined,
    units: f.units ? whole(f.units) : undefined,
    startDate: f.start_date ? day(f.start_date) : undefined,
    endDate: f.end_date ? day(f.end_date) : undefined,
    contractor: f.contractor ? text(f.contractor) : undefined,
    architect: f.architect ? text(f.architect) : undefined,
    useType: f.use ? text(f.use) : undefined,
  };
  for (const [k, v] of Object.entries(optional)) if (v !== undefined && v !== null && v !== '') (it as unknown as Record<string, unknown>)[k] = v;
  return it;
}
