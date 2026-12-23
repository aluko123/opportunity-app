import { describe, expect, it } from 'vitest';
import {
  LeadEntity,
  PublicSourceEntity,
  PublicSourceTypeEntity,
  TerritoryStateEntity,
  createDataSource,
  createLogger,
  leadKey,
  leadKeyOfProject,
  territoryCovers,
  type Lead,
} from '../src/index.js';

const log = createLogger('test', 'silent');

describe('lead identity', () => {
  it('reproduces the prototype lead_id of the Nashville worked example', () => {
    const key = leadKey({
      street: '150 CRESTLINE XING',
      city: 'NASHVILLE',
      state: 'TN',
      title:
        'new construction for building 7. ONE-STORY 181,331 SF INDUSTRIAL BUILDING. INCLUDING THE TENANT BUILD TO SUIT ACROSS ENTIRE BUILDING. MAIN OFFICE: 6875 SF, REMOTE OFFICE AT DOCK: 1,025 SF. REMAINDER IS TRI-TEMP STORAGE WAREHOUSE.  IR, OV-FLD. USE AND OCCUPANCY TO BE ESTABLISHED UNDER THIS PERMIT. POC: Gertrude Pieri 615.716.8111 Ext 102. MIP Third Party Review Third Party Review by Carlos Fransen, license #1475282996.',
    });
    expect(key?.publicLeadId).toBe('767a8f0b8c865f96');
    expect(key?.dedupeKey.startsWith('150 CRESTLINE XING|NASHVILLE|TN##new construction building 7 one story')).toBe(true);
  });

  it('standardizes the address and ignores units, punctuation, case and filler words', () => {
    const a = leadKey({ street: '1902 N. Carroll Avenue, Suite 4', city: 'Dallas', state: 'tx', title: 'The Proposed Warehouse Development' });
    const b = leadKey({ street: '1902 n carroll ave', city: 'DALLAS', state: 'TX', title: 'warehouse' });
    expect(a).toEqual(b);
    expect(a?.dedupeKey).toBe('1902 N CARROLL AVE|DALLAS|TX##warehouse');
  });

  it('needs a title; without a street the key is the title alone (news items and filings)', () => {
    expect(leadKey({ street: '1 Main St', city: 'Dallas', state: 'TX', title: 'the project' })).toBeNull();
    expect(leadKey({ street: '1 Main St', city: 'Dallas', state: 'TX', title: '' })).toBeNull();
    expect(leadKey({ street: '', city: 'Dallas', state: 'TX', title: 'Acme Plant Expansion' })?.dedupeKey).toBe('##acme plant expansion');
  });

  it('uses the dedupeKey a public project carries, otherwise its own address and title', () => {
    const own = leadKeyOfProject({ title: 'Warehouse', address: [{ AddressLine1: '1 Main St', City: 'Dallas', StateProvince: 'TX' }] });
    expect(own?.dedupeKey).toBe('1 MAIN ST|DALLAS|TX##warehouse');
    const carried = leadKeyOfProject({ title: 'Anything Claude wrote', dedupeKey: 'KEY##x', address: [] });
    expect(carried).toEqual({ dedupeKey: 'KEY##x', publicLeadId: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(leadKeyOfProject({ title: 'No address' })?.dedupeKey).toBe('##no address');
    expect(leadKeyOfProject({ address: [] })).toBeNull();
  });
});

describe('territoryCovers', () => {
  it('cc,public covers both sources; a single value covers only itself', () => {
    expect(territoryCovers('cc,public', 'cc')).toBe(true);
    expect(territoryCovers('cc,public', 'public')).toBe(true);
    expect(territoryCovers('cc', 'public')).toBe(false);
    expect(territoryCovers('public', 'cc')).toBe(false);
  });
});

describe('schema in the in-memory database', () => {
  const now = new Date();
  const base = { status: 'Stop', creationDate: now, lastUpdateDate: now } as const;

  it('loads the territory, the source types by state and the public sources', async () => {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
    const states = await ds.getRepository(TerritoryStateEntity).find({ where: { enabled: true } });
    expect(states.map((s) => `${s.stateCode.trim()}:${s.source}`).sort()).toEqual(['AR:cc,public', 'MO:cc,public', 'TN:cc,public', 'TX:public']);
    const types = await ds.getRepository(PublicSourceTypeEntity).find();
    expect(types.length).toBe(25);
    expect(new Set(types.map((t) => t.stateCode.trim()))).toEqual(new Set(['MO', 'AR', 'TN', 'TX', 'US']));
    const sources = await ds.getRepository(PublicSourceEntity).find();
    expect(sources).toHaveLength(15);
    expect(sources.filter((s) => s.enabled).map((s) => s.name).sort()).toEqual([
      'fort_worth_development_permits', 'kansas_city_permits', 'missouri_ded_press_room',
      'nashville_building_permit_applications', 'nashville_building_permits_issued', 'prnewswire_real_estate_rss',
      'sec_edgar_retail_reits', 'texas_governor_news_page', 'texas_tdlr_tabs', 'xna_procurements',
    ]);
    expect(sources.filter((s) => s.kind === 'legistar').every((s) => !s.enabled && /403/.test(s.disabledReason ?? ''))).toBe(true);
    expect((sources.find((s) => s.name === 'dallas_building_permits')!.config as { fields: { id: string } }).fields.id).toBe('permit_number');
  });

  it('allows leads without a ccpi_project_id and enforces the identity rules', async () => {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
    const leads = ds.getRepository(LeadEntity);
    const insert = (row: Partial<Lead>) => leads.insert({ ...base, ...row } as never);
    await insert({ id: 1, source: 'public', ccpiProjectId: null, dedupeKey: 'A##a', publicLeadId: '0000000000000001' });
    await insert({ id: 2, source: 'public', ccpiProjectId: null, dedupeKey: 'B##b', publicLeadId: '0000000000000002' }); // several NULL ccpi ids
    await insert({ id: 3, source: 'cc', ccpiProjectId: 333444 }); // a cc lead needs no dedupe key
    await insert({ id: 4, source: 'cc', ccpiProjectId: 333445, dedupeKey: null });
    await expect(insert({ id: 5, source: 'public', ccpiProjectId: null, dedupeKey: 'A##a', publicLeadId: '0000000000000009' })).rejects.toThrow(); // dedupe_key unique
    await expect(insert({ id: 6, source: 'cc', ccpiProjectId: 333444 })).rejects.toThrow(); // ccpi_project_id unique
    await expect(insert({ id: 7, source: 'cc', ccpiProjectId: null })).rejects.toThrow(); // cc needs a ccpi_project_id
    await expect(insert({ id: 8, source: 'public', ccpiProjectId: null, dedupeKey: null, publicLeadId: null })).rejects.toThrow(); // public needs a key
    await insert({ id: 9, source: 'cc', ccpiProjectId: 333446, status: 'Won' as never }); // new statuses
    await expect(insert({ id: 10, source: 'cc', ccpiProjectId: 333447, status: 'Bogus' as never })).rejects.toThrow();
  });
});
