import {
  LeadEntity,
  PayloadEntity,
  RuleEvaluationDetailEntity,
  RuleEvaluationEntity,
  ScoringRuleEntity,
  createDataSource,
  createLogger,
  projectHash,
  type CcpiProject,
} from '@opportunity-app/shared';
import { describe, expect, it } from 'vitest';
import { leadStatusFor, mapLead, processLead } from '../src/index.js';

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

  it('maps a project without a ccpiProjectId (public source) to a null id', () => {
    expect(mapLead({ ...FULL, ccpiProjectId: null }, 1).lead.ccpiProjectId).toBeNull();
  });
});

describe('leadStatusFor', () => {
  it.each([
    ['exclude', 'stop', 'Stop'],
    ['keep', 'stop', 'Stop'],
    ['keep', 'early_stage', 'Early'],
    ['keep', 'research', 'Research'],
    ['keep', 'push', 'Send'],
  ] as const)('%s / %s -> %s', (action, outcome, status) => {
    expect(leadStatusFor({ action, outcome })).toBe(status);
  });
});

describe('processLead', () => {
  async function setup() {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
    const now = new Date();
    // lead.payload_id and rule_evaluation.payload_id reference payload.id
    await ds.getRepository(PayloadEntity).insert({
      id: 42, payload: { totalRowCount: 1, rowsReturned: 1, results: [] }, source: 'cc', status: 'Published',
      creationDate: now, lastUpdateDate: now, batchStartTime: now, batchEndTime: now,
    } as never);
    return {
      ds,
      leads: ds.getRepository(LeadEntity),
      evaluations: ds.getRepository(RuleEvaluationEntity),
      details: ds.getRepository(RuleEvaluationDetailEntity),
    };
  }
  /** FULL moved to Missouri, with facts that make it qualify (Tier 1 retail near an office, active client). */
  const QUALIFIED: CcpiProject = { ...FULL, address: [{ AddressLine1: '1 Main St', City: 'Kansas City', StateProvince: 'MO', PostalCode: '64105' }], stage: 'Design', contractType: 'Negotiated GC/CM' };
  const qualifiedFacts = () => ({ market_sub_sectors: ['Strip Center & Malls'], market_sectors: ['Retail'], project_tier: 1, distance_miles: 5, client_relationship: 'active' });

  it('stores an excluded project as a lead with status Stop, with its evaluation and rule rows', async () => {
    const { ds, leads, evaluations, details } = await setup();
    const r = await processLead(ds, { payloadId: 42, project: FULL, transmissionId: 'tx-1' }, log); // FULL is in NJ: not an enabled state
    expect(r).toMatchObject({ outcome: 'created', status: 'Stop', decision: { ruleName: 'f3_state_not_enabled', action: 'exclude', outcome: 'stop' } });
    const row = await leads.findOneByOrFail({ ccpiProjectId: 333444 });
    expect(row).toMatchObject({ status: 'Stop', payloadId: 42, city: 'Ledgewood' });
    expect(row.details).toEqual(FULL.details);
    const ev = await evaluations.findOneByOrFail({ leadId: row.id });
    expect(row.ruleDecisionId).toBe(ev.id);
    expect(ev).toMatchObject({
      payloadId: 42, ccpiProjectId: 333444, source: 'cc', transmissionId: 'tx-1', trigger: 'new', evaluationStatus: 'completed',
      action: 'exclude', outcome: 'stop', reason: 'Outside territory', engineVersion: '0.1.0',
    });
    expect(ev.derivedValues).toMatchObject({ state_code: 'NJ' });
    expect(ev.settingsUsed!.min_lead_score).toEqual({ version: 1, value: 75 });
    const rows = await details.find({ where: { evaluationId: ev.id } });
    expect(rows.filter((d) => d.ruleKind === 'calculated_field')).toHaveLength(33);
    expect(rows.filter((d) => d.ruleKind === 'scoring_rule')).toHaveLength(43);
    expect(rows.filter((d) => d.ruleKind === 'qualification_rule').map((d) => [d.ruleName, d.matched])).toEqual([['f3_state_not_enabled', true]]);
    const decisive = rows.find((d) => d.ruleName === 'f3_state_not_enabled')!;
    expect(decisive.qualificationRuleId).toBe(ev.decisionRuleId);
    expect(decisive.inputs).toEqual({ 'derived.state_code': 'NJ', 'ref.enabled_states': ['MO', 'AR', 'TN'] });
  });

  it('stores a qualified project with status Send', async () => {
    const { ds, leads, evaluations } = await setup();
    const r = await processLead(ds, { payloadId: 42, project: QUALIFIED }, log, { facts: qualifiedFacts });
    expect(r).toMatchObject({ outcome: 'created', status: 'Send', decision: { ruleName: 'p1_push' } });
    const ev = await evaluations.findOneByOrFail({ ccpiProjectId: 333444 });
    expect(ev).toMatchObject({ outcome: 'push', leadScore: 100 });
    expect((await leads.findOneByOrFail({ ccpiProjectId: 333444 })).status).toBe('Send');
  });

  it('stores a promising but unproven project with status Research', async () => {
    const { ds } = await setup();
    const facts = () => ({ ...qualifiedFacts(), independent_sources_agreeing: 0, conflict_level: 'major' });
    expect(await processLead(ds, { payloadId: 42, project: QUALIFIED }, log, { facts })).toMatchObject({ status: 'Research' });
  });

  it('keeps the mapped lead columns (dates and numbers checked with SQL)', async () => {
    const { ds } = await setup();
    await processLead(ds, { payloadId: 42, project: FULL }, log);
    // pg-mem hands date and numeric columns back differently from real PostgreSQL
    // (date as UTC midnight, which TypeORM then shifts to the local day; numeric as a JS number).
    const [raw] = (await ds.query(`SELECT commence_date, project_value FROM lead`)) as { commence_date: Date | string; project_value: unknown }[];
    const commence = raw!.commence_date instanceof Date ? raw!.commence_date.toISOString() : raw!.commence_date;
    expect(commence.slice(0, 10)).toBe('2025-09-01');
    expect(Number(raw!.project_value)).toBe(25000000);
  });

  it('treats the same project again as unchanged: no second lead and no second evaluation', async () => {
    const { ds, leads, evaluations } = await setup();
    const first = await processLead(ds, { payloadId: 42, project: FULL }, log);
    expect(await processLead(ds, { payloadId: 42, project: FULL }, log)).toEqual({ outcome: 'unchanged', leadId: (first as { leadId: number }).leadId, alternates: 0 });
    expect(await leads.count()).toBe(1);
    expect(await evaluations.count()).toBe(1);
  });

  it('stores the project hash on create and skips re-evaluation when it is unchanged', async () => {
    const { ds, leads, evaluations } = await setup();
    await processLead(ds, { payloadId: 42, project: FULL }, log);
    const [row] = await leads.find();
    expect(row!.sourceHashes).toEqual({ cc: projectHash(FULL) });
    await processLead(ds, { payloadId: 42, project: FULL }, log);
    expect(await evaluations.count()).toBe(1);
  });
  it('stores the new hash when only an unstored part of the project changed, with no new evaluation', async () => {
    const { ds, leads, evaluations } = await setup();
    await processLead(ds, { payloadId: 42, project: FULL }, log);
    const changed = { ...FULL, someUnmappedField: 'x' } as CcpiProject;
    const r = await processLead(ds, { payloadId: 42, project: changed }, log);
    expect(r.outcome).toBe('unchanged');
    const [row] = await leads.find();
    expect(row!.sourceHashes).toEqual({ cc: projectHash(changed) });
    expect(await evaluations.count()).toBe(1);
  });
  it('throws when a rule fails, before writing anything (the queue retries, then dead-letters)', async () => {
    const { ds, leads, evaluations } = await setup();
    await ds.getRepository(ScoringRuleEntity).update({ name: 's2_size_unknown' }, { criteria: 'project.title|noSuchTransform' });
    await expect(processLead(ds, { payloadId: 42, project: FULL }, log)).rejects.toThrow(/s2_size_unknown/);
    expect(await leads.count()).toBe(0);
    expect(await evaluations.count()).toBe(0);
  });

  it('throws when the payload does not exist', async () => {
    const { ds } = await setup();
    await expect(processLead(ds, { payloadId: 999, project: FULL }, log)).rejects.toThrow(/Payload 999 not found/);
  });
});
