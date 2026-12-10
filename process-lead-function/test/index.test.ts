import { LeadEntity, PayloadEntity, createDataSource, createLogger, type CcpiProject } from '@opportunity-app/shared';
import { describe, expect, it } from 'vitest';
import { mapLead, processLead } from '../src/index.js';

const log = createLogger('test', 'silent');

/** The example project from POST /ProjectLeads in project-intelligence-v2-api.yaml. */
const FULL: CcpiProject = {
  projectId: 7085426,
  ccpiProjectId: 333444,
  title: 'New Elementary School',
  projectValue: 25000000,
  projectStatus: 'Post-Bid',
  squareFootage: 7500,
  documentCount: 60,
  addendaCount: 2,
  projectUrl: 'https://app.constructconnect.com/project/333444/p?sourceType=3',
  projectUpdates: 'https://api.io.constructconnect.com/ccpi/v2/cj/projects/333444/updates',
  materialDemand: 'https://api.io.constructconnect.com/v2/materialDemand?crmProjectId=333444',
  ownership: 'Private',
  contractType: 'Pre-Qual/Invited GC',
  listDate: '2025-08-27T00:00:00Z',
  stage: 'Bidding',
  singleTradeClassification: 'General Building',
  details: [
    { Type: 'Scope', Details: 'New three-story elementary school with parking.' },
    { Type: 'Notes', Details: 'LEED Silver target.' },
  ],
  categories: [
    { Name: 'Educational', Rank: 1 },
    { Name: 'Site Work', Rank: 2 },
  ],
  leedCertificationIntent: 'Silver',
  documentAcqAvailabilityName: 'Available',
  documentAcqAvailabilityId: 2,
  csiCodes: '000000 Assemblies, 010000 Earthwork',
  commenceDate: '2025-09-01',
  completionDate: '2026-12-15',
  floorsAboveGround: 3,
  floorsBelowGround: 1,
  parkingSpaces: 120,
  units: 0,
  address: [{ AddressLine1: '10 Main St', City: 'Ledgewood', StateProvince: 'NJ', PostalCode: '07852' }],
  location: { latitude: 40.88382, longitude: -74.655214 },
};

/** A project with every nullable field null and every array empty. */
const SPARSE: CcpiProject = {
  projectId: null, ccpiProjectId: 1, title: null, projectValue: null, squareFootage: null, details: [], categories: [],
  address: [], location: { latitude: null, longitude: null }, listDate: null, commenceDate: null, completionDate: null,
};

describe('mapLead', () => {
  it('maps every column of the spec example', () => {
    const { lead, invalidFields } = mapLead(FULL, 42);
    expect(invalidFields).toEqual([]);
    expect(lead).toEqual({
      projectId: 7085426,
      ccpiProjectId: 333444,
      title: 'New Elementary School',
      projectValue: '25000000.00',
      projectStatus: 'Post-Bid',
      squareFootage: 7500,
      documentCount: 60,
      addendaCount: 2,
      projectUrl: FULL.projectUrl,
      materialDemand: FULL.materialDemand,
      projectUpdates: FULL.projectUpdates,
      ownership: 'Private',
      contractType: 'Pre-Qual/Invited GC',
      listDate: new Date('2025-08-27T00:00:00Z'),
      stage: 'Bidding',
      singleTradeClassification: 'General Building',
      details: FULL.details,
      categories: FULL.categories,
      leedCertificationIntent: 'Silver',
      documentAcqAvailabilityName: 'Available',
      documentAcqAvailabilityId: 2,
      csiCodes: '000000 Assemblies, 010000 Earthwork',
      commenceDate: '2025-09-01',
      completionDate: '2026-12-15',
      floorsAboveGround: 3,
      floorsBelowGround: 1,
      parkingSpaces: 120,
      units: 0,
      addressLine1: '10 Main St',
      city: 'Ledgewood',
      stateProvince: 'NJ',
      postalCode: '07852',
      latitude: 40.88382,
      longitude: -74.655214,
      status: 'New',
      ruleDecisionId: null,
      payloadId: 42,
      priority: null,
      projectDesc: null,
    });
  });

  it('rounds square footage and keeps two decimals of project value', () => {
    const { lead } = mapLead({ ...FULL, squareFootage: 7500.6, projectValue: 1234567.891 }, 1);
    expect(lead.squareFootage).toBe(7501);
    expect(lead.projectValue).toBe('1234567.89');
  });

  it('stores nulls for a sparse project and reports unconvertible fields', () => {
    const { lead, invalidFields } = mapLead(SPARSE, 1);
    expect(invalidFields).toEqual([]);
    expect(lead).toMatchObject({ projectId: null, projectValue: null, addressLine1: null, city: null, latitude: null, commenceDate: null, details: [] });
    const bad = mapLead({ ...FULL, listDate: 'not a date', squareFootage: 'big' }, 1);
    expect(bad.invalidFields).toEqual(['squareFootage', 'listDate']);
    expect(bad.lead.listDate).toBeNull();
  });

  it('throws when there is no ccpiProjectId', () => {
    expect(() => mapLead({ ...FULL, ccpiProjectId: null }, 1)).toThrow(/ccpiProjectId/);
  });
});

describe('processLead', () => {
  async function setup() {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
    const now = new Date();
    // lead.payload_id references payload.id
    await ds.getRepository(PayloadEntity).insert({
      id: 42, payload: { totalRowCount: 1, rowsReturned: 1, results: [] }, source: 'cc', status: 'Published',
      creationDate: now, lastUpdateDate: now, batchStartTime: now, batchEndTime: now,
    } as never);
    return { ds, leads: ds.getRepository(LeadEntity) };
  }

  it('creates a lead with status New', async () => {
    const { ds, leads } = await setup();
    const r = await processLead(ds, { payloadId: 42, project: FULL }, log);
    expect(r.outcome).toBe('created');
    const row = await leads.findOneByOrFail({ ccpiProjectId: 333444 });
    expect(row).toMatchObject({ status: 'New', payloadId: 42, city: 'Ledgewood' });
    expect(row.details).toEqual(FULL.details);
    expect(row.creationDate).toBeInstanceOf(Date);
    // Check date and numeric columns with SQL: pg-mem hands them back differently from real PostgreSQL
    // (date as UTC midnight, which TypeORM then shifts to the local day; numeric as a JS number).
    const [raw] = (await ds.query(`SELECT commence_date, project_value FROM lead`)) as { commence_date: Date | string; project_value: unknown }[];
    const commence = raw!.commence_date instanceof Date ? raw!.commence_date.toISOString() : raw!.commence_date;
    expect(commence.slice(0, 10)).toBe('2025-09-01');
    expect(Number(raw!.project_value)).toBe(25000000);
  });

  it('treats a duplicate ccpi_project_id as success', async () => {
    const { ds, leads } = await setup();
    await processLead(ds, { payloadId: 42, project: FULL }, log);
    expect(await processLead(ds, { payloadId: 42, project: FULL }, log)).toEqual({ outcome: 'exists' });
    expect(await leads.count()).toBe(1);
  });

  it('throws other errors so the queue retries (unknown payload_id breaks the foreign key)', async () => {
    const { ds } = await setup();
    await expect(processLead(ds, { payloadId: 999, project: FULL }, log)).rejects.toThrow();
  });
});
