import { describe, expect, it } from 'vitest';
import { COLLECTORS } from '../src/public/collectors/index.js';
import { formatDay, mapRow, parseDay, parseValue, splitFullAddress, stateFromText } from '../src/public/records.js';
import { ctx, fakeTransport, source } from './helpers/transport.js';

const decode = (s: string) => decodeURIComponent(s.replace(/\+/g, ' '));

describe('record helpers', () => {
  it('parses dates the way sources write them', () => {
    expect(parseDay(Date.UTC(2026, 11, 16))).toBe('2026-12-16'); // epoch milliseconds (ArcGIS)
    expect(parseDay('12/16/26', '%m/%d/%y')).toBe('2026-12-16'); // Dallas text dates
    expect(parseDay('2026-12-16T00:00:00.000')).toBe('2026-12-16');
    expect(parseDay('Wed, 16 Dec 2026 10:00:00 GMT')).toBe('2026-12-16');
    expect(parseDay('NULL')).toBeNull();
    expect(parseDay('13/45/26', '%m/%d/%y')).toBeNull();
    expect(formatDay(new Date('2026-12-09T00:00:00Z'), '%m/%d/%y')).toBe('12/09/26');
  });
  it('parses values and addresses', () => {
    expect(parseValue('$1,250,000.50')).toBe(1250000.5);
    expect(parseValue('0')).toBeNull();
    expect(parseValue('unknown')).toBeNull();
    expect(splitFullAddress('1902 N CARROLL AVE, Dallas, TX')).toEqual({ street: '1902 N CARROLL AVE', city: 'Dallas', state: 'TX' });
  });
  it('finds a state in a text by name, ", ST" or place', () => {
    expect(stateFromText('Expansion in Springfield, Missouri')).toBe('MO');
    expect(stateFromText('Plant in Little Rock, AR announced')).toBe('AR');
    expect(stateFromText('New hotel in Fayetteville', { Fayetteville: 'AR' })).toBe('AR');
    expect(stateFromText('Global news with no place')).toBe('');
  });
});

const ARCGIS = source({
  kind: 'arcgis',
  config: {
    date_field: 'Date_Issued', default_state: 'TN',
    fields: { id: 'Permit__', title: 'Purpose', value: 'Const_Cost', date: 'Date_Issued', permit_type: ['Permit_Type_Description', 'Permit_Subtype_Description'], owner_or_contractor: 'Contact', address: { street: 'Address', city: 'City', state: 'State', zip: 'ZIP' }, lat: 'Lat', lon: 'Lon', parcel: 'Parcel' },
  },
});
const feature = (n: number) => ({ attributes: { Permit__: `P${n}`, Purpose: `Warehouse ${n}`, Const_Cost: 1_000_000 * n, Date_Issued: Date.UTC(2026, 11, 16), Permit_Type_Description: 'Building Commercial - New', Permit_Subtype_Description: 'Warehouse', Contact: 'ACME', Address: `${n} MAIN ST`, City: 'NASHVILLE', State: null, ZIP: '37209-1234', Lat: 36.1, Lon: -86.8, Parcel: '0800' } });

