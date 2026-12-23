import { describe, expect, it } from 'vitest';
import { COLLECTORS } from '../src/public/collectors/index.js';
import { parseTabsDetail } from '../src/public/collectors/tabs.js';
import { ctx, fakeTransport, source } from './helpers/transport.js';

const SEARCH = 'https://www.tdlr.example/TABS/Search/SearchProjects';
const DETAIL = 'https://www.tdlr.example/TABS/Search/Project/';
const TABS = source({ name: 'texas_tdlr_tabs', kind: 'tabs', stateCode: 'TX', url: SEARCH, config: { counties: { Tarrant: 2220, Dallas: 2057 }, detail_min_cost: 2_000_000, detail_url: DETAIL, page_size: 2 } });

const row = (n: number, cost: number | null, extra: Record<string, unknown> = {}) => ({
  ProjectId: `id-${n}`, ProjectNumber: `TABS20270000${n}`, DataVersionId: 900001, ProjectName: `Project ${n}`, ProjectStatus: 3008,
  ProjectCreatedOn: '2026-12-21T09:00:00.1', FacilityName: `Facility ${n}`, City: 1, County: 2220, TypeOfWork: 9001,
  EstimatedCost: cost, EstimatedStartDate: '2027-02-08T00:00:00', EstimatedEndDate: '2028-06-08T00:00:00', ...extra,
});

// The structure of a real detail page: a label element, then its value element; people's contacts sit between the sections.
const detailPage = `<html><head><script>var x = "Owner Name:";</script></head><body>
<dl><dt>Project Name:</dt><dd>TRINITY BANK CAMPUS</dd><dt>Location Address:</dt><dd>3500 W VICKERY BLVD<br/>Fort Worth, TX 76107</dd>
<dt>Location County:</dt><dd>Tarrant</dd><dt>Start Date:</dt><dd>2/8/2027</dd><dt>Completion Date:</dt><dd>6/8/2028</dd>
<dt>Estimated Cost:</dt><dd>$8,000,000</dd><dt>Type of Work:</dt><dd>New Construction</dd>
<dt>Type of Funds:</dt><dd>This project is privately funded, on private land for private use.</dd>
<dt>Scope of Work:</dt><dd>New construction of a 19,269 SF, two-story bank headquarters &amp; drive-thru.</dd>
<dt>Square Footage:</dt><dd>19,269 ft<sup>2</sup></dd><dt>Current Status:</dt><dd>
   Project Registered</dd></dl>
<h3>PERSON FILING FORM</h3><dt>Contact Name:</dt><dd>Jane Filer</dd>
<h3>OWNER</h3><dt>Owner Name:</dt><dd>TRINITY BANK N A</dd><dt>Owner Phone:</dt><dd>817-555-0100</dd><dt>Contact Name:</dt><dd>John Owner</dd>
<h3>TENANT</h3><p>Not Assigned</p>
<h3>DESIGN FIRM</h3><dt>Design Firm Name:</dt><dd>MODUS Architecture</dd>
</body></html>`;

