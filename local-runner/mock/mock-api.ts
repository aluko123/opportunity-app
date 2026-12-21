// Local stand-in for the ConstructConnect Project Intelligence V2 API.
// Run: npm run mock-api (from opportunity-app or local-runner). MOCK_PORT, MOCK_TOTAL, MOCK_FAIL_RATE are optional.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EXPAND_SECTIONS, CONTRACT_TYPES, OWNERSHIP, buildDataset, type MockRecord } from './mock-data.js';

const TOTAL = Number(process.env.MOCK_TOTAL ?? 60);
const PORT = Number(process.env.MOCK_PORT ?? 4010);
const FAIL_RATE = Number(process.env.MOCK_FAIL_RATE ?? 0); // 0..1, random 503s to exercise retries
const data = buildDataset(TOTAL);

type Json = Record<string, unknown>;
class BadRequest extends Error {}

const num = (v: unknown, name: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || Number.isNaN(v)) throw new BadRequest(`${name} must be a number`);
  return v;
};

function miles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}

export function query(body: Json, forceIds = false): Json {
  const filters = { ...body, ...((body.filters as Json | undefined) ?? {}) } as Json;

  // $expand: string or array
  const rawExpand = body.$expand;
  const expand = (Array.isArray(rawExpand) ? rawExpand : typeof rawExpand === 'string' ? rawExpand.split(',') : []).map((s) => String(s).trim());
  for (const e of expand) {
    if (!(EXPAND_SECTIONS as readonly string[]).includes(e)) throw new BadRequest(`Invalid $expand value "${e}"`);
  }

  // paging
  let size = num(body.page_size, 'page_size') ?? 25;
  let offset: number;
  if (body.limit !== undefined || body.offset !== undefined) {
    size = num(body.limit, 'limit') ?? 25;
    offset = num(body.offset, 'offset') ?? 0;
  } else {
    const page = num(body.page_number, 'page_number') ?? 1;
    if (page < 1) throw new BadRequest('page_number must be >= 1');
    offset = (page - 1) * size;
  }
  if (size < 1 || offset < 0) throw new BadRequest('page_size/limit must be >= 1 and offset >= 0');
  const sortDir = (body.sortDir as string | undefined) ?? 'desc';
  if (sortDir !== 'asc' && sortDir !== 'desc') throw new BadRequest('sortDir must be asc or desc');

  const lat = num(filters.latitude, 'latitude');
  const lon = num(filters.longitude, 'longitude');
  const radius = num(filters.radiusMiles, 'radiusMiles');
  if ([lat, lon, radius].some((x) => x !== undefined) && [lat, lon, radius].some((x) => x === undefined)) {
    throw new BadRequest('latitude, longitude and radiusMiles must be supplied together');
  }
  if (typeof filters.ownership === 'string' && !(OWNERSHIP as readonly string[]).includes(filters.ownership)) {
    throw new BadRequest(`Invalid ownership "${filters.ownership}"`);
  }
  if (typeof filters.contractType === 'string' && !(CONTRACT_TYPES as readonly string[]).includes(filters.contractType)) {
    throw new BadRequest(`Invalid contractType "${filters.contractType}"`);
  }
  // stateAbbr is a string or an array of codes ("send an array to search several states in one call", ProjectLeads v2 guide)
  const rawStates = filters.stateAbbr;
  if (rawStates !== undefined && !(typeof rawStates === 'string' || (Array.isArray(rawStates) && rawStates.every((x) => typeof x === 'string')))) {
    throw new BadRequest('stateAbbr must be a string or an array of strings');
  }
  const stateAbbrs = (rawStates === undefined ? [] : Array.isArray(rawStates) ? rawStates : [rawStates]).map((x) => (x as string).toLowerCase());
  const csiFilter = (filters.csiCodes as string[] | undefined) ?? [];
  if (csiFilter.length > 50) throw new BadRequest('csiCodes accepts at most 50 items');

  const from = (filters.fromTimestamp ?? filters.updatedAfter) as string | undefined;
  const to = (filters.toTimestamp ?? filters.updatedBefore) as string | undefined;
  const ids = [...((body.ccpiProjectIds as number[] | undefined) ?? []), ...((body.projectIds as number[] | undefined) ?? [])];
  if (forceIds && ids.length === 0) throw new BadRequest('Provide ccpiProjectIds or projectIds');
  const ccpiIds = new Set((body.ccpiProjectIds as number[] | undefined) ?? []);
  const legacyIds = new Set((body.projectIds as number[] | undefined) ?? []);

  const between = (v: number | null, min: unknown, max: unknown) =>
    (min === undefined || (v !== null && v >= (min as number))) && (max === undefined || (v !== null && v <= (max as number)));
  const str = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : undefined);

  const matches = (r: MockRecord): boolean => {
    const p = r.project;
    const a = p.address[0];
    if (ccpiIds.size + legacyIds.size > 0 && !(ccpiIds.has(p.ccpiProjectId as number) || legacyIds.has(p.projectId as number))) return false;
    if (from && r.updatedAt < new Date(from)) return false;
    if (to && r.updatedAt > new Date(`${to}T23:59:59Z`)) return false;
    if (stateAbbrs.length ? !stateAbbrs.includes(str(a?.StateProvince) ?? '') : filters.stateName && str(r.stateName) !== str(filters.stateName)) return false;
    if (filters.city && str(a?.City) !== str(filters.city)) return false;
    if (filters.zipCode && a?.PostalCode !== filters.zipCode) return false;
    if (filters.countyName && str(r.countyName) !== str(filters.countyName)) return false;
    if (filters.ownership && p.ownership !== filters.ownership) return false;
    if (filters.contractType && p.contractType !== filters.contractType) return false;
    if (filters.documentStatusName && p.documentAcqAvailabilityName !== filters.documentStatusName) return false;
    if (filters.buildingUseName && !p.categories.some((c) => str(c.Name) === str(filters.buildingUseName))) return false;
    if (!between(p.projectValue, filters.projectValueMin, filters.projectValueMax)) return false;
    if (!between(p.squareFootage, filters.squareFootageMin, filters.squareFootageMax)) return false;
    if (!between(p.floorsAboveGround, filters.floorsMin, filters.floorsMax)) return false;
    if (!between(p.units, filters.unitsMin, filters.unitsMax)) return false;
    if (filters.hasDocuments === true && p.documentCount < 1) return false;
    if (csiFilter.length && !csiFilter.some((c) => (p.csiCodes ?? '').startsWith(c) || (p.csiCodes ?? '').includes(c))) return false;
    if (lat !== undefined && lon !== undefined && radius !== undefined) {
      if (p.location.latitude === null || p.location.longitude === null) return false;
      if (miles(lat, lon, p.location.latitude, p.location.longitude) > radius) return false;
    }
    return true;
  };

  const sorted = data.filter(matches).sort((x, y) => (sortDir === 'asc' ? x.index - y.index : y.index - x.index));
  const results = sorted.slice(offset, offset + size).map((r) => {
    const out: Json = { ...r.project };
    for (const e of expand) out[e] = r.expanded[e as (typeof EXPAND_SECTIONS)[number]];
    return out;
  });
  return { totalRowCount: sorted.length, rowsReturned: results.length, results };
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function handle(req: IncomingMessage, res: ServerResponse, raw: string) {
  const url = new URL(req.url ?? '/', 'http://x');
  const byIds = url.pathname.endsWith('/ProjectLeads/ByIds');
  if (req.method !== 'POST' || !(byIds || url.pathname.endsWith('/ProjectLeads'))) {
    return send(res, 404, { name: 'NotFound', message: 'Unknown route' });
  }
  if (!url.searchParams.get('x-api-key')) {
    return send(res, 401, { name: 'Unauthorized', message: 'Missing or invalid authentication credentials.' });
  }
  if (FAIL_RATE > 0 && Math.random() < FAIL_RATE) {
    console.log('mock: injecting 503');
    return send(res, 503, { name: 'ServiceUnavailable', message: 'Injected failure' });
  }
  try {
    const body = raw ? (JSON.parse(raw) as Json) : {};
    const out = query(body, byIds);
    console.log(`mock: ${url.pathname} page=${body.page_number ?? '-'} size=${body.page_size ?? '-'} -> ${out.rowsReturned}/${out.totalRowCount}`);
    send(res, 200, out);
  } catch (err) {
    const message = err instanceof SyntaxError ? 'Request body is not valid JSON' : (err as Error).message;
    if (err instanceof BadRequest || err instanceof SyntaxError) {
      return send(res, 400, { name: 'BadRequest', message: 'BadRequest, validation of input parameters failed with errors.', errors: message });
    }
    console.error(err);
    send(res, 500, { name: 'InternalServerError', message });
  }
}

/** Starts the mock on `port` (0 = any free port). Used by `npm run mock-api` and the end-to-end test. */
export function startMockServer(port = PORT): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => handle(req, res, raw));
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1]?.endsWith('mock-api.ts') || process.argv[1]?.endsWith('mock-api.js')) {
  const profile = process.env.APP_PROFILE ?? 'local';
  if (profile !== 'local') {
    console.error(`mock API only runs with APP_PROFILE=local (got "${profile}")`);
    process.exit(1);
  }
  const server = await startMockServer();
  const { port } = server.address() as AddressInfo;
  console.log(`mock ConstructConnect API on http://localhost:${port}/ccpi/v2 (${TOTAL} projects)`);
}
