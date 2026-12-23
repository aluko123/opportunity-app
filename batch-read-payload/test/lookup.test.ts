import { describe, expect, it } from 'vitest';
import { CENSUS_GEOCODER, CENSUS_PLACES, addressKey, lookUpCityCentres, lookUpFacts, parcelLookupOf, placeKey, sameAddress } from '../src/public/lookup.js';
import { blankRecord, type RawRecord } from '../src/public/records.js';
import { fakeTransport, fetcherFor, log, source } from './helpers/transport.js';

const PARCELS = 'https://gis.county.example/arcgis/rest/services/Parcels/FeatureServer/0/query';
const byId = source({
  config: { parcel_lookup: { name: 'Test County parcels', url: PARCELS, match: 'parcel_id', id_field: 'APN', owner_field: 'Owner', land_use_field: 'LU', lat_field: 'Lat', lon_field: 'Lon' } },
});
const byAddress = source({
  config: { parcel_lookup: { name: 'Test County parcels', url: PARCELS, match: 'address', address_field: 'Situs', parcel_field: 'PIN', owner_field: 'Owner', land_use_field: 'Code', land_use_codes: { F1: 'Commercial real property' }, centroid: true } },
});
const rec = (over: Partial<RawRecord>): RawRecord => ({ ...blankRecord(), id: 'R1', city: 'FORT WORTH', state: 'TX', zip: '76108', ...over });
const parcel = (attributes: Record<string, unknown>, centroid?: { x: number; y: number }) => ({ attributes, ...(centroid ? { centroid } : {}) });
const census = (matchedAddress: string, x = -97.5, y = 32.75, state = 'TX') => JSON.stringify({ result: { addressMatches: [{ matchedAddress, coordinates: { x, y }, addressComponents: { state } }] } });
const whereOf = (call: string) => new URLSearchParams(call.split('?')[1]).get('where');

describe('address matching', () => {
  it('reads the number, direction, street name and type, and drops the unit', () => {
    expect(addressKey('601 N Blue Haze Dr Ste 2')).toEqual({ number: '601', dir: 'N', name: 'BLUE HAZE', suffix: 'DR', postDir: '' });
    expect(addressKey('4400 BROADWAY BLVD FL 5')).toEqual({ number: '4400', dir: '', name: 'BROADWAY', suffix: 'BLVD', postDir: '' });
    expect(addressKey('117 E BELKNAP ST ')).toEqual({ number: '117', dir: 'E', name: 'BELKNAP', suffix: 'ST', postDir: '' });
    expect(addressKey('Main Street')).toBeNull(); // no house number: never matched by address
  });

  it('a different street type or direction is another property; a missing part on one side is not a conflict', () => {
    expect(sameAddress(addressKey('1100 Porter St'), addressKey('1100 PORTER RD'))).toBe(false); // the geocoder's guess seen live
    expect(sameAddress(addressKey('315 W 75TH ST'), addressKey('315 E 75TH ST'))).toBe(false);
    expect(sameAddress(addressKey('1601 E 18TH ST'), addressKey('1601 E 18TH TER'))).toBe(false);
    expect(sameAddress(addressKey('1905 Mistletoe Boulevard'), addressKey('1905 MISTLETOE BLVD'))).toBe(true);
    expect(sameAddress(addressKey('315 75TH ST'), addressKey('315 W 75TH ST'))).toBe(true);
    expect(sameAddress(addressKey('601 BLUE HAZE DR'), addressKey('6011 BLUE HAZE DR'))).toBe(false);
  });
});

