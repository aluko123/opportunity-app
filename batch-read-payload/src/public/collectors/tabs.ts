// Texas TDLR TABS: accessibility registrations, required for Texas projects estimated at $50,000 or more (approved source list).
// The project search page is backed by a JSON endpoint (the official route, used here); each project also has a public detail
// page with the address, owner, design firm, scope, square footage and dates, read in code from its labelled fields.
//   1. search: registrations since the window start, one county at a time (config.counties), newest first, paged
//   2. detail page: for projects at or above config.detail_min_cost or with no cost (smaller ones are dropped by the pre-filter anyway)
//      and never again for a project stored by an earlier run
// Names and phone numbers of people on the page (filer, contacts, accessibility specialist) are not read.
import type { PublicSource } from '@opportunity-app/shared';
import { blankRecord, clean, configOf, isoDay, parseDay, parseValue, type CollectContext, type CollectResult, type Collector, type RawRecord } from '../records.js';

/** The site's own codes (TABS project search script). */
export const TABS_STATUS: Record<number, string> = {
  3001: 'Inspection Completed', 3002: 'Inspection Process', 3003: 'Inspection Scheduled', 3004: 'Preliminary Plan Review', 3005: 'Miscellaneous',
  3006: 'Preliminary Review Pending', 3007: 'Project Closed', 3008: 'Project Registered', 3009: 'Review Complete', 3010: 'Review Pending',
};
export const TABS_WORK: Record<number, string> = {
  9001: 'New Construction', 9002: 'Renovation/Alteration', 9003: 'Additions to Existing Building', 9004: 'Historic Preservation', 9005: 'Public Right of Way',
};

interface TabsRow {
  ProjectNumber: string;
  ProjectName?: string;
  ProjectStatus?: number;
  ProjectCreatedOn?: string;
  FacilityName?: string;
  TypeOfWork?: number;
  EstimatedCost?: number;
  EstimatedStartDate?: string;
  EstimatedEndDate?: string;
}

interface TabsSettings {
  counties: Record<string, number>;
  dataVersion: number;
  detailMinCost: number;
  detailUrl: string;
  pageSize: number;
}

export function tabsSettings(source: PublicSource): TabsSettings {
  const c = configOf(source);
  const counties = (c.counties ?? {}) as Record<string, number>;
  if (!source.url || !Object.keys(counties).length || typeof c.detail_url !== 'string') {
    throw new Error(`Source "${source.name}" (kind tabs) needs url, config.counties ({ name: TABS county id }) and config.detail_url`);
  }
  return {
    counties,
    dataVersion: Number(c.data_version ?? 900001),
    detailMinCost: Number(c.detail_min_cost ?? 0),
    detailUrl: c.detail_url.replace(/\/?$/, '/'),
    pageSize: Number(c.page_size ?? 500),
  };
}

const mdy = (d: Date) => { const s = isoDay(d); return `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}`; };
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Label -> value pairs of a TABS detail page ("Owner Name:" followed by its value), in page order. */
export function tabsDetailLines(html: string): string[] {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export interface TabsDetail {
  street: string;
  city: string;
  state: string;
  zip: string;
  county: string;
  owner: string;
  architect: string;
  tenant: string;
  scope: string;
  funds: string;
  workType: string;
  status: string;
  squareFeet: number | null;
  startDate: string | null;
  endDate: string | null;
  value: number | null;
}

export function parseTabsDetail(html: string): TabsDetail {
  const lines = tabsDetailLines(html);
  const after = (label: string, n = 1) => {
    const i = lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());
    const v = i >= 0 ? lines[i + n] ?? '' : '';
    return v.endsWith(':') || v === 'Not Assigned' ? '' : v;
  };
  // "Fort Worth, TX 76107"
  const place = /^(.*?),\s*([A-Za-z ]+?)\s+(\d{5})(?:-\d{4})?$/.exec(after('Location Address:', 2));
  const state = place ? (place[2]!.trim().length === 2 ? place[2]!.trim().toUpperCase() : place[2]!.trim().toUpperCase() === 'TEXAS' ? 'TX' : '') : '';
  return {
    street: after('Location Address:'),
    city: place ? place[1]!.trim() : '',
    state,
    zip: place ? place[3]! : '',
    county: after('Location County:'),
    owner: after('Owner Name:'),
    architect: after('Design Firm Name:'),
    tenant: after('Tenant Name:'),
    scope: after('Scope of Work:'),
    funds: after('Type of Funds:'),
    workType: after('Type of Work:'),
    status: after('Current Status:'),
    squareFeet: parseValue(after('Square Footage:').replace(/ft.*$/i, '')),
    startDate: parseDay(after('Start Date:'), '%m/%d/%Y'),
    endDate: parseDay(after('Completion Date:'), '%m/%d/%Y'),
    value: parseValue(after('Estimated Cost:')),
  };
}

