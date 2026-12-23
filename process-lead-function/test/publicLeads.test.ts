import {
  LeadEntity,
  LeadFieldChangeEntity,
  PayloadEntity,
  RuleEvaluationEntity,
  createDataSource,
  createLogger,
  leadKey,
  type CcpiProject,
  type LeadMessage,
  type PublicSourceMeta,
} from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { describe, expect, it } from 'vitest';
import { processLead } from '../src/index.js';

const log = createLogger('test', 'silent');
const SOURCE: Record<'record' | 'news', PublicSourceMeta> = {
  record: { id: 1, name: 'nashville_building_permits_issued', kind: 'arcgis', stateCode: 'TN', quality: 'record' },
  news: { id: 2, name: 'missouri_ded_press_room', kind: 'page_check', stateCode: 'MO', quality: 'news' },
};

const ADDRESS = [{ AddressLine1: '150 Crestline Xing', City: 'Nashville', StateProvince: 'TN', PostalCode: '37209' }];
const KEY = leadKey({ street: '150 Crestline Xing', city: 'Nashville', state: 'TN', title: 'New warehouse' })!;

/** A project as Claude returns it for a permit: no ConstructConnect id, the key worked out from the raw record. */
const publicProject = (extra: Partial<CcpiProject> = {}): CcpiProject => ({
  ccpiProjectId: null,
  title: 'New warehouse',
  dedupeKey: KEY.dedupeKey,
  projectValue: 24_000_000,
  projectStatus: 'Under Construction',
  ownership: 'Private',
  contractType: 'None Specified',
  listDate: '2026-12-16',
  documentCount: 0,
  addendaCount: 0,
  categories: [{ Name: 'Warehouse', Rank: 1 }],
  details: [{ Type: 'Scope', Details: 'One-story warehouse.' }],
  address: ADDRESS,
  location: { latitude: 36.188, longitude: -86.874 },
  ...extra,
});
/** The same building as ConstructConnect knows it: the same address and title, plus its own id and fields. */
const ccProject = (extra: Partial<CcpiProject> = {}): CcpiProject => ({
  ccpiProjectId: 333_444,
  projectId: 7_085_426,
  title: 'New warehouse',
  projectValue: 25_000_000,
  projectStatus: 'Post-Bid',
  stage: 'Bidding',
  documentCount: 60,
  projectUrl: 'https://app.constructconnect.com/project/333444/p',
  ownership: 'Private',
  contractType: 'Open GC Bidding',
  categories: [{ Name: 'Warehouse', Rank: 1 }],
  address: ADDRESS,
  location: { latitude: 36.188, longitude: -86.874 },
  ...extra,
});

async function setup() {
  const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
  const now = new Date();
  const payload = (id: number, source: 'cc' | 'public') =>
    ds.getRepository(PayloadEntity).insert({
      id, payload: { totalRowCount: 0, rowsReturned: 0, results: [] }, source, status: 'Published',
      creationDate: now, lastUpdateDate: now, batchStartTime: now, batchEndTime: now,
    } as never);
  await payload(1, 'cc');
  await payload(2, 'public');
  await payload(3, 'public');
  return { ds, leads: ds.getRepository(LeadEntity), changes: ds.getRepository(LeadFieldChangeEntity), evaluations: ds.getRepository(RuleEvaluationEntity) };
}
const toPublic = (ds: DataSource, project: CcpiProject, quality: 'record' | 'news' = 'record', payloadId = 2) =>
  processLead(ds, { payloadId, project, publicSource: SOURCE[quality] } satisfies LeadMessage, log);
const toCc = (ds: DataSource, project: CcpiProject) => processLead(ds, { payloadId: 1, project } satisfies LeadMessage, log);