describe('TDLR TABS', () => {
  it('reads the labelled fields of a detail page, and no person', () => {
    expect(parseTabsDetail(detailPage)).toEqual({
      street: '3500 W VICKERY BLVD', city: 'Fort Worth', state: 'TX', zip: '76107', county: 'Tarrant', owner: 'TRINITY BANK N A', architect: 'MODUS Architecture',
      tenant: '', scope: 'New construction of a 19,269 SF, two-story bank headquarters & drive-thru.', funds: 'This project is privately funded, on private land for private use.',
      workType: 'New Construction', status: 'Project Registered', squareFeet: 19269, startDate: '2027-02-08', endDate: '2028-06-08', value: 8_000_000,
    });
  });

  it('searches each county since the window start, pages, and fetches the detail page only for projects at or above the minimum', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) => {
      if (u.pathname === '/robots.txt') return { status: 404 };
      if (u.pathname.startsWith('/TABS/Search/Project/')) return detailPage;
      const county = u.searchParams.get('LocationCounty');
      const start = Number(u.searchParams.get('start'));
      if (county === '2057') return JSON.stringify({ recordsFiltered: 0, data: [] });
      return JSON.stringify({ recordsFiltered: 3, data: start === 0 ? [row(1, 8_000_000), row(2, 60_000)] : [row(3, null)] });
    }, calls);
    const r = await COLLECTORS.tabs!(TABS, ctx(transport, { knownIds: new Set() }));
    expect(r.failures).toEqual([]);
    expect(r.items.map((i) => i.id)).toEqual(['TABS202700001', 'TABS202700002', 'TABS202700003']);

    const search = calls.filter((c) => c.startsWith('/TABS/Search/SearchProjects')).map((c) => new URLSearchParams(c.split('?')[1]));
    expect(search.map((p) => [p.get('LocationCounty'), p.get('start')])).toEqual([['2220', '0'], ['2220', '2'], ['2057', '0']]);
    expect(search[0]!.get('RegistrationDateBegin')).toBe('12/09/2026');
    expect(search[0]!.get('DataVersionId')).toBe('900001');
    // the $60,000 project is below the minimum: no detail page; the one with no cost gets one
    expect(calls.filter((c) => c.startsWith('/TABS/Search/Project/'))).toEqual(['/TABS/Search/Project/TABS202700001', '/TABS/Search/Project/TABS202700003']);

    expect(r.items[0]).toMatchObject({
      title: 'Project 1', value: 8_000_000, date: '2026-12-21', permitType: 'TABS registration / New Construction', status: 'Project Registered',
      street: '3500 W VICKERY BLVD', city: 'Fort Worth', state: 'TX', zip: '76107', owner: 'TRINITY BANK N A', architect: 'MODUS Architecture',
      squareFeet: 19269, startDate: '2027-02-08', endDate: '2028-06-08', url: `${DETAIL}TABS202700001`, contact: '',
    });
    expect(r.items[0]!.description).toBe('Facility: Facility 1. County: Tarrant. Scope: New construction of a 19,269 SF, two-story bank headquarters & drive-thru. Funding: This project is privately funded, on private land for private use.');
    expect(r.items[0]!.tenant).toBeUndefined();
    expect(r.items[1]).toMatchObject({ value: 60_000, street: '', owner: '', state: 'TX' }); // the pre-filter drops it as below the minimum
  });

  it('does not fetch a stored project again, and does not return a project whose detail page failed (the next run tries again)', async () => {
    const calls: string[] = [];
    const transport = fakeTransport((u) => {
      if (u.pathname === '/robots.txt') return { status: 404 };
      if (u.pathname.endsWith('TABS202700002')) return { status: 500 };
      if (u.pathname.startsWith('/TABS/Search/Project/')) return detailPage;
      return JSON.stringify({ recordsFiltered: 2, data: u.searchParams.get('LocationCounty') === '2220' ? [row(1, 9_000_000), row(2, 9_000_000)] : [] });
    }, calls);
    const r = await COLLECTORS.tabs!(TABS, ctx(transport, { knownIds: new Set(['TABS202700001']) }));
    expect(r.items).toEqual([]);
    expect(r.failures).toEqual([expect.stringMatching(/^TABS202700002 detail page: /)]);
    expect(calls.some((c) => c.endsWith('TABS202700001'))).toBe(false);
  });

  it('a failed county search is a failure for that county; the others still run', async () => {
    const transport = fakeTransport((u) =>
      u.pathname === '/robots.txt' ? { status: 404 } : u.searchParams.get('LocationCounty') === '2220' ? { status: 403 } : u.pathname.startsWith('/TABS/Search/Project/') ? detailPage : JSON.stringify({ recordsFiltered: 1, data: [row(5, 3_000_000)] }),
    );
    const r = await COLLECTORS.tabs!(TABS, ctx(transport));
    expect(r.failures).toEqual([expect.stringMatching(/^Tarrant County search: .*403/)]);
    expect(r.items.map((i) => i.id)).toEqual(['TABS202700005']);
  });

  it('needs counties and a detail URL', async () => {
    await expect(COLLECTORS.tabs!(source({ name: 'bad_tabs', kind: 'tabs', url: SEARCH, config: {} }), ctx(fakeTransport(() => '{}')))).rejects.toThrow(/bad_tabs.*counties/);
  });
});
