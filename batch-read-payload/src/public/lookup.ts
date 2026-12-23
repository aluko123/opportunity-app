// Looks up facts a public record leaves out, from public government services, in plain code (no Claude):
//   - the county parcel register (public_source.config.parcel_lookup): the recorded owner, the land use and the parcel's position
//   - the US Census geocoder, for coordinates only, when no parcel gave them
// Every record of a source with a parcel register is looked up (the land use is never on the permit, and the parcel gives the
// owner and position when the permit does not); the geocoder runs only for records still without coordinates.
// A lookup only fills a gap: a fact the record states is never replaced (mapper.normalizeProject applies that order).
// An answer is used only when it matches the record exactly (the same parcel number, or the same house number, direction,
// street name and street type) and points to one property. Anything ambiguous is left empty: empty is better than wrong.
// A failed lookup never fails the source; the record goes on without it.
// After Claude has mapped the records, lookUpCityCentres finds the centre of the city of each project still without coordinates
// (US Census places), so the rules can measure its distance to an office from there. It is never written into the project.
import { methodLogger, type CcpiProject, type CityCentre, type Logger, type PublicSource } from '@opportunity-app/shared';
import { FetchError, type GuardedFetcher } from './fetcher.js';
import { clean, configOf, type RawRecord } from './records.js';

/** public_source.config.parcel_lookup: one ArcGIS layer or table of the county parcel register. */
export interface ParcelLookupConfig {
  /** Names the register in the lead's notes, e.g. "Metro Nashville parcels". */
  name: string;
  /** ArcGIS query URL (.../FeatureServer/<layer>/query). */
  url: string;
  /** parcel_id: the record's parcel number equals id_field. address: address_field holds the full street address of the parcel. */
  match: 'parcel_id' | 'address';
  id_field?: string;
  address_field?: string;
  owner_field: string;
  land_use_field?: string;
  /** Land use codes to words, for registers that only give a code (Texas appraisal districts). */
  land_use_codes?: Record<string, string>;
  /** The parcel number to report; defaults to id_field. */
  parcel_field?: string;
  lat_field?: string;
  lon_field?: string;
  /** Use the polygon's centre as the coordinates (layers with geometry only). */
  centroid?: boolean;
}

/** What the lookups found for one record (RawRecord.lookup). */
export interface LookupFacts {
  /** Where the facts came from, for the lead's notes. */
  source: string;
  parcelId: string | null;
  owner: string | null;
  landUse: string | null;
  lat: number | null;
  lon: number | null;
}

export interface LookupStats {
  /** Records looked up. */
  records: number;
  /** Matched one parcel (or several parcels of one owner). */
  parcel: number;
  /** Coordinates from the geocoder. */
  geocoded: number;
  /** Several properties matched: left empty. */
  ambiguous: number;
  /** Nothing matched. */
  notFound: number;
  /** Requests that failed. */
  errors: number;
}

export const CENSUS_GEOCODER = 'https://geocoding.geo.census.gov/geocoder/locations/address';

// ---- addresses ---------------------------------------------------------------------------------------------------------------