describe('a public project creates a lead of its own', () => {
  it('is identified by the address and title key, with no ccpi_project_id, and audited as public', async () => {
    const { ds, leads, evaluations } = await setup();
    const r = await toPublic(ds, publicProject());
    expect(r.outcome).toBe('created');
    const lead = await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey });
    expect(lead).toMatchObject({ source: 'public', ccpiProjectId: null, publicLeadId: KEY.publicLeadId, title: 'New warehouse', city: 'Nashville' });
    expect(lead.fieldSources!.title).toMatchObject({ source: 'public', rank: 3, publicSource: 'nashville_building_permits_issued' });
    expect(lead.fieldSources!.documentCount).toBeUndefined(); // a public source never provides ConstructConnect's own fields
    const ev = await evaluations.findOneByOrFail({ leadId: lead.id });
    expect(ev).toMatchObject({ source: 'public', ccpiProjectId: null, trigger: 'new', evaluationStatus: 'completed' });
    expect(lead.ruleDecisionId).toBe(ev.id);
  });

  it('without coordinates, the city centre from the message gives the distance and the nearest office', async () => {
    const { ds, leads, evaluations } = await setup();
    const cityCentre = { city: 'Kansas City', state: 'MO', latitude: 39.1251553, longitude: -94.5503133 };
    await processLead(ds, { payloadId: 2, project: publicProject({ location: null }), publicSource: SOURCE.record, cityCentre } satisfies LeadMessage, log);
    const lead = await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey });
    const ev = await evaluations.findOneByOrFail({ leadId: lead.id });
    expect(ev.lookupValues).toMatchObject({ nearest_office: { office: 'Kansas City, MO', from: 'city centre (Kansas City, MO)' } });
    expect(lead.nearestOffice).toBe('Kansas City, MO');
  });

  it('is judged as a public item: a state enabled only for ConstructConnect would exclude it', async () => {
    const { ds, leads } = await setup();
    await ds.query(`UPDATE territory_state SET source = 'cc' WHERE state_code = 'TN'`);
    await toPublic(ds, publicProject());
    expect((await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey })).status).toBe('Stop');
    const ev = await ds.getRepository(RuleEvaluationEntity).findOneByOrFail({ source: 'public' });
    expect(ev.reason).toBe('Outside territory');
  });

  it('the same public project again is unchanged: one lead, one evaluation', async () => {
    const { ds, leads, evaluations } = await setup();
    await toPublic(ds, publicProject());
    expect((await toPublic(ds, publicProject(), 'record', 3)).outcome).toBe('unchanged');
    expect(await leads.count()).toBe(1);
    expect(await evaluations.count()).toBe(1);
  });

  it('throws for a public project that cannot be identified (the queue retries, then dead-letters)', async () => {
    const { ds } = await setup();
    await expect(toPublic(ds, { ccpiProjectId: null, title: null, address: [] })).rejects.toThrow(/no title/);
  });

  it('two messages for the same new public lead at once end with one lead', async () => {
    const { ds, leads } = await setup();
    const results = await Promise.all([toPublic(ds, publicProject()), toPublic(ds, publicProject(), 'record', 3)]);
    expect(await leads.count()).toBe(1);
    expect(results.map((r) => r.outcome).sort()).toEqual(['created', 'unchanged']);
  });
});