describe('lookups', () => {
  it('parcel_id: one request for all parcel numbers fills owner, land use and coordinates', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) =>
      u.pathname === '/robots.txt' ? { status: 404 } : JSON.stringify({ features: [parcel({ APN: '0800', Owner: 'WAREHOUSE VENTURES,  GP', LU: 'LIGHT MANUFACTURING', Lat: 36.1, Lon: -86.8 })] }),
    calls);
    const a = rec({ id: 'A', parcel: '0800', lat: 36.2, lon: -86.7 });
    const b = rec({ id: 'B', parcel: '0900' });
    const stats = await lookUpFacts(byId, [a, b], fetcherFor(transport), log);
    expect(calls.filter((c) => c.includes('where='))).toHaveLength(1);
    expect(whereOf(calls.find((c) => c.includes('where='))!)).toBe("APN IN ('0800','0900')");
    expect(a.lookup).toEqual({ source: 'Test County parcels (parcel 0800)', parcelId: '0800', owner: 'WAREHOUSE VENTURES, GP', landUse: 'LIGHT MANUFACTURING', lat: 36.1, lon: -86.8 });
    expect(b.lookup).toBeUndefined();
    expect(stats).toEqual({ records: 2, parcel: 1, geocoded: 0, ambiguous: 0, notFound: 1, errors: 0 }); // B has no street: no geocoder call
  });

  it('with a parcel register every record is looked up (land use); without one, only records missing coordinates', async () => {
    const calls: string[] = [];
    const named = rec({ owner: 'ACME', parcel: '0800', lat: 1, lon: 2 });
    const stats = await lookUpFacts(byId, [named], fetcherFor(fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : JSON.stringify({ features: [parcel({ APN: '0800', Owner: 'LANDCO', LU: 'RETAIL' })] })), calls)), log);
    expect(stats).toMatchObject({ records: 1, parcel: 1 });
    expect(named.lookup).toMatchObject({ owner: 'LANDCO', landUse: 'RETAIL' }); // kept as a lookup; the permit's own owner still wins in the mapper

    const none: string[] = [];
    const plain = source({ config: {} });
    expect(await lookUpFacts(plain, [rec({ street: '1 MAIN ST', lat: 1, lon: 2 })], fetcherFor(fakeTransport(() => '{}', none)), log)).toMatchObject({ records: 0 });
    expect(none).toEqual([]);
  });

  it('address: keeps only the parcel with the same address, translates the land use code, and uses the parcel centre', async () => {
    const transport = fakeTransport((u) =>
      u.pathname === '/robots.txt' ? { status: 404 } : JSON.stringify({ features: [
        parcel({ Situs: '601 BLUE HAZE CT', PIN: 'X1', Owner: 'SOMEONE ELSE', Code: 'A' }, { x: -97.0, y: 32.0 }),
        parcel({ Situs: '601 BLUE HAZE DR ', PIN: 'P1', Owner: 'WHITE SETTLEMENT ISD', Code: 'F1' }, { x: -97.502, y: 32.751 }),
      ] }),
    );
    const r = rec({ street: '601 BLUE HAZE DR', owner: 'WHITE SETTLEMENT, ISD' });
    const stats = await lookUpFacts(byAddress, [r], fetcherFor(transport), log);
    expect(r.lookup).toEqual({ source: 'Test County parcels (parcel P1)', parcelId: 'P1', owner: 'WHITE SETTLEMENT ISD', landUse: 'Commercial real property', lat: 32.751, lon: -97.502 });
    expect(stats).toMatchObject({ parcel: 1, geocoded: 0, notFound: 0 });
  });

  it('address: two parcels at one address with different owners are ambiguous and left empty', async () => {
    const transport = fakeTransport((u) => {
      if (u.pathname === '/robots.txt') return { status: 404 };
      if (u.href.startsWith(CENSUS_GEOCODER)) return JSON.stringify({ result: { addressMatches: [] } });
      return JSON.stringify({ features: [parcel({ Situs: '2401 N MAIN ST', PIN: 'A', Owner: 'ONE LLC' }), parcel({ Situs: '2401 N MAIN ST', PIN: 'B', Owner: 'TWO LLC' })] });
    });
    const r = rec({ street: '2401 N MAIN ST' });
    const stats = await lookUpFacts(byAddress, [r], fetcherFor(transport), log);
    expect(r.lookup).toBeUndefined();
    expect(stats).toMatchObject({ parcel: 0, ambiguous: 1, notFound: 0 });
  });

  it('address: several parcels of one owner (a campus) give the owner but no single parcel number', async () => {
    const transport = fakeTransport((u) =>
      u.pathname === '/robots.txt' ? { status: 404 } : JSON.stringify({ features: [parcel({ Situs: '801 7TH AVE', PIN: 'A', Owner: 'COOK CHILDRENS', Code: 'F1' }, { x: 1, y: 2 }), parcel({ Situs: '801 7TH AVE', PIN: 'B', Owner: 'Cook Childrens', Code: 'F1' }, { x: 1, y: 2 })] }),
    );
    const r = rec({ street: '801 7TH AVE' });
    await lookUpFacts(byAddress, [r], fetcherFor(transport), log);
    expect(r.lookup).toMatchObject({ owner: 'COOK CHILDRENS', parcelId: null, landUse: 'Commercial real property', source: 'Test County parcels (2 parcels of one owner)' });
  });

  it('geocoder: gives coordinates when no parcel matched, but only for the same street', async () => {
    const answer = (matched: string) =>
      fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : u.href.startsWith(CENSUS_GEOCODER) ? census(matched) : JSON.stringify({ features: [] })));
    const right = rec({ street: '137 McPherson Blvd', owner: 'KDR Development' });
    expect(await lookUpFacts(byAddress, [right], fetcherFor(answer('137 MCPHERSON BLVD, FORT WORTH, TX, 76140')), log)).toMatchObject({ parcel: 0, geocoded: 1, notFound: 0 });
    expect(right.lookup).toEqual({ source: 'US Census geocoder', parcelId: null, owner: null, landUse: null, lat: 32.75, lon: -97.5 });

    const wrong = rec({ street: '1100 Porter St', city: 'NASHVILLE', state: 'TN', zip: '37203' });
    expect(await lookUpFacts(byAddress, [wrong], fetcherFor(answer('1100 PORTER RD, NASHVILLE, TN, 37206')), log)).toMatchObject({ geocoded: 0, notFound: 1 });
    expect(wrong.lookup).toBeUndefined();
  });

  it('a failed lookup is counted, never thrown; a 403 stops that service for the rest of the run', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : u.href.startsWith(CENSUS_GEOCODER) ? { status: 500 } : { status: 403 }), calls);
    const records = [rec({ id: '1', street: '1 MAIN ST' }), rec({ id: '2', street: '2 MAIN ST' })];
    const stats = await lookUpFacts(byAddress, records, fetcherFor(transport), log);
    expect(calls.filter((c) => c.startsWith('/arcgis'))).toHaveLength(1); // the second record does not ask the parcel service again
    expect(stats).toMatchObject({ records: 2, parcel: 0, errors: 3, notFound: 2 });
  });

  it('rejects an incomplete parcel_lookup setting with the source name', () => {
    expect(() => parcelLookupOf(source({ name: 'bad', config: { parcel_lookup: { name: 'X', url: PARCELS, owner_field: 'O', match: 'address' } } }))).toThrow(/bad.*address_field/);
  });
});

