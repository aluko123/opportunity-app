import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FakeLlmClient, fakeProjectFor } from '../src/llm/fake.js';
import { TokenBudget, TokenBudgetExceeded, mapRecords, normalizeProject, systemPrompt, type Example, type MapperContext } from '../src/public/mapper.js';
import { blankRecord, type RawRecord } from '../src/public/records.js';
import { buildOutputSchema } from '../src/public/schema.js';
import { loadSkill } from '../src/public/skill.js';
import { noopTracer } from '../src/public/tracer.js';
import { log, source } from './helpers/transport.js';

/** The Notes text of a mapped project (details is typed loosely by the generated schema). */
const notesOf = (p: object) => (((p as { details?: unknown }).details ?? []) as { Type?: string; Details?: string }[]).find((d) => d.Type === 'Notes')?.Details;

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const yaml = readFileSync(root('config/project-intelligence-v2-api.yaml'), 'utf8');
const schema = buildOutputSchema(yaml);
const example = JSON.parse(readFileSync(root('config/examples/nashville_permit_issued.json'), 'utf8')) as Example;
const src = source({ name: 'nashville_building_permits_issued', kind: 'arcgis', stateCode: 'TN', config: {} });

const record = (n: number, extra: Partial<RawRecord> = {}): RawRecord => ({
  ...blankRecord(), id: `P${n}`, title: `New warehouse ${n}`, street: `${n} MAIN ST`, city: 'NASHVILLE', state: 'TN', zip: '37209',
  value: 5_000_000 + n, permitType: 'Building Commercial - New / Warehouse', date: '2026-12-16', url: `https://data.example.org/p/${n}`, ...extra,
});

async function ctx(llm: FakeLlmClient, extra: Partial<MapperContext> = {}): Promise<MapperContext> {
  return { llm, schema, skill: await loadSkill(root('skills/public-source-leads/SKILL.md')), examples: [example], models: { default: 'small-model', escalate: 'large-model' }, maxOutputTokens: 4000, batchSize: 3, tracer: noopTracer, log, ...extra };
}

describe('output schema (generated from the API definition)', () => {
  it('accepts the worked example', () => {
    expect(schema.validate(example.output)).toEqual({ ok: true, errors: [] });
  });

  it('takes ownership and contractType values from the API filters', () => {
    expect(schema.ownership).toContain('Public - Federal');
    expect(schema.contractType).toContain('None Specified');
    expect(schema.validate({ ...example.output, ownership: 'Government' }).errors.join()).toMatch(/ownership/);
    expect(schema.validate({ ...example.output, contractType: 'Whatever' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, ownership: null, contractType: null }).ok).toBe(true);
  });

  it('checks types, the date format and the address shape', () => {
    expect(schema.validate({ ...example.output, projectValue: 'a lot' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, listDate: '12/16/2026' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, listDate: '2026-12-16T00:00:00Z' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, documentCount: 1.5 }).ok).toBe(false);
    expect(schema.validate({ ...example.output, address: 'not a list' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, projectUrl: 'not a url' }).ok).toBe(false);
    expect(schema.validate({ ...example.output, commenceDate: '2026-13-45' }).ok).toBe(false);
  });

  it('describes the fields for the prompt', () => {
    expect(schema.fieldGuide).toContain('- projectValue (number, null if not stated): Estimated project value.');
    expect(schema.fieldGuide).toContain('- address (array of ProjectAddress)');
  });
});