describe('merging a public update into a public lead (rank)', () => {
  it('a higher or equal rank writes the value, records the old and new value and runs the rules again', async () => {
    const { ds, leads, changes, evaluations } = await setup();
    await toPublic(ds, publicProject(), 'news');
    const r = await toPublic(ds, publicProject({ projectValue: 30_000_000 }), 'record', 3);
    expect(r).toMatchObject({ outcome: 'updated', changed: ['projectValue'], takeover: false });
    const lead = await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey });
    expect(Number(lead.projectValue)).toBe(30_000_000);
    expect(lead.fieldSources!.projectValue).toMatchObject({ rank: 3, publicSource: 'nashville_building_permits_issued' });
    expect(lead.fieldSources!.title).toMatchObject({ rank: 2 }); // untouched fields keep their provenance
    expect(lead.payloadId).toBe(3);
    const [c] = await changes.find();
    expect(c).toMatchObject({ field: 'projectValue', kind: 'write', source: 'public', publicSource: 'nashville_building_permits_issued', payloadId: 3, leadId: lead.id });
    expect(Number(c!.oldValue)).toBe(24_000_000);
    expect(Number(c!.newValue)).toBe(30_000_000);
    expect((await evaluations.find({ order: { evaluatedAt: 'ASC' } })).map((e) => e.trigger)).toEqual(['new', 'recheck']);
    expect(lead.ruleDecisionId).toBe((r as { evaluationId: number }).evaluationId);
  });

  it('a lower rank keeps the stored value and saves the incoming one as an alternate', async () => {
    const { ds, leads, changes, evaluations } = await setup();
    await toPublic(ds, publicProject(), 'record');
    const r = await toPublic(ds, publicProject({ projectValue: 5_000_000 }), 'news', 3);
    expect(r).toMatchObject({ outcome: 'unchanged', alternates: 1 });
    expect(Number((await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey })).projectValue)).toBe(24_000_000);
    expect(await changes.find()).toMatchObject([{ field: 'projectValue', kind: 'alternate' }]);
    expect(await evaluations.count()).toBe(1);
  });

  it('never erases a stored value with a blank one, and fills a blank one', async () => {
    const { ds, leads } = await setup();
    await toPublic(ds, publicProject({ ownership: null }), 'news');
    await toPublic(ds, publicProject({ projectValue: null, ownership: 'Public - City' }), 'news', 3);
    const lead = await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey });
    expect(Number(lead.projectValue)).toBe(24_000_000); // blank incoming skipped
    expect(lead.ownership).toBe('Public - City'); // blank stored filled
  });
});

