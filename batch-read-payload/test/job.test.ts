import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LeadEntity, PublicSourceEntity, TerritoryStateEntity, type OutgoingMessage, type Publisher } from '@opportunity-app/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runJob } from '../src/job.js';
import { loadTerritory } from '../src/territory.js';
import { PERMITS_URL, config, permit, ready, setupPublic } from './helpers/publicRun.js';
import { fakeTransport, log } from './helpers/transport.js';

let server: Server;
let base: string;
let events: string[] = [];
let ccBodies: Record<string, unknown>[] = [];

beforeAll(async () => {
  await ready;
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      ccBodies.push(body);
      events.push('cc:request');
      const results = body.page_number === 1 ? [{ ccpiProjectId: 333_001, title: 'CC project one' }, { ccpiProjectId: 333_002, title: 'CC project two' }] : [];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ totalRowCount: 2, rowsReturned: results.length, results }));
    });
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}/ccpi/v2`;
});
afterAll(() => void server.close());
beforeEach(() => {
  events = [];
  ccBodies = [];
});

class RecordingPublisher implements Publisher {
  readonly kind = 'memory' as const;
  readonly sent: OutgoingMessage[] = [];
  async send(m: OutgoingMessage) {
    events.push('publish');
    this.sent.push(m);
  }
  async close() {}
}

const publicTransport = () =>
  fakeTransport((u) => {
    if (u.pathname === '/robots.txt') return { status: 404 };
    events.push('public:fetch');
    return JSON.stringify({ features: [permit(1), permit(2)] });
  });

const cfgFor = (env: Record<string, string> = {}) => config({ CC_BASE_URL: base, CC_PAGE_SIZE: '25', PUBLIC_SOURCES_MODE: 'fixture', ...env });

describe('territory', () => {
  it("'cc' calls ConstructConnect only, 'public' the public sources only, 'cc,public' both; states that are not enabled are not called", async () => {
    const t = await setupPublic();
    expect(await loadTerritory(t.ds, log)).toEqual({ ccStates: ['AR', 'MO', 'TN'], publicStates: ['AR', 'MO', 'TN'] });
    await t.ds.query(`UPDATE territory_state SET source = 'cc' WHERE state_code = 'AR'`);
    await t.ds.query(`UPDATE territory_state SET source = 'public' WHERE state_code = 'MO'`);
    await t.ds.query(`UPDATE territory_state SET enabled = false WHERE state_code = 'TN'`);
    await t.ds.query(`UPDATE territory_state SET enabled = true WHERE state_code = 'TX'`); // TX is a 'public' row
    expect(await loadTerritory(t.ds, log)).toEqual({ ccStates: ['AR'], publicStates: ['MO', 'TX'] });
    await t.ds.query('UPDATE territory_state SET enabled = false');
    expect(await loadTerritory(t.ds, log)).toEqual({ ccStates: [], publicStates: [] });
  });
});

describe('runJob', () => {
  it('calls ConstructConnect first, once for all its enabled states, then the public sources, then publishes both', async () => {
    const t = await setupPublic();
    const pub = new RecordingPublisher();
    const r = await runJob(cfgFor(), t.ds, pub, log, 'tx-1', { publicDeps: async () => t.deps(publicTransport()) });
    expect(r.exitCode).toBe(0);
    expect(r.territory).toEqual({ ccStates: ['AR', 'MO', 'TN'], publicStates: ['AR', 'MO', 'TN'] });

    expect(ccBodies[0]!.filters).toEqual({ stateAbbr: ['AR', 'MO', 'TN'] }); // all enabled states in one go
    expect(events.indexOf('cc:request')).toBeLessThan(events.indexOf('public:fetch'));
    expect(events.indexOf('public:fetch')).toBeLessThan(events.indexOf('publish'));
    expect(events.filter((e) => e === 'cc:request')).toHaveLength(1); // one page

    expect(r.batch).toMatchObject({ pages: 1, projects: 2 });
    expect(r.publicRun!.sources.map((s) => [s.source, s.kept])).toEqual([['test_permits', 2]]);
    expect(r.published.payloads.map((p) => p.status)).toEqual(['Published', 'Published']);
    const ids = pub.sent.map((m) => m.messageId.split('-')[1]);
    expect(ids.filter((id) => /^\d+$/.test(id!))).toEqual(['333001', '333002']); // ConstructConnect: ccpiProjectId
    expect(ids.filter((id) => /^[0-9a-f]{16}$/.test(id!))).toHaveLength(2); // public: public lead id
    expect(pub.sent.filter((m) => m.body.publicSource).every((m) => m.body.publicSource!.name === 'test_permits')).toBe(true);
  });

  it("a state with source 'public' is not asked of ConstructConnect, and a state with source 'cc' runs no public source", async () => {
    const t = await setupPublic();
    await t.ds.query(`UPDATE territory_state SET source = 'public' WHERE state_code = 'MO'`);
    await t.ds.query(`UPDATE territory_state SET source = 'cc' WHERE state_code = 'TN'`); // the only public source of the test is a TN source
    await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx', { publicDeps: async () => t.deps(publicTransport()) });
    expect(ccBodies[0]!.filters).toEqual({ stateAbbr: ['AR', 'TN'] });
    expect(events).not.toContain('public:fetch'); // TN is not enabled for public: its source does not run
    // AR is 'cc,public' and has no public source in this test; MO is public only
    await t.sources.insert({ id: 9, name: 'mo_permits', sourceType: 'Building permits and plan review', stateCode: 'MO', area: 'MO', kind: 'arcgis', method: 'api', url: PERMITS_URL, quality: 'record', enabled: true, disabledReason: null, config: (await t.sources.findOneByOrFail({ id: 1 })).config } as never);
    const r = await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx', { publicDeps: async () => t.deps(publicTransport()) });
    expect(r.publicRun!.sources.map((s) => s.source)).toEqual(['mo_permits']);
  });

  it('does not call ConstructConnect when no state is enabled for it, and does not build the public dependencies when no state is enabled for public sources', async () => {
    const t = await setupPublic();
    await t.ds.query(`UPDATE territory_state SET source = 'public' WHERE enabled`);
    const none = await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx', { publicDeps: async () => t.deps(publicTransport()) });
    expect(ccBodies).toHaveLength(0);
    expect(none.batch).toMatchObject({ pages: 0, projects: 0 });
    expect(none.publicRun).not.toBeNull();

    await t.ds.query(`UPDATE territory_state SET source = 'cc' WHERE enabled`);
    const build = vi.fn();
    const ccOnly = await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx', { publicDeps: build });
    expect(build).not.toHaveBeenCalled();
    expect(ccOnly.publicRun).toBeNull();
    expect(ccBodies).toHaveLength(1);
  });

  it('skips the public sources, with a warning, when they are not configured in this run', async () => {
    const t = await setupPublic();
    const r = await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx');
    expect(r.publicRun).toBeNull();
    expect(r.batch.projects).toBe(2);
  });

  it('ignores a stateAbbr in CC_FILTERS: the territory decides', async () => {
    const t = await setupPublic();
    await runJob(cfgFor({ CC_FILTERS: '{"stateAbbr":"GA","hasDocuments":true}' }), t.ds, new RecordingPublisher(), log, 'tx');
    expect(ccBodies[0]!.filters).toEqual({ stateAbbr: ['AR', 'MO', 'TN'], hasDocuments: true });
  });

  it('a public source that fails does not fail the job; a missing key does (the job crashes with a clear message)', async () => {
    const t = await setupPublic();
    const down = fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : { status: 500 }));
    const r = await runJob(cfgFor(), t.ds, new RecordingPublisher(), log, 'tx', { publicDeps: async () => t.deps(down) });
    expect(r.publicRun!.sources[0]!.status).toBe('failed');
    expect(r.exitCode).toBe(0);

    const { createPublicDeps } = await import('../src/public/deps.js');
    const noKey = loadConfigNoKey();
    await expect(createPublicDeps(noKey, { get: async () => undefined }, log)).rejects.toThrow(/ANTHROPIC_API_KEY is required/);
  });

  it('public projects are sent with the dedupe key worked out from the raw record; the batch itself writes no leads', async () => {
    const t = await setupPublic();
    const pub = new RecordingPublisher();
    await runJob(cfgFor(), t.ds, pub, log, 'tx', { publicDeps: async () => t.deps(publicTransport()) });
    const publicMsgs = pub.sent.filter((m) => m.body.publicSource);
    expect(publicMsgs.map((m) => m.body.project.dedupeKey)).toEqual(['1 MAIN ST|NASHVILLE|TN##new warehouse building 1', '2 MAIN ST|NASHVILLE|TN##new warehouse building 2']);
    expect(await t.ds.getRepository(LeadEntity).count()).toBe(0); // the batch only publishes; processLead writes leads
  });
});

function loadConfigNoKey() {
  return config({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: '', PUBLIC_SOURCES_MODE: 'fixture' });
}

describe('territory data', () => {
  it('ships MO, AR and TN as cc,public and TX disabled', async () => {
    const t = await setupPublic();
    const rows = await t.ds.getRepository(TerritoryStateEntity).find({ order: { stateCode: 'ASC' } });
    expect(rows.map((r) => `${r.stateCode.trim()}:${r.source}:${r.enabled}`)).toEqual(['AR:cc,public:true', 'AZ:public:false', 'CA:public:false', 'FL:public:false', 'GA:public:false', 'MO:cc,public:true', 'TN:cc,public:true', 'TX:public:false']);
    expect((await t.ds.getRepository(PublicSourceEntity).find()).filter((s) => s.stateCode.trim() === 'TX').every((s) => s.name.length > 0)).toBe(true);
  });
});