describe('skill file', () => {
  it('sends the sections for the source kind and state, never the banner, and hashes the content', async () => {
    const skill = await loadSkill(root('skills/public-source-leads/SKILL.md'));
    const arcgis = skill.textFor('arcgis', 'TN');
    expect(arcgis).toContain('### all');
    expect(arcgis).toContain('### kind: arcgis');
    expect(arcgis).not.toContain('kind: rss');
    expect(arcgis).not.toMatch(/TODO|placeholder/i);
    expect(skill.textFor('rss', 'MO')).toContain('### kind: rss');
    expect(skill.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('fails clearly when the file is missing', async () => {
    await expect(loadSkill('/no/such/SKILL.md')).rejects.toThrow(/Skill file not found/);
  });
});

describe('prompt', () => {
  it('carries the rules, the API field guide, the allowed values, the skill sections and the examples', async () => {
    const p = systemPrompt(src, await ctx(new FakeLlmClient()));
    expect(p).toContain('ONLY a JSON array');
    expect(p).toContain('Public Private Partnership (P3)');
    expect(p).toContain('None Specified');
    expect(p).toContain('- projectValue (number');
    expect(p).toContain('### kind: arcgis');
    expect(p).toContain('Example "nashville_permit_issued"');
    expect(p).toContain('150 CRESTLINE XING');
  });
});

describe('mapRecords', () => {
  it('maps records in batches and keeps the ConstructConnect-assigned fields null', async () => {
    const llm = new FakeLlmClient({
      respond: (_r, _n, recs) => JSON.stringify(recs.map((r) => ({ ...fakeProjectFor(r), ccpiProjectId: 99, projectUrl: 'https://x.test/p', projectId: 5, materialDemand: 'https://x.test/m', documentCount: undefined }))),
    });
    const budget = new TokenBudget(1_000_000);
    const r = await mapRecords(src, [1, 2, 3, 4, 5].map((n) => record(n)), await ctx(llm), budget);
    expect(llm.calls).toBe(2); // batch size 3: 3 + 2
    expect(r.failures).toEqual([]);
    expect(r.projects).toHaveLength(5);
    for (const { project } of r.projects) {
      expect(project).toMatchObject({ ccpiProjectId: null, projectId: null, projectUrl: null, materialDemand: null, documentCount: 0, addendaCount: 0 });
      expect(schema.validate(project).ok).toBe(true);
    }
    expect(budget.used).toBeGreaterThan(0);
    expect(budget.inputTokens + budget.outputTokens).toBe(budget.used);
  });

  it('adds the source link to the Notes and the stable dedupe key from the raw record', async () => {
    const r = await mapRecords(src, [record(1, { title: 'Raw permit text for building 1' })], await ctx(new FakeLlmClient({ respond: (_q, _n, recs) => JSON.stringify(recs.map((x) => ({ ...fakeProjectFor(x), title: 'Claude wording', details: [{ Type: 'Scope', Details: 'Work' }] }))) })), new TokenBudget(1e6));
    const p = r.projects[0]!.project;
    expect((p.details as { Type: string; Details: string }[]).find((d) => d.Type === 'Notes')!.Details).toContain('Source link: https://data.example.org/p/1');
    expect(p.dedupeKey).toBe('1 MAIN ST|NASHVILLE|TN##raw permit text building 1'); // from the raw title, not Claude's
  });

  it('retries only the invalid records, once, on the larger model, with the errors in the prompt', async () => {
    const llm = new FakeLlmClient({
      respond: (req, call, recs) => {
        if (call === 1) return JSON.stringify(recs.map((r, i) => (i === 1 ? { ...fakeProjectFor(r), ownership: 'Government' } : fakeProjectFor(r))));
        return JSON.stringify(recs.map(fakeProjectFor));
      },
    });
    const r = await mapRecords(src, [record(1), record(2), record(3)], await ctx(llm), new TokenBudget(1e6));
    expect(llm.calls).toBe(2);
    expect(llm.requests[0]!.model).toBe('small-model');
    expect(llm.requests[1]!.model).toBe('large-model');
    const retryPrompt = llm.requests[1]!.messages.map((m) => m.content).join('\n');
    expect(retryPrompt).toMatch(/Record 0 was not valid: .*ownership/);
    expect(retryPrompt).toContain('New warehouse 2');
    expect(retryPrompt).not.toContain('New warehouse 3');
    expect(r.projects.map((p) => p.record.id)).toEqual(['P1', 'P3', 'P2']);
    expect(r.failures).toEqual([]);
  });

  it('records a failure for a record that is still invalid after the retry, and keeps the others', async () => {
    const llm = new FakeLlmClient({ respond: (_r, _n, recs) => JSON.stringify(recs.map((r) => ({ ...fakeProjectFor(r), ownership: r.id === 'P2' ? 'Somewhat public' : 'Private' }))) });
    const r = await mapRecords(src, [record(1), record(2)], await ctx(llm), new TokenBudget(1e6));
    expect(llm.calls).toBe(2);
    expect(r.projects.map((p) => p.record.id)).toEqual(['P1']);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({ record: { id: 'P2' } });
    expect(r.failures[0]!.error).toMatch(/validation failed after one retry: .*ownership/);
  });

  it('treats text that is not a JSON array, or the wrong number of projects, as invalid and retries', async () => {
    const llm = new FakeLlmClient({ respond: (_r, call, recs) => (call === 1 ? 'Sorry, I cannot do that.' : call === 2 ? JSON.stringify([]) : JSON.stringify(recs.map(fakeProjectFor))) });
    const r = await mapRecords(src, [record(1), record(2)], await ctx(llm), new TokenBudget(1e6));
    expect(llm.calls).toBe(2);
    expect(r.projects).toHaveLength(0);
    expect(r.failures.map((f) => f.error)).toEqual([expect.stringMatching(/expected 2 project\(s\), the answer has 0/), expect.stringMatching(/expected 2 project\(s\), the answer has 0/)]);
  });

  it('accepts an answer wrapped in a code fence', async () => {
    const llm = new FakeLlmClient({ respond: (_r, _n, recs) => '```json\n' + JSON.stringify(recs.map(fakeProjectFor)) + '\n```' });
    expect((await mapRecords(src, [record(1)], await ctx(llm), new TokenBudget(1e6))).projects).toHaveLength(1);
  });

  it('stops at the token cap: what is mapped is kept, the rest are failures that name the cap', async () => {
    const llm = new FakeLlmClient();
    const budget = new TokenBudget(2500); // the system prompt alone is about 2000 tokens: room for the first batch only
    const r = await mapRecords(src, [1, 2, 3, 4, 5, 6].map((n) => record(n)), await ctx(llm), budget);
    expect(r.budgetExceeded).toBe(true);
    expect(llm.calls).toBe(1);
    expect(r.projects.map((p) => p.record.id)).toEqual(['P1', 'P2', 'P3']);
    expect(r.failures.map((f) => f.record.id)).toEqual(['P4', 'P5', 'P6']);
    expect(r.failures[0]!.error).toMatch(/Token cap reached.*LLM_MAX_TOKENS_PER_RUN/);
    expect(new TokenBudgetExceeded(10, 12).message).toMatch(/12 of 10/);
  });

  it('normalizeProject repairs a non-object answer so validation reports it instead of crashing', () => {
    const p = normalizeProject('nonsense', record(1), src);
    expect(p).toMatchObject({ ccpiProjectId: null, documentCount: 0 });
    expect(schema.validate(p).ok).toBe(true); // an empty project is schema-valid; the pipeline decides what to do with it
  });

  it('normalizeProject keeps the record location when the answer has no address, so the territory rule sees the state', () => {
    const news = record(2, { street: '', city: 'Austin', state: 'tx', zip: '' });
    const p = normalizeProject({ title: 'Tesla expansion', address: [] }, news, src);
    expect(p.address).toEqual([{ AddressLine1: null, City: 'Austin', StateProvince: 'TX', PostalCode: null }]);
    expect(schema.validate(p).ok).toBe(true);
    const given = [{ AddressLine1: '1 Main St', City: 'Austin', StateProvince: 'TX', PostalCode: '78701' }];
    expect(normalizeProject({ address: given }, news, src).address).toEqual(given);
    expect(normalizeProject({ address: [] }, record(3, { street: '', city: '', state: '' }), src).address).toEqual([]);
  });

  it('normalizeProject copies owner and coordinates in code: the record first, then the lookup, never the model', () => {
    const lookup = { source: 'Metro Nashville parcels (parcel 0800)', parcelId: '0800', owner: 'WAREHOUSE VENTURES, GP', landUse: 'LIGHT MANUFACTURING', lat: 36.15, lon: -86.78 };
    const answer = { title: 'x', projectRoles: [{ roleName: 'Owner', companyName: 'Made Up LLC' }, { roleName: 'Architect', companyName: 'Studio A' }], location: { latitude: 1, longitude: 2 } };

    // The permit names no owner and has no coordinates: the parcel register fills both, and the notes say where they came from.
    const fromLookup = normalizeProject(answer, record(4, { owner: '', contact: 'jo smith', lat: null, lon: null, lookup }), src);
    expect(fromLookup.projectRoles).toEqual([{ roleName: 'Owner', companyName: 'WAREHOUSE VENTURES, GP' }, { roleName: 'Architect', companyName: 'Studio A' }]);
    expect(fromLookup.location).toEqual({ latitude: 36.15, longitude: -86.78 });
    expect(notesOf(fromLookup)).toContain('Looked up: owner, coordinates, land use "LIGHT MANUFACTURING" from Metro Nashville parcels (parcel 0800).');
    expect(schema.validate(fromLookup).ok).toBe(true);

    // The permit names its owner and has coordinates: those win over the parcel register.
    const stated = normalizeProject(answer, record(5, { owner: 'KDR Development', lat: 32.6, lon: -97.3, lookup: { ...lookup, owner: 'SAADE BROTHERS DEV CORP' } }), src);
    expect((stated.projectRoles as unknown[])[0]).toEqual({ roleName: 'Owner', companyName: 'KDR Development' });
    expect(stated.location).toEqual({ latitude: 32.6, longitude: -97.3 });
    expect(notesOf(stated)).toContain('Looked up: land use "LIGHT MANUFACTURING"');

    // Facts the source states are copied as stated, whatever the model answered; roles the source names replace the model's.
    const tabs = normalizeProject(
      { ...answer, projectValue: 1, listDate: '1999-01-01', squareFootage: 5, commenceDate: '2030-01-01', projectRoles: [{ roleName: 'Architect', companyName: 'Guess LLC' }, { roleName: 'Engineer', companyName: 'Kept PE' }] },
      record(7, { value: 8_000_000, date: '2026-12-21', squareFeet: 19269, units: 12.4, startDate: '2027-02-08', endDate: '2028-06-08', owner: 'TRINITY BANK N A', architect: 'MODUS Architecture', contractor: 'Hill & Wilkinson', tenant: 'Club Car Wash' }),
      src,
    );
    expect(tabs).toMatchObject({ projectValue: 8_000_000, listDate: '2026-12-21', squareFootage: 19269, units: 12, commenceDate: '2027-02-08', completionDate: '2028-06-08' });
    expect(tabs.projectRoles).toEqual([
      { roleName: 'Owner', companyName: 'TRINITY BANK N A' }, { roleName: 'Contractor', companyName: 'Hill & Wilkinson' },
      { roleName: 'Architect', companyName: 'MODUS Architecture' }, { roleName: 'Tenant', companyName: 'Club Car Wash' }, { roleName: 'Engineer', companyName: 'Kept PE' },
    ]);
    expect(schema.validate(tabs).ok).toBe(true);

    // Nothing stated or looked up: the model's answer stays (news items).
    const none = normalizeProject(answer, record(6, { owner: '', lat: null, lon: null }), src);
    expect(none.projectRoles).toEqual(answer.projectRoles);
  });
});
