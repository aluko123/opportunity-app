import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockServer } from '../mock/mock-api.js';
import { buildDataset } from '../mock/mock-data.js';
import { runLocal } from '../src/index.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = await startMockServer(0);
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/ccpi/v2`;
});
afterAll(() => void server.close());

// The offline fake model stands in for Claude, so the test needs no key and no network.
const env = (extra: Record<string, string> = {}) => ({ APP_PROFILE: 'local', CC_BASE_URL: baseUrl, LLM_PROVIDER: 'fake', ...extra });

describe('runLocal (end to end: territory -> ConstructConnect + public fixtures -> payload -> queue -> processLead -> rules -> lead + audit)', () => {
  it('stores ConstructConnect and public leads, each with its source and one audited evaluation', async () => {
    const r = await runLocal(env(), 'silent');
    expect(r.exitCode).toBe(0);
    expect(r.deadLettered).toBe(0);

    // ConstructConnect: one call series for the enabled states only (AR, MO, TN); the mock holds 60 projects in more states.
    const enabled = buildDataset(60).filter((x) => ['AR', 'MO', 'TN'].includes(x.project.address[0]?.StateProvince ?? '')).length;
    expect(enabled).toBeGreaterThan(0);
    expect(enabled).toBeLessThan(60);
    expect(r.job.batch.projects).toBe(enabled);
    expect(r.job.territory).toEqual({ ccStates: ['AR', 'MO', 'TN'], publicStates: ['AR', 'MO', 'TN', 'TX'] });

    // Public sources of those states, read from the fixtures
    const names = r.job.publicRun!.sources.map((s) => s.source);
    expect(names).toEqual(['fort_worth_development_permits', 'kansas_city_permits', 'missouri_ded_press_room', 'nashville_building_permit_applications', 'nashville_building_permits_issued', 'prnewswire_real_estate_rss', 'sec_edgar_retail_reits', 'texas_governor_news_page', 'texas_tdlr_tabs', 'xna_procurements']);
    expect(r.job.publicRun!.sources.every((s) => s.status === 'ok')).toBe(true);
    const publicKept = r.job.publicRun!.sources.reduce((n, s) => n + s.kept, 0);
    expect(publicKept).toBeGreaterThan(10);

    expect(r.leadSources).toEqual({ cc: enabled, public: publicKept });
    expect(r.leads).toBe(enabled + publicKept);
    expect(r.evaluations).toBe(r.leads);
    expect(r.delivered).toBe(r.leads);
    expect(r.job.published.payloads.every((p) => p.status === 'Published')).toBe(true);
    expect(r.evaluationDetails).toBeGreaterThan(r.leads * 76); // 33 calculated fields + 43 scoring rules + the qualification rules run
    expect(Object.keys(r.leadStatuses).every((s) => ['Stop', 'Early', 'Research', 'Send'].includes(s))).toBe(true);
  });

  it('runs public fixtures without a reachable ConstructConnect server', async () => {
    const r = await runLocal(env({ LOCAL_PUBLIC_FIXTURES: '1', CC_BASE_URL: 'http://localhost:1', PUBLIC_ONLY: 'nashville_building_permits_issued' }), 'silent');
    expect(r.exitCode).toBe(0);
    expect(r.job.batch.pages).toBe(0);
    expect(r.leadSources.public).toBeGreaterThan(0);
    expect(r.leads).toBe(r.leadSources.public);
  });

  it('--state limits the run to one state and --only to one public source', async () => {
    const r = await runLocal(env({ ONLY_STATES: 'TN', PUBLIC_ONLY: 'nashville_building_permits_issued' }), 'silent');
    expect(r.exitCode).toBe(0);
    expect(r.job.territory).toEqual({ ccStates: ['TN'], publicStates: ['TN'] });
    expect(r.job.publicRun!.sources.map((s) => s.source)).toEqual(['nashville_building_permits_issued']);
    expect(r.leadSources.public).toBe(r.job.publicRun!.sources[0]!.kept);
  });

  it('--dump writes the payloads and leads of the in-memory database to a file', async () => {
    const file = join(tmpdir(), `local-dump-${process.pid}.json`);
    await runLocal(env({ ONLY_STATES: 'TN', PUBLIC_ONLY: 'nashville_building_permits_issued' }), 'silent', file);
    const dump = JSON.parse(await readFile(file, 'utf8')) as { payloads: { source: string; payload: { results: unknown[] } }[]; leads: { source: string }[] };
    expect(new Set(dump.payloads.map((p) => p.source))).toEqual(new Set(['cc', 'public']));
    expect(dump.leads.some((l) => l.source === 'public')).toBe(true);
    await rm(file);
  });

  it('refuses any profile other than local', async () => {
    await expect(runLocal({ APP_PROFILE: 'dev', CC_API_KEY: 'k', DATABASE_URL: 'postgres://x@h/d', SERVICE_BUS_NAMESPACE: 'sbns-oie-dev', CONTACT_EMAIL: 'a@b.c' }, 'silent')).rejects.toThrow(
      /only runs with APP_PROFILE=local/,
    );
  });

  it('stops with a clear message when Claude is selected and there is no key', async () => {
    await expect(runLocal({ ...env({ LLM_PROVIDER: 'anthropic' }), ANTHROPIC_API_KEY: '' }, 'silent')).rejects.toThrow(/ANTHROPIC_API_KEY is required/);
  });
});