function recordOf(row: TabsRow, county: string, s: TabsSettings): RawRecord {
  const it = blankRecord();
  it.id = row.ProjectNumber;
  it.title = clean(row.ProjectName) || clean(row.FacilityName);
  it.value = parseValue(row.EstimatedCost);
  it.date = parseDay(row.ProjectCreatedOn);
  it.permitType = ['TABS registration', TABS_WORK[row.TypeOfWork ?? 0]].filter(Boolean).join(' / ');
  it.status = TABS_STATUS[row.ProjectStatus ?? 0] ?? '';
  it.state = 'TX';
  it.description = [clean(row.FacilityName) && clean(row.FacilityName) !== it.title ? `Facility: ${clean(row.FacilityName)}.` : '', `County: ${county}.`].filter(Boolean).join(' ');
  it.url = `${s.detailUrl}${encodeURIComponent(row.ProjectNumber)}`;
  const start = parseDay(row.EstimatedStartDate);
  const end = parseDay(row.EstimatedEndDate);
  if (start) it.startDate = start;
  if (end) it.endDate = end;
  return it;
}

function addDetail(it: RawRecord, d: TabsDetail): void {
  Object.assign(it, { street: d.street, city: d.city, state: d.state || 'TX', zip: d.zip, owner: d.owner });
  if (d.value !== null) it.value = d.value;
  if (d.status) it.status = d.status;
  if (d.workType) it.permitType = `TABS registration / ${d.workType}`;
  if (d.architect) it.architect = d.architect;
  if (d.tenant) it.tenant = d.tenant;
  if (d.squareFeet !== null) it.squareFeet = d.squareFeet;
  if (d.startDate) it.startDate = d.startDate;
  if (d.endDate) it.endDate = d.endDate;
  it.description = [it.description, d.scope ? `Scope: ${d.scope}` : '', d.funds ? `Funding: ${d.funds}` : ''].filter(Boolean).join(' ').slice(0, 1000);
}

export const collectTabs: Collector = async (source: PublicSource, ctx: CollectContext): Promise<CollectResult> => {
  const s = tabsSettings(source);
  const items: RawRecord[] = [];
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const [county, id] of Object.entries(s.counties)) {
    const rows: TabsRow[] = [];
    try {
      for (let start = 0; ; start += s.pageSize) {
        const res = await ctx.fetcher.get(source.url!, {
          accept: 'application/json',
          params: {
            draw: 1, start, length: s.pageSize, 'order[0][column]': 3, 'order[0][dir]': 'desc',
            DataVersionId: s.dataVersion, RegistrationDateBegin: mdy(ctx.window.start), LocationCounty: id,
          },
        });
        const page = JSON.parse(res.body) as { recordsFiltered?: number; data?: TabsRow[] };
        if (!Array.isArray(page.data)) throw new Error('the search answer has no data list');
        rows.push(...page.data);
        if (page.data.length < s.pageSize || rows.length >= (page.recordsFiltered ?? 0)) break;
      }
    } catch (e) {
      failures.push(`${county} County search: ${errorText(e)}`);
      continue;
    }
    for (const row of rows) {
      if (!row.ProjectNumber || seen.has(row.ProjectNumber)) continue;
      seen.add(row.ProjectNumber);
      const it = recordOf(row, county, s);
      if (it.value === null || it.value >= s.detailMinCost) {
        // A project stored by an earlier run is not new: its page is not fetched again, and it is not returned again.
        if (ctx.knownIds.has(it.id)) continue;
        try {
          const page = await ctx.fetcher.get(it.url, { accept: 'text/html' });
          addDetail(it, parseTabsDetail(page.body));
        } catch (e) {
          // Not returned without its details: the next run tries the page again.
          failures.push(`${it.id} detail page: ${errorText(e)}`);
          continue;
        }
      }
      items.push(it);
    }
  }
  return { items, failures };
};