describe('city centres', () => {
  const project = (City: string | null, StateProvince: string, location: unknown = null) => ({ title: 'x', address: [{ AddressLine1: null, City, StateProvince, PostalCode: null }], location });
  const place = (BASENAME: string, INTPTLAT: string, INTPTLON: string) => ({ attributes: { BASENAME, INTPTLAT, INTPTLON } });

  it('one spelling for Saint/St./St, Fort/Ft. and hyphens', () => {
    expect(placeKey('ST. LOUIS')).toBe(placeKey('Saint Louis'));
    expect(placeKey('Ft. Worth')).toBe(placeKey('Fort Worth'));
    expect(placeKey('Winston-Salem')).toBe('winston salem');
  });

  it('asks once per state and layer, only for projects without coordinates, and matches the Census names', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) => {
      if (u.pathname === '/robots.txt') return { status: 404 };
      const where = u.searchParams.get('where') ?? '';
      if (u.pathname.endsWith('/4/query') && where.startsWith("STATE = '29'")) return JSON.stringify({ features: [place('St. Louis', '+38.6356988', '-090.2445816')] });
      if (u.pathname.endsWith('/4/query') && where.startsWith("STATE = '47'"))
        return JSON.stringify({ features: [place('Nashville-Davidson metropolitan government (balance)', '+36.1721781', '-086.7846022')] });
      if (u.pathname.endsWith('/5/query') && where.startsWith("STATE = '48'")) return JSON.stringify({ features: [place('The Woodlands', '+30.1725620', '-095.5098125')] });
      return JSON.stringify({ features: [] });
    }, calls);
    const projects = [
      project('Saint Louis', 'mo'),
      project('NASHVILLE', 'TN'),
      project('The Woodlands', 'TX'),
      project('Nowhere', 'TX'),
      project('Kansas City', 'MO', { latitude: 39.1, longitude: -94.5 }), // has coordinates: not looked up
      project(null, 'TX'), // no city
    ];
    const { centres, stats } = await lookUpCityCentres(projects, fetcherFor(transport), log);
    expect(centres).toEqual([
      { city: 'St. Louis', state: 'MO', latitude: 38.6356988, longitude: -90.2445816 },
      { city: 'NASHVILLE', state: 'TN', latitude: 36.1721781, longitude: -86.7846022 },
      { city: 'The Woodlands', state: 'TX', latitude: 30.172562, longitude: -95.5098125 },
      null, null, null,
    ]);
    expect(stats).toEqual({ projects: 4, found: 3, notFound: 1, errors: 0 });
    const queries = calls.filter((c) => c.includes('/query'));
    expect(queries.every((c) => c.startsWith(new URL(CENSUS_PLACES).pathname))).toBe(true);
    // MO and TN found in layer 4; TX asks layer 4, then layer 5 for both TX cities
    expect(queries).toHaveLength(4);
    expect(decodeURIComponent(queries.find((c) => c.includes('%2729%27'))!.replace(/\+/g, ' '))).toContain("'SAINT LOUIS','ST. LOUIS','ST LOUIS'");
  });

  it('a 403 is counted and stops the lookups; nothing is thrown', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : { status: 403 }), calls);
    const { centres, stats } = await lookUpCityCentres([project('Dallas', 'TX'), project('Memphis', 'TN')], fetcherFor(transport), log);
    expect(centres).toEqual([null, null]);
    expect(stats).toEqual({ projects: 2, found: 0, notFound: 2, errors: 1 });
    expect(calls.filter((c) => c.includes('/query'))).toHaveLength(1);
  });
});