describe('collectors', () => {
  it('arcgis: asks for the window, pages while the server says the limit was exceeded, and maps the fields', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((url) => {
      if (url.pathname === '/robots.txt') return { status: 404 };
      const offset = Number(url.searchParams.get('resultOffset'));
      return JSON.stringify({ features: offset === 0 ? [feature(1), feature(2)] : [feature(3)], exceededTransferLimit: offset === 0 });
    }, calls);
    const r = await COLLECTORS.arcgis!(ARCGIS, ctx(transport));
    expect(r.failures).toEqual([]);
    expect(r.items).toHaveLength(3);
    expect(r.items[0]).toMatchObject({ id: 'P1', title: 'Warehouse 1', value: 1_000_000, date: '2026-12-16', permitType: 'Building Commercial - New / Warehouse', owner: '', contact: 'ACME', street: '1 MAIN ST', city: 'NASHVILLE', state: 'TN', zip: '37209', lat: 36.1, lon: -86.8, parcel: '0800', url: 'https://data.example.org' });
    const where = decodeURIComponent(calls.find((c) => c.includes('where='))!.split('where=')[1]!.split('&')[0]!.replace(/\+/g, ' '));
    expect(where).toBe("Date_Issued >= timestamp '2026-12-09 00:00:00'");
  });

  it('maps an owner column to owner, and a contact or owner_or_contractor column to contact (never the owner)', async () => {
    const row = { Owner_Full_Name: 'WHITE SETTLEMENT ISD', Contact: 'jo smith', Who: 'ACME BUILDERS' };
    expect(mapRow({ fields: { owner: 'Owner_Full_Name', contact: 'Contact' } }, row)).toMatchObject({ owner: 'WHITE SETTLEMENT ISD', contact: 'jo smith' });
    expect(mapRow({ fields: { owner_or_contractor: 'Who' } }, row)).toMatchObject({ owner: '', contact: 'ACME BUILDERS' });
  });

  it('maps the optional columns a source names (status, size, units, use, contractor), and leaves out the ones it has no value for', () => {
    const fields = { status: 'Current_Status', square_feet: 'SqFt', units: 'Units', use: 'Specific_Use', contractor: 'contractor', start_date: 'Start' };
    const it1 = mapRow({ fields }, { Current_Status: 'Plan Review', SqFt: '19,269', Units: '12', Specific_Use: 'Public School', contractor: 'HILL & WILKINSON', Start: '2027-02-08' });
    expect(it1).toMatchObject({ status: 'Plan Review', squareFeet: 19269, units: 12, useType: 'Public School', contractor: 'HILL & WILKINSON', startDate: '2027-02-08', contact: '' });
    const it2 = mapRow({ fields }, { Current_Status: '', SqFt: null, Units: '0', Specific_Use: '', contractor: '' });
    for (const k of ['squareFeet', 'units', 'useType', 'contractor', 'startDate', 'endDate']) expect(it2).not.toHaveProperty(k);
    // a source that names none of them keeps the same record shape, so its change-check hashes do not move
    expect(Object.keys(mapRow({ fields: { id: 'x' } }, { x: '1' })).sort()).toEqual(Object.keys(mapRow({ fields: {} }, {})).sort());
  });

  it('arcgis: an ArcGIS error and a failed request become failures, not exceptions', async () => {
    expect((await COLLECTORS.arcgis!(ARCGIS, ctx(fakeTransport(() => JSON.stringify({ error: { message: 'Invalid field' } }))))).failures[0]).toMatch(/Invalid field/);
    expect((await COLLECTORS.arcgis!(ARCGIS, ctx(fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : { status: 403 }))))).failures[0]).toMatch(/403/);
  });

  it('socrata: day texts when the date is stored as text, and the full address in one column', async () => {
    const calls: string[] = [];
    const dallas = source({
      kind: 'socrata', url: 'https://data.example.org/resource/x.json',
      config: { date_field: 'issued_date', date_text_format: '%m/%d/%y', default_state: 'TX', default_city: 'Dallas', fields: { id: 'permit_number', title: 'work_description', value: 'value', date: 'issued_date', date_format: '%m/%d/%y', permit_type: ['permit_type', 'land_use'], owner_or_contractor: 'contractor', address: { full: 'street_address', zip: 'zip_code' } } },
    });
    const transport = fakeTransport(() => JSON.stringify([{ permit_number: 'COM-1', work_description: 'New office', value: '5,000,000', issued_date: '12/16/26', permit_type: 'Commercial', land_use: 'Office', contractor: 'X', street_address: '1902 N CARROLL AVE, Dallas, TX', zip_code: '75204' }]), calls);
    const r = await COLLECTORS.socrata!(dallas, ctx(transport));
    expect(r.items[0]).toMatchObject({ id: 'COM-1', value: 5_000_000, date: '2026-12-16', street: '1902 N CARROLL AVE', city: 'Dallas', state: 'TX', zip: '75204', permitType: 'Commercial / Office', url: 'https://data.example.org/resource/x?permit=COM-1' });
    const where = decode(calls.find((c) => c.includes('where'))!);
    expect(where).toContain("issued_date in('12/09/26','12/10/26'");
    expect(where).toContain("'12/19/26')");
  });

  it('socrata: a plain date field uses >= and an error object is a failure', async () => {
    const kc = source({ kind: 'socrata', url: 'https://data.example.org/resource/y.json', config: { date_field: 'issueddate', fields: { id: 'permitnum', title: 'description', date: 'issueddate', address: { street: 'a' } } } });
    const calls: string[] = [];
    await COLLECTORS.socrata!(kc, ctx(fakeTransport(() => '[]', calls)));
    expect(decode(calls.find((c) => c.includes('where'))!)).toContain("issueddate >= '2026-12-09T00:00:00'");
    expect((await COLLECTORS.socrata!(kc, ctx(fakeTransport(() => JSON.stringify({ message: 'Query coordinator error' }))))).failures[0]).toMatch(/Query coordinator error/);
  });

  it('socrata: the source filter is added to the date filter, and "City, ST ZIP" and title fallbacks are read', async () => {
    const kc = source({
      kind: 'socrata', url: 'https://data.example.org/resource/k.json',
      config: {
        date_field: 'application_date', where: "permit_type = 'CPPU - Building (Commercial)' AND work_class != 'Grading Only'",
        fields: { id: 'permit_number', title: ['project', 'work_class'], date: 'application_date', status: 'permit_status', address: { street: 'main_address_line1', city_state_zip: 'main_address_line2' } },
        default_state: 'MO',
      },
    });
    const calls: string[] = [];
    const rows = [
      { permit_number: 'A1', project: 'Clinic fit-out', work_class: 'Renovation', permit_status: 'Issued', application_date: '2026-12-14T10:44:45.427', main_address_line1: '2401 Gillham Rd FL 3', main_address_line2: 'Kansas City, MO 64108' },
      { permit_number: 'A2', project: '', work_class: 'New', main_address_line1: '1 Main St', main_address_line2: 'Grandview, mo' },
    ];
    const r = await COLLECTORS.socrata!(kc, ctx(fakeTransport(() => JSON.stringify(rows), calls)));
    expect(decode(calls.find((c) => c.includes('where'))!)).toContain("(application_date >= '2026-12-09T00:00:00') AND (permit_type = 'CPPU - Building (Commercial)' AND work_class != 'Grading Only')");
    expect(r.items.map((i) => [i.title, i.status, i.street, i.city, i.state, i.zip, i.date])).toEqual([
      ['Clinic fit-out', 'Issued', '2401 Gillham Rd FL 3', 'Kansas City', 'MO', '64108', '2026-12-14'],
      ['New', '', '1 Main St', 'Grandview', 'MO', '', null],
    ]);
  });

  it('edgar: only the wanted forms inside the window, one request per company', async () => {
    const sec = source({ kind: 'edgar', url: null, config: { min_interval_seconds: 0.15, forms: ['8-K', '10-Q'], companies: { Simon: '0001063761', Kimco: '0000879101' } } });
    const body = JSON.stringify({ filings: { recent: { form: ['8-K', '4', '10-Q', '8-K'], filingDate: ['2026-12-15', '2026-12-15', '2026-12-10', '2026-11-01'], accessionNumber: ['0001-26-1', '0001-26-2', '0001-26-3', '0001-26-4'], primaryDocument: ['a.htm', 'b.htm', 'c.htm', 'd.htm'], primaryDocDescription: ['8-K', '', '10-Q', '8-K'], items: ['2.02,9.01', '', '', ''] } } });
    const calls: string[] = [];
    const r = await COLLECTORS.edgar!(sec, ctx(fakeTransport((u) => (u.hostname === 'data.sec.gov' ? body : { status: 404 }), calls)));
    expect(calls.filter((c) => c.startsWith('/submissions'))).toEqual(['/submissions/CIK0001063761.json', '/submissions/CIK0000879101.json']);
    expect(r.items.map((i) => `${i.owner}:${i.id}`)).toEqual(['Simon:0001-26-1', 'Simon:0001-26-3', 'Kimco:0001-26-1', 'Kimco:0001-26-3']);
    expect(r.items[0]).toMatchObject({ title: 'Simon 8-K filed 2026-12-15', permitType: '8-K', date: '2026-12-15', url: 'https://www.sec.gov/Archives/edgar/data/1063761/000126 1/a.htm'.replace(' ', '') });
  });

  it('edgar: one failing company does not stop the others', async () => {
    const sec = source({ kind: 'edgar', url: null, config: { forms: ['8-K'], companies: { A: '0000000001', B: '0000000002' } } });
    const good = JSON.stringify({ filings: { recent: { form: ['8-K'], filingDate: ['2026-12-15'], accessionNumber: ['x-1'], primaryDocument: ['a.htm'] } } });
    const r = await COLLECTORS.edgar!(sec, ctx(fakeTransport((u) => (u.pathname.includes('0000000001') ? { status: 500 } : u.pathname.includes('0000000002') ? good : { status: 404 }))));
    expect(r.items).toHaveLength(1);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatch(/A \(CIK 0000000001\)/);
  });

  it('rss: window, keywords and state match', async () => {
    const rss = source({ kind: 'rss', url: 'https://wire.example.org/feed.rss', config: { require_state_match: true, keywords: ['expansion', 'hotel'], places: { Nashville: 'TN' } } });
    const feed = `<?xml version="1.0"?><rss><channel>
      <item><title>Acme announces expansion in Nashville</title><description>&lt;p&gt;A &lt;b&gt;new&lt;/b&gt; plant&lt;/p&gt;</description><link>https://wire.example.org/a</link><guid>g-a</guid><pubDate>Fri, 18 Dec 2026 14:30:00 GMT</pubDate></item>
      <item><title>Hotel opens in Ohio</title><link>https://wire.example.org/b</link><pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>Expansion in Missouri, old news</title><link>https://wire.example.org/c</link><pubDate>Mon, 01 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>Quarterly results Texas</title><link>https://wire.example.org/d</link><pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate></item>
    </channel></rss>`;
    const r = await COLLECTORS.rss!(rss, ctx(fakeTransport(() => feed)));
    expect(r.failures).toEqual([]);
    // Ohio is a state too, so the hotel item passes here; the pre-filter drops it later because Ohio is not an enabled state.
    expect(r.items.map((i) => [i.title, i.state])).toEqual([['Acme announces expansion in Nashville', 'TN'], ['Hotel opens in Ohio', 'OH']]);
    expect(r.items[0]).toMatchObject({ id: 'g-a', title: 'Acme announces expansion in Nashville', description: 'A new plant', state: 'TN', date: '2026-12-18', url: 'https://wire.example.org/a' });
  });

  it('rss: reads Atom feeds too', async () => {
    const atom = source({ kind: 'rss', url: 'https://wire.example.org/atom', config: { keywords: ['plant'] } });
    const feed = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>New plant in Texas</title><link href="https://wire.example.org/x"/><id>x1</id><updated>2026-12-17T10:00:00Z</updated><summary>Details</summary></entry></feed>`;
    const r = await COLLECTORS.rss!(atom, ctx(fakeTransport(() => feed)));
    expect(r.items[0]).toMatchObject({ title: 'New plant in Texas', url: 'https://wire.example.org/x', date: '2026-12-17', state: 'TX' });
  });

  const PAGE = (rows: string) => `<html><body>${rows}</body></html>`;
  it('page check: keeps matching links, dates them from the list markup, falls back to first seen', async () => {
    const page = source({
      kind: 'page_check', url: 'https://gov.example.org/news',
      config: { link_pattern: '^https://gov\\.example\\.org/news/post/', keywords: ['expansion'], exclude_keywords: ['newsletter'], default_state: 'TX', list_date_regex: 'date-month">\\s*([A-Za-z]{3})[a-z]*\\s*</span>\\s*<span class="date-day">\\s*(\\d{1,2})' },
    });
    const html = PAGE(`
      <div class="item"><span class="date-month">Dec</span><span class="date-day">17</span>
      <a href="/news/post/one">Governor announces expansion of Acme plant</a></div>
      ${'\n'.repeat(15)}
      <div class="item"><a href="/news/post/two">Another expansion with no date shown</a></div>
      <div class="item"><a href="/news/post/three">Weekly newsletter on the expansion</a></div>
      <div class="item"><a href="/about">Expansion information page here</a></div>
      <div class="item"><a href="/news/post/four">Short</a></div>`);
    const r = await COLLECTORS.page_check!(page, ctx(fakeTransport(() => html)));
    expect(r.items.map((i) => [i.url, i.date, i.dateBasis])).toEqual([
      ['https://gov.example.org/news/post/one', '2026-12-17', 'published'],
      ['https://gov.example.org/news/post/two', '2026-12-19', 'first_seen'],
    ]);
    expect(r.items[0]).toMatchObject({ title: 'Governor announces expansion of Acme plant', state: 'TX', id: 'https://gov.example.org/news/post/one' });
  });

  it('page check: reads the date from the linked page, and not again for a known id', async () => {
    const ded = source({ kind: 'page_check', url: 'https://ded.example.org/press-room', config: { link_pattern: '^https://ded\\.example\\.org/press-room/.+', detail_date_regex: 'news-date.*?datetime="(\\d{4}-\\d{2}-\\d{2})', default_state: 'MO' } });
    const calls: string[] = [];
    const transport = fakeTransport((u) => (u.pathname === '/press-room' ? PAGE('<a href="/press-room/new-plant-opens">New plant opens in Springfield</a><a href="/press-room/old-news-item">Old facility news item here</a>') : u.pathname === '/press-room/new-plant-opens' ? '<div class="field--name-field-news-date"><time datetime="2026-12-12">' : u.pathname === '/press-room/old-news-item' ? '<div class="news-date"><time datetime="2026-10-01">' : { status: 404 }), calls);
    const r = await COLLECTORS.page_check!(ded, ctx(transport));
    expect(r.items.map((i) => [i.title.slice(0, 9), i.date, i.dateBasis])).toEqual([['New plant', '2026-12-12', 'published']]); // the date comes from the linked page; the old item is outside the window
    const known = await COLLECTORS.page_check!(ded, ctx(fakeTransport(() => PAGE('<a href="/press-room/new-plant-opens">New plant opens in Springfield</a>'), (calls.length = 0, calls)), { knownIds: new Set(['https://ded.example.org/press-room/new-plant-opens']) }));
    expect(calls.filter((c) => c.includes('new-plant-opens'))).toEqual([]); // no detail request
    expect(known.items).toHaveLength(0); // a link stored before is not a new item
  });

  it('page check: a failed detail page is recorded but the item is still kept', async () => {
    const ded = source({ kind: 'page_check', url: 'https://ded.example.org/press-room', config: { link_pattern: '.', detail_date_regex: '(\\d{4}-\\d{2}-\\d{2})' } });
    const r = await COLLECTORS.page_check!(ded, ctx(fakeTransport((u) => (u.pathname === '/press-room' ? PAGE('<a href="/x/one-long-title-here">One long title here</a>') : { status: u.pathname === '/robots.txt' ? 404 : 500 }))));
    expect(r.items).toHaveLength(1);
    expect(r.failures[0]).toMatch(/detail/);
  });
});