describe('ConstructConnect wins', () => {
  it('a public value never overwrites a ConstructConnect value: it is kept as a conflict, and a blank is filled', async () => {
    const { ds, leads, changes } = await setup();
    await toCc(ds, ccProject({ ownership: null }));
    const r = await toPublic(ds, publicProject({ projectValue: 1_000_000, ownership: 'Public - City' }));
    expect(r.outcome).toBe('updated'); // ownership was blank
    const lead = await leads.findOneByOrFail({ ccpiProjectId: 333_444 });
    expect(Number(lead.projectValue)).toBe(25_000_000); // CC value kept
    expect(lead.ownership).toBe('Public - City'); // gap filled by the public source
    expect(lead.source).toBe('cc');
    const kinds = Object.fromEntries((await changes.find()).map((c) => [c.field, c.kind]));
    expect(kinds).toMatchObject({ ownership: 'write', projectValue: 'conflict', contractType: 'conflict', projectStatus: 'conflict' });
    const value = (await changes.find()).find((c) => c.field === 'projectValue')!;
    expect(Number(value.oldValue)).toBe(25_000_000);
    expect(Number(value.newValue)).toBe(1_000_000);
    expect(lead.contractType).toBe('Open GC Bidding'); // every disagreeing field kept the ConstructConnect value
  });

  it('when ConstructConnect later has a public lead, it takes it over: ccpi_project_id is set, its values win, public-only values stay', async () => {
    const { ds, leads, changes, evaluations } = await setup();
    await toPublic(ds, publicProject({ details: [{ Type: 'Scope', Details: 'One-story warehouse.' }] }));
    const publicLead = await leads.findOneByOrFail({ dedupeKey: KEY.dedupeKey });
    const r = await toCc(ds, ccProject({ details: null, location: null }));
    expect(r).toMatchObject({ outcome: 'updated', takeover: true, leadId: publicLead.id });
    expect(await leads.count()).toBe(1);
    const lead = await leads.findOneByOrFail({ id: publicLead.id });
    expect(lead).toMatchObject({ source: 'cc', ccpiProjectId: 333_444, publicLeadId: KEY.publicLeadId, dedupeKey: KEY.dedupeKey, projectUrl: 'https://app.constructconnect.com/project/333444/p' });
    expect(Number(lead.projectValue)).toBe(25_000_000); // ConstructConnect value wins
    expect(lead.contractType).toBe('Open GC Bidding');
    expect(lead.details).toEqual([{ Type: 'Scope', Details: 'One-story warehouse.' }]); // blank from ConstructConnect: public value stays
    expect(lead.latitude).toBeCloseTo(36.188);
    expect(lead.fieldSources!.projectValue).toMatchObject({ source: 'cc', rank: 4 });
    expect(lead.fieldSources!.details).toMatchObject({ source: 'public' });
    const value = (await changes.find()).find((c) => c.field === 'projectValue')!;
    expect(value).toMatchObject({ kind: 'write', source: 'cc', publicSource: null });
    expect(Number(value.oldValue)).toBe(24_000_000);
    const ev = await evaluations.findOneByOrFail({ id: lead.ruleDecisionId! });
    expect(ev).toMatchObject({ trigger: 'recheck', source: 'cc', ccpiProjectId: 333_444 });
  });

  it('after the takeover a later ConstructConnect payload finds the lead by ccpi_project_id', async () => {
    const { ds, leads } = await setup();
    await toPublic(ds, publicProject());
    await toCc(ds, ccProject());
    const r = await toCc(ds, ccProject({ title: 'A different title now', projectValue: 26_000_000 }));
    expect(r).toMatchObject({ outcome: 'updated', takeover: false });
    expect(await leads.count()).toBe(1);
    expect((await leads.findOneByOrFail({ ccpiProjectId: 333_444 })).title).toBe('A different title now');
  });

  it('a ConstructConnect project changing its value runs the rules again and updates the status', async () => {
    const { ds, leads, evaluations } = await setup();
    await toCc(ds, ccProject());
    const r = await toCc(ds, ccProject({ projectValue: 1_500_000 }));
    expect(r).toMatchObject({ outcome: 'updated', status: 'Stop', decision: { ruleName: 'f3_below_min_construction_value' } });
    const lead = await leads.findOneByOrFail({ ccpiProjectId: 333_444 });
    expect(lead.status).toBe('Stop');
    expect((await evaluations.find()).map((e) => e.trigger).sort()).toEqual(['new', 'recheck']);
  });

  it('a second ConstructConnect lead with the same address and title is its own lead (the key stays with the first)', async () => {
    const { ds, leads } = await setup();
    await toCc(ds, ccProject());
    await toCc(ds, ccProject({ ccpiProjectId: 333_555, projectId: 1 }));
    const all = await leads.find({ order: { ccpiProjectId: 'ASC' } });
    expect(all.map((l) => [l.ccpiProjectId, l.dedupeKey !== null])).toEqual([[333_444, true], [333_555, false]]);
  });
});

describe('leads in a final status are never updated', () => {
  it.each(['Converted', 'Won', 'Lost', 'Rejected', 'Ignored'])('%s', async (status) => {
    const { ds, leads, changes, evaluations } = await setup();
    await toCc(ds, ccProject());
    await leads.update({ ccpiProjectId: 333_444 }, { status: status as never });
    const r = await toCc(ds, ccProject({ projectValue: 99_000_000, title: 'Changed' }));
    expect(r).toMatchObject({ outcome: 'skipped', reason: 'final_status', status });
    const lead = await leads.findOneByOrFail({ ccpiProjectId: 333_444 });
    expect(lead.status).toBe(status);
    expect(Number(lead.projectValue)).toBe(25_000_000);
    expect(await changes.count()).toBe(0);
    expect(await evaluations.count()).toBe(1);
  });

  it('also holds for a public update', async () => {
    const { ds, leads } = await setup();
    await toPublic(ds, publicProject());
    await leads.update({ dedupeKey: KEY.dedupeKey }, { status: 'Rejected' as never });
    expect((await toPublic(ds, publicProject({ projectValue: 1 }), 'record', 3)).outcome).toBe('skipped');
  });
});