const DIRS: Record<string, string> = {
  N: 'N', NORTH: 'N', S: 'S', SOUTH: 'S', E: 'E', EAST: 'E', W: 'W', WEST: 'W',
  NE: 'NE', NORTHEAST: 'NE', NW: 'NW', NORTHWEST: 'NW', SE: 'SE', SOUTHEAST: 'SE', SW: 'SW', SOUTHWEST: 'SW',
};
const SUFFIXES: Record<string, string> = {
  ST: 'ST', STREET: 'ST', RD: 'RD', ROAD: 'RD', AVE: 'AVE', AV: 'AVE', AVENUE: 'AVE', BLVD: 'BLVD', BOULEVARD: 'BLVD',
  DR: 'DR', DRIVE: 'DR', LN: 'LN', LANE: 'LN', CT: 'CT', COURT: 'CT', PKWY: 'PKWY', PARKWAY: 'PKWY', HWY: 'HWY', HIGHWAY: 'HWY',
  FWY: 'FWY', FREEWAY: 'FWY', EXPY: 'EXPY', EXPRESSWAY: 'EXPY', TER: 'TER', TERRACE: 'TER', PL: 'PL', PLACE: 'PL', CIR: 'CIR',
  CIRCLE: 'CIR', TRL: 'TRL', TRAIL: 'TRL', WAY: 'WAY', PIKE: 'PIKE', SQ: 'SQ', SQUARE: 'SQ', LOOP: 'LOOP', PLZ: 'PLZ', PLAZA: 'PLZ',
  XING: 'XING', CROSSING: 'XING', RUN: 'RUN', PATH: 'PATH', ROW: 'ROW', ALY: 'ALY', ALLEY: 'ALY',
};
const UNIT = /^(STE|SUITE|UNIT|APT|BLDG|BUILDING|FL|FLOOR|RM|ROOM|SHELL|LOT|#.*)$/;

/** The parts of a street address that identify a property: "601 N Blue Haze Dr Ste 2" -> 601 | N | BLUE HAZE | DR. */
export interface AddressKey {
  number: string;
  dir: string;
  name: string;
  suffix: string;
  postDir: string;
}

export function addressKey(street: string): AddressKey | null {
  const t = street.toUpperCase().replace(/[^A-Z0-9# ]/g, ' ').split(/\s+/).filter(Boolean);
  if (t.length < 2 || !/^\d+[A-Z]?$/.test(t[0]!)) return null;
  let i = 1;
  let dir = '';
  if (t.length > 2 && DIRS[t[1]!]) dir = DIRS[t[i++]!]!;
  const name: string[] = [];
  let suffix = '';
  let postDir = '';
  for (; i < t.length; i++) {
    const w = t[i]!;
    if (UNIT.test(w)) break;
    if (name.length && SUFFIXES[w]) {
      suffix = SUFFIXES[w]!;
      const next = t[i + 1];
      if (next && DIRS[next]) postDir = DIRS[next]!;
      break;
    }
    if (name.length && DIRS[w] && i === t.length - 1) {
      postDir = DIRS[w]!;
      break;
    }
    name.push(w);
  }
  if (!name.length) return null;
  return { number: t[0]!, dir, name: name.join(' '), suffix, postDir };
}

/** Same property: the same number and street name; direction and street type must agree when both sides give them. */
export function sameAddress(a: AddressKey | null, b: AddressKey | null): boolean {
  if (!a || !b) return false;
  const agree = (x: string, y: string) => !x || !y || x === y;
  return a.number === b.number && a.name === b.name && agree(a.dir, b.dir) && agree(a.suffix, b.suffix) && agree(a.postDir, b.postDir);
}

// ---- the parcel register -----------------------------------------------------------------------------------------------------

export function parcelLookupOf(source: PublicSource): ParcelLookupConfig | null {
  const c = configOf(source).parcel_lookup as Partial<ParcelLookupConfig> | undefined;
  if (!c) return null;
  const problem =
    !c.name || !c.url || !c.owner_field ? 'needs name, url and owner_field'
    : c.match === 'parcel_id' ? (c.id_field ? null : 'match "parcel_id" needs id_field')
    : c.match === 'address' ? (c.address_field ? null : 'match "address" needs address_field')
    : 'match must be "parcel_id" or "address"';
  if (problem) throw new Error(`Source "${source.name}": config.parcel_lookup ${problem}`);
  return c as ParcelLookupConfig;
}

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const likeText = (s: string) => s.replace(/'/g, "''").replace(/[%_]/g, '');
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const sameName = (s: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

interface Feature {
  attributes: Record<string, unknown>;
  centroid?: { x?: number; y?: number };
}

async function queryLayer(fetcher: GuardedFetcher, cfg: ParcelLookupConfig, where: string): Promise<Feature[]> {
  const fields = [cfg.id_field, cfg.address_field, cfg.parcel_field, cfg.owner_field, cfg.land_use_field, cfg.lat_field, cfg.lon_field];
  const res = await fetcher.get(cfg.url, {
    accept: 'application/json',
    params: {
      where,
      outFields: [...new Set(fields.filter((f): f is string => !!f))].join(','),
      returnGeometry: 'false',
      ...(cfg.centroid ? { returnCentroid: 'true', outSR: 4326 } : {}),
      f: 'json',
    },
  });
  const data = JSON.parse(res.body) as { error?: { message?: string }; features?: Feature[] };
  if (data.error) throw new Error(`${cfg.name}: ${data.error.message ?? 'ArcGIS error'}`);
  return data.features ?? [];
}

function factsOf(cfg: ParcelLookupConfig, f: Feature): LookupFacts {
  const a = f.attributes;
  const parcelId = clean(a[cfg.parcel_field ?? cfg.id_field ?? '']) || null;
  const code = cfg.land_use_field ? clean(a[cfg.land_use_field]) : '';
  const lat = cfg.lat_field ? num(a[cfg.lat_field]) : cfg.centroid ? num(f.centroid?.y) : null;
  const lon = cfg.lon_field ? num(a[cfg.lon_field]) : cfg.centroid ? num(f.centroid?.x) : null;
  return {
    source: `${cfg.name}${parcelId ? ` (parcel ${parcelId})` : ''}`,
    parcelId,
    owner: clean(a[cfg.owner_field]).replace(/\s+/g, ' ') || null,
    landUse: code ? (cfg.land_use_codes?.[code] ?? code) : null,
    lat: lat !== null && lon !== null ? lat : null,
    lon: lat !== null && lon !== null ? lon : null,
  };
}

/** One property, or several parcels of one owner at the address (a campus); 'ambiguous' when owners differ. */
export function pickParcel(cfg: ParcelLookupConfig, candidates: LookupFacts[]): LookupFacts | 'ambiguous' | null {
  if (!candidates.length) return null;
  const first = candidates[0]!;
  if (new Set(candidates.map((c) => c.parcelId ?? '')).size === 1) return first;
  const owners = new Set(candidates.map((c) => sameName(c.owner)));
  if (owners.size !== 1 || !first.owner) return 'ambiguous';
  const uses = new Set(candidates.map((c) => c.landUse));
  return { ...first, source: `${cfg.name} (${candidates.length} parcels of one owner)`, parcelId: null, landUse: uses.size === 1 ? first.landUse : null };
}

// ---- the geocoder ------------------------------------------------------------------------------------------------------------

async function geocode(fetcher: GuardedFetcher, r: RawRecord): Promise<{ lat: number; lon: number } | null> {
  const res = await fetcher.get(CENSUS_GEOCODER, {
    accept: 'application/json',
    params: { street: r.street, city: r.city, state: r.state, ...(r.zip ? { zip: r.zip } : {}), benchmark: 'Public_AR_Current', format: 'json' },
  });
  const matches = ((JSON.parse(res.body) as { result?: { addressMatches?: unknown[] } }).result?.addressMatches ?? []) as {
    matchedAddress?: string;
    coordinates?: { x?: number; y?: number };
    addressComponents?: { state?: string };
  }[];
  const want = addressKey(r.street);
  // The geocoder answers its nearest guess ("1100 Porter St" -> "1100 Porter Rd", another ZIP): only the same street is used.
  const m = matches.find(
    (x) => (x.addressComponents?.state ?? '').toUpperCase() === r.state.toUpperCase() && sameAddress(addressKey(String(x.matchedAddress ?? '').split(',')[0]!), want),
  );
  const lat = num(m?.coordinates?.y);
  const lon = num(m?.coordinates?.x);
  return lat !== null && lon !== null ? { lat, lon } : null;
}

// ---- the step ----------------------------------------------------------------------------------------------------------------

const needsPlace = (r: RawRecord) => r.lat === null || r.lon === null;
const PARCEL_ID_BATCH = 50;

/** Fills RawRecord.lookup: the parcel register for every record of a source that has one, the geocoder for missing coordinates. */
export async function lookUpFacts(source: PublicSource, records: RawRecord[], fetcher: GuardedFetcher, baseLog: Logger): Promise<LookupStats> {
  const log = methodLogger(baseLog, 'Lookup', 'lookUpFacts');
  const stats: LookupStats = { records: 0, parcel: 0, geocoded: 0, ambiguous: 0, notFound: 0, errors: 0 };
  const cfg = parcelLookupOf(source);
  const todo = cfg ? records : records.filter(needsPlace);
  stats.records = todo.length;
  if (!todo.length) return stats;

  const errors: string[] = [];
  // A 403 or a robots.txt refusal stops that service for the rest of the run: never work around it.
  const closed = new Set<string>();
  const attempt = async <T>(service: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (closed.has(service)) return undefined;
    try {
      return await fn();
    } catch (e) {
      stats.errors++;
      errors.push(e instanceof Error ? e.message : String(e));
      if (e instanceof FetchError && (e.type === 'forbidden' || e.type === 'robots_disallowed')) closed.add(service);
      return undefined;
    }
  };

  const found = new Map<RawRecord, LookupFacts>();
  const ambiguous = new Set<RawRecord>();
  if (cfg?.match === 'parcel_id') {
    const byId = new Map<string, RawRecord[]>();
    for (const r of todo) if (r.parcel) byId.set(r.parcel, [...(byId.get(r.parcel) ?? []), r]);
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += PARCEL_ID_BATCH) {
      const chunk = ids.slice(i, i + PARCEL_ID_BATCH);
      const features = await attempt('parcels', () => queryLayer(fetcher, cfg, `${cfg.id_field} IN (${chunk.map(sqlText).join(',')})`));
      if (!features) continue;
      for (const id of chunk) {
        const pick = pickParcel(cfg, features.filter((f) => clean(f.attributes[cfg.id_field!]) === id).map((f) => factsOf(cfg, f)));
        for (const r of byId.get(id)!) {
          if (pick === 'ambiguous') ambiguous.add(r);
          else if (pick) found.set(r, pick);
        }
      }
    }
  } else if (cfg?.match === 'address') {
    for (const r of todo) {
      const key = addressKey(r.street);
      if (!key) continue;
      const features = await attempt('parcels', () => queryLayer(fetcher, cfg, `${cfg.address_field} LIKE '${likeText(key.number)} %${likeText(key.name)}%'`));
      if (!features) continue;
      const pick = pickParcel(cfg, features.filter((f) => sameAddress(addressKey(clean(f.attributes[cfg.address_field!])), key)).map((f) => factsOf(cfg, f)));
      if (pick === 'ambiguous') ambiguous.add(r);
      else if (pick) found.set(r, pick);
    }
  }
  stats.ambiguous = ambiguous.size;

  for (const r of todo) {
    let facts = found.get(r) ?? null;
    if (facts) stats.parcel++;
    if (needsPlace(r) && (facts?.lat ?? null) === null && addressKey(r.street) && r.city && r.state) {
      const point = await attempt('geocoder', () => geocode(fetcher, r));
      if (point) {
        stats.geocoded++;
        facts = facts
          ? { ...facts, ...point, source: `${facts.source}; coordinates from the US Census geocoder` }
          : { source: 'US Census geocoder', parcelId: null, owner: null, landUse: null, ...point };
      }
    }
    if (facts) r.lookup = facts;
    else if (!ambiguous.has(r)) stats.notFound++;
  }

  log[errors.length ? 'warn' : 'info'](
    { source: source.name, ...stats, firstErrors: errors.slice(0, 3).map((e) => e.slice(0, 200)) },
    `Lookups finished: ${stats.parcel} parcel match(es), ${stats.geocoded} geocoded, ${stats.ambiguous} ambiguous, ${stats.notFound} not found of ${stats.records}`,
  );
  return stats;
}

// ---- city centres ------------------------------------------------------------------------------------------------------------

/** US Census TIGERweb places (current vintage): layer 4 incorporated places, layer 5 census-designated places. */
export const CENSUS_PLACES = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Places_CouSub_ConCity_SubMCD/MapServer';
const PLACE_LAYERS = [4, 5];
const PLACE_BATCH = 25;

const STATE_FIPS: Record<string, string> = {
  AL: '01', AK: '02', AZ: '04', AR: '05', CA: '06', CO: '08', CT: '09', DE: '10', DC: '11', FL: '12', GA: '13', HI: '15', ID: '16',
  IL: '17', IN: '18', IA: '19', KS: '20', KY: '21', LA: '22', ME: '23', MD: '24', MA: '25', MI: '26', MN: '27', MS: '28', MO: '29',
  MT: '30', NE: '31', NV: '32', NH: '33', NJ: '34', NM: '35', NY: '36', NC: '37', ND: '38', OH: '39', OK: '40', OR: '41', PA: '42',
  RI: '44', SC: '45', SD: '46', TN: '47', TX: '48', UT: '49', VT: '50', VA: '51', WA: '53', WV: '54', WI: '55', WY: '56',
};

/**
 * One spelling for a city name: lower case, no dots or apostrophes, hyphens as spaces, and "Saint", "Mount", "Fort" as "st",
 * "mt", "ft" ("ST. LOUIS", "Saint Louis" and "St Louis" are one city).
 */
export function placeKey(name: string): string {
  return name.toLowerCase().replace(/[.']/g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(saint|mount|fort) /, (_, w: string) => ({ saint: 'st ', mount: 'mt ', fort: 'ft ' })[w as 'saint' | 'mount' | 'fort']);
}

/** The Census spellings to ask for: the name as written, and "Saint"/"St."/"St" (also Fort, Mount) written the other ways. */
function spellings(name: string): string[] {
  const upper = name.toUpperCase().replace(/\s+/g, ' ').trim();
  const out = new Set([upper]);
  for (const forms of [['SAINT ', 'ST. ', 'ST '], ['FORT ', 'FT. ', 'FT '], ['MOUNT ', 'MT. ', 'MT ']]) {
    const hit = forms.find((f) => upper.startsWith(f));
    if (hit) for (const f of forms) out.add(f + upper.slice(hit.length));
  }
  return [...out];
}

/** The key a Census place is found by; a consolidated city ("Nashville-Davidson metropolitan government (balance)") by its city. */
function censusKeys(basename: string): string[] {
  const keys = [placeKey(basename)];
  if (/\(balance\)$/i.test(basename) || / government$/i.test(basename)) keys.push(placeKey(basename.split(/[-/,]/)[0]!));
  return keys;
}

export interface CityCentreStats {
  /** Projects without coordinates that name a city and state. */
  projects: number;
  found: number;
  notFound: number;
  errors: number;
}

/**
 * The centre of the city in address[0] of every project without coordinates, at the same index as `projects` (null otherwise).
 * One request per state and layer for up to 25 cities; incorporated places first, then census-designated places. A city
 * that matches no Census place exactly is left without a centre.
 */
export async function lookUpCityCentres(projects: CcpiProject[], fetcher: GuardedFetcher, baseLog: Logger): Promise<{ centres: (CityCentre | null)[]; stats: CityCentreStats }> {
  const log = methodLogger(baseLog, 'Lookup', 'lookUpCityCentres');
  const stats: CityCentreStats = { projects: 0, found: 0, notFound: 0, errors: 0 };
  const wanted = projects.map((p) => {
    const loc = p.location as { latitude?: number | null; longitude?: number | null } | null | undefined;
    if (loc?.latitude != null && loc?.longitude != null) return null;
    const a = (Array.isArray(p.address) ? p.address[0] : undefined) as Record<string, unknown> | undefined;
    const city = typeof a?.City === 'string' ? a.City.trim() : '';
    const state = typeof a?.StateProvince === 'string' ? a.StateProvince.trim().toUpperCase() : '';
    return city && STATE_FIPS[state] ? { city, state, key: placeKey(city) } : null;
  });
  stats.projects = wanted.filter(Boolean).length;
  const found = new Map<string, CityCentre>(); // state|key
  const byState = new Map<string, Map<string, string>>(); // state -> key -> name as written
  for (const w of wanted) if (w) byState.set(w.state, (byState.get(w.state) ?? new Map()).set(w.key, w.city));

  const errors: string[] = [];
  let closed = false;
  for (const [state, cities] of byState) {
    for (const layer of PLACE_LAYERS) {
      const left = [...cities].filter(([key]) => !found.has(`${state}|${key}`));
      for (let i = 0; i < left.length && !closed; i += PLACE_BATCH) {
        const chunk = left.slice(i, i + PLACE_BATCH);
        const names = chunk.flatMap(([, name]) => spellings(name));
        const consolidated = chunk.map(([, name]) => `UPPER(BASENAME) LIKE '${likeText(name.toUpperCase())}-%'`);
        const where = `STATE = '${STATE_FIPS[state]}' AND (UPPER(BASENAME) IN (${names.map(sqlText).join(',')}) OR ${consolidated.join(' OR ')})`;
        try {
          const res = await fetcher.get(`${CENSUS_PLACES}/${layer}/query`, {
            accept: 'application/json',
            params: { where, outFields: 'BASENAME,INTPTLAT,INTPTLON', returnGeometry: 'false', f: 'json' },
          });
          const data = JSON.parse(res.body) as { error?: { message?: string }; features?: Feature[] };
          if (data.error) throw new Error(`Census places: ${data.error.message ?? 'ArcGIS error'}`);
          for (const f of data.features ?? []) {
            const basename = clean(f.attributes.BASENAME);
            const lat = num(f.attributes.INTPTLAT);
            const lon = num(f.attributes.INTPTLON);
            if (lat === null || lon === null) continue;
            const exact = placeKey(basename);
            for (const key of censusKeys(basename)) {
              if (!cities.has(key)) continue;
              const id = `${state}|${key}`;
              // the place with exactly that name wins over a consolidated government that starts with it
              if (!found.has(id) || key === exact) found.set(id, { city: key === exact ? basename : cities.get(key)!, state, latitude: lat, longitude: lon });
            }
          }
        } catch (e) {
          stats.errors++;
          errors.push(e instanceof Error ? e.message : String(e));
          if (e instanceof FetchError && (e.type === 'forbidden' || e.type === 'robots_disallowed')) closed = true; // never work around it
        }
      }
    }
  }
  const centres = wanted.map((w) => (w ? (found.get(`${w.state}|${w.key}`) ?? null) : null));
  stats.found = centres.filter(Boolean).length;
  stats.notFound = stats.projects - stats.found;
  log[errors.length ? 'warn' : 'info'](
    { ...stats, firstErrors: errors.slice(0, 3).map((e) => e.slice(0, 200)) },
    `City centres: ${stats.found} of ${stats.projects} project(s) without coordinates`,
  );
  return { centres, stats };
}
