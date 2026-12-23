import { PublicSourceEntity, RawItemEntity, SkippedItemEntity, SourceAlertEntity, SourceRunEntity, SourceStateEntity } from '@opportunity-app/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeLlmClient, fakeProjectFor } from '../src/llm/fake.js';
import { runPublicSources, type PublicRunOptions } from '../src/public/runPublic.js';
import { PERMITS_URL, config, permit, ready, setupPublic } from './helpers/publicRun.js';
import { fakeTransport } from './helpers/transport.js';
import { log } from './helpers/transport.js';

/** The Notes text of a mapped project (details is typed loosely by the generated schema). */
const notesOf = (p: object) => (((p as { details?: unknown }).details ?? []) as { Type?: string; Details?: string }[]).find((d) => d.Type === 'Notes')?.Details;

beforeAll(async () => void (await ready));

const feed = (...features: unknown[]) => (url: URL) => (url.pathname === '/robots.txt' ? { status: 404 } : JSON.stringify({ features }));
const run = (t: Awaited<ReturnType<typeof setupPublic>>, transport: typeof fetch, over: Partial<PublicRunOptions> = {}, env: Record<string, string> = {}, deps = t.deps(transport)) =>
  runPublicSources({ cfg: config({ PUBLIC_SOURCES_MODE: 'fixture', ...env }), ds: t.ds, deps, payloads: t.payloads, publicStates: ['AR', 'MO', 'TN'], transmissionId: 'tx-1', now: () => new Date('2026-12-19T12:00:00Z'), ...over }, log);

describe('public source run', () => {
  it('collects, filters, maps with Claude and stores one public payload in the ConstructConnect shape', async () => {
    const t = await setupPublic();
    const r = await run(
      t,
      fakeTransport(
        feed(
          permit(1), // kept
          permit(2, { Permit_Type_Description: 'Building Residential - New', Permit_Subtype_Description: 'Single Family' }), // excluded work type
          permit(3, { Const_Cost: 900_000 }), // below the minimum
          permit(4, { State: 'OH' }), // outside the search area
          permit(5),
        ),
      ),
    );
    const s = r.sources[0]!;
    expect(s).toMatchObject({ source: 'test_permits', status: 'ok', found: 5, unchanged: 0, kept: 2, skipped: 3, failures: [], alerted: false });
    expect(s.skippedByReason).toEqual({ 'Excluded work type': 1, 'Below minimum size': 1, 'Outside search area': 1 });

    const [row] = await t.payloadRows();
    expect(row).toMatchObject({ id: s.payloadId, source: 'public', status: 'Created' });
    expect(row!.payload).toMatchObject({
      totalRowCount: 2, rowsReturned: 2,
      publicSource: { id: 1, name: 'test_permits', kind: 'arcgis', stateCode: 'TN', quality: 'record', windowDays: 10 },
    });
    expect(row!.payload.results.map((p) => p.title)).toEqual(['New warehouse building 1', 'New warehouse building 5']);
    expect(row!.payload.results[0]).toMatchObject({ ccpiProjectId: null, projectValue: 5_000_001, dedupeKey: '1 MAIN ST|NASHVILLE|TN##new warehouse building 1' });
    expect(row!.batchEndTime).not.toBeNull(); // the batch closes its payload rows

    const skipped = await t.ds.getRepository(SkippedItemEntity).find({ order: { sourceItemId: 'ASC' } });
    expect(skipped.map((x) => [x.sourceItemId, x.reason])).toEqual([['P2', 'Excluded work type'], ['P3', 'Below minimum size'], ['P4', 'Outside search area']]);
    expect(skipped[0]).toMatchObject({ runId: 'tx-1', sourceId: 1 });
    expect((await t.ds.getRepository(RawItemEntity).find()).map((x) => x.sourceItemId).sort()).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
    expect(await t.ds.getRepository(SourceRunEntity).find()).toMatchObject([{ runId: 'tx-1', sourceId: 1, status: 'ok', itemsFound: 5, itemsKept: 2, itemsSkipped: 3, itemsUnchanged: 0, failures: [] }]);
    expect(await t.ds.getRepository(SourceStateEntity).findOneByOrFail({ sourceId: 1 })).toMatchObject({ consecutiveFailures: 0, lastError: null });
    expect(s.tokensIn).toBeGreaterThan(0);
    expect((await t.ds.getRepository(SourceRunEntity).find())[0]!.llmTokensIn).toBe(s.tokensIn);
  });

  it('lookups (PUBLIC_LOOKUPS=on): the parcel register gives the owner the permit leaves out, before Claude, and the payload carries it', async () => {
    const PARCELS = 'https://gis.county.example/arcgis/rest/services/Parcels/FeatureServer/0/query';
    const t = await setupPublic();
    const s = await t.sources.findOneByOrFail({ id: 1 });
    await t.sources.update({ id: 1 }, { config: { ...s.config, parcel_lookup: { name: 'Test County parcels', url: PARCELS, match: 'parcel_id', id_field: 'APN', owner_field: 'Owner', land_use_field: 'LU' } } } as never);
    const transport = fakeTransport((u) => {
      if (u.pathname === '/robots.txt') return { status: 404 };
      if (u.hostname === 'gis.county.example') return JSON.stringify({ features: [{ attributes: { APN: '0800', Owner: 'WAREHOUSE VENTURES, GP', LU: 'LIGHT MANUFACTURING' } }] });
      return JSON.stringify({ features: [permit(1)] });
    });
    const off = await run(t, transport);
    expect(off.sources[0]!.lookups).toBeNull(); // fixture runs do not look anything up unless asked

    const t2 = await setupPublic();
    await t2.sources.update({ id: 1 }, { config: { ...s.config, parcel_lookup: { name: 'Test County parcels', url: PARCELS, match: 'parcel_id', id_field: 'APN', owner_field: 'Owner', land_use_field: 'LU' } } } as never);
    const r = await run(t2, transport, {}, { PUBLIC_LOOKUPS: 'on' });
    expect(r.sources[0]).toMatchObject({ status: 'ok', kept: 1, lookups: { records: 1, parcel: 1, geocoded: 0, ambiguous: 0, notFound: 0, errors: 0 } });
    const [row] = await t2.payloadRows();
    const project = row!.payload.results[0]!;
    expect(project.projectRoles).toEqual([{ roleName: 'Owner', companyName: 'WAREHOUSE VENTURES, GP' }]);
    expect(project.location).toEqual({ latitude: 36.1, longitude: -86.8 }); // the permit's own coordinates
    expect(notesOf(project)).toContain('Looked up: owner, land use "LIGHT MANUFACTURING" from Test County parcels (parcel 0800).');
  });

  it('change check: an unchanged record is not sent to Claude again; a changed one is', async () => {
    const t = await setupPublic();
    await run(t, fakeTransport(feed(permit(1), permit(2))));
    const callsAfterFirst = t.llm.calls;
    const second = await run(t, fakeTransport(feed(permit(1), permit(2))));
    expect(second.sources[0]).toMatchObject({ found: 2, unchanged: 2, kept: 0, status: 'ok', payloadId: null });
    expect(t.llm.calls).toBe(callsAfterFirst);

    const third = await run(t, fakeTransport(feed(permit(1), permit(2, { Const_Cost: 9_000_000 }))));
    expect(third.sources[0]).toMatchObject({ unchanged: 1, kept: 1 });
    expect((await t.payloadRows()).length).toBe(2);
  });

  it('a record dated the day it was first seen is not "changed" the next day', async () => {
    const t = await setupPublic({ kind: 'page_check', url: 'https://board.example.org/notices', config: { link_pattern: '^https://board\\.example\\.org/notice/', default_state: 'TN' } });
    const page = '<a href="/notice/terminal-expansion-rfq-2026">Terminal expansion design-build RFQ notice</a>';
    const transport = fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : page));
    const day = (iso: string) => ({ now: () => new Date(`${iso}T12:00:00Z`) });
    const first = await run(t, transport, day('2026-12-18'));
    expect(first.sources[0]).toMatchObject({ found: 1, kept: 1 });
    const next = await run(t, transport, day('2026-12-19'));
    expect(next.sources[0]).toMatchObject({ found: 1, unchanged: 1, kept: 0 }); // the date is today's date again, but it is the same record
  });

  it('keeps one record per lead in a run', async () => {
    const t = await setupPublic();
    const r = await run(t, fakeTransport(feed(permit(1), permit(1, { Permit__: 'P1-again' }))));
    expect(r.sources[0]).toMatchObject({ kept: 1, skipped: 1, skippedByReason: { 'Duplicate in this run': 1 } });
  });

  it('runs a state source only when its state is enabled, and a national source whenever one is', async () => {
    const t = await setupPublic();
    await t.sources.insert({ id: 2, name: 'national_feed', sourceType: 'Press wires', stateCode: 'US', area: 'National', kind: 'arcgis', method: 'api', url: PERMITS_URL, quality: 'news', enabled: true, disabledReason: null, config: (await t.sources.findOneByOrFail({ id: 1 })).config } as never);
    expect((await run(t, fakeTransport(feed(permit(1))), { publicStates: ['TN'] })).sources.map((s) => s.source)).toEqual(['national_feed', 'test_permits']);
    expect((await run(t, fakeTransport(feed(permit(1))), { publicStates: ['MO'] })).sources.map((s) => s.source)).toEqual(['national_feed']);
    expect((await run(t, fakeTransport(feed(permit(1))), { publicStates: [] })).sources).toEqual([]);
  });

  it('a source that fails does not stop the others, and is not remembered as processed', async () => {
    const t = await setupPublic();
    await t.sources.insert({ id: 2, name: 'second_feed', sourceType: 'Building permits and plan review', stateCode: 'TN', area: 'Test', kind: 'arcgis', method: 'api', url: 'https://second.example.org/query', quality: 'record', enabled: true, disabledReason: null, config: (await t.sources.findOneByOrFail({ id: 1 })).config } as never);
    const transport = fakeTransport((u) => (u.hostname === 'permits.example.org' ? (u.pathname === '/robots.txt' ? { status: 404 } : { status: 403 }) : feed(permit(7))(u)));
    const r = await run(t, transport);
    expect(r.sources.map((s) => [s.source, s.status])).toEqual([['second_feed', 'ok'], ['test_permits', 'failed']]);
    expect(r.sources[1]!.failures[0]).toMatch(/403/);
    expect(r.sources[0]).toMatchObject({ kept: 1 });
  });

  it('a source with no collector (legistar) fails with a clear message', async () => {
    const t = await setupPublic({ kind: 'legistar' });
    const r = await run(t, fakeTransport(feed()));
    expect(r.sources[0]).toMatchObject({ status: 'failed', failures: ['No collector for source kind "legistar"'] });
  });
});

describe('monitoring', () => {
  const failing = fakeTransport((u) => (u.pathname === '/robots.txt' ? { status: 404 } : { status: 500 }));

  it('forcing a source to fail on two runs in a row raises exactly one alert, and a success resets the count', async () => {
    const t = await setupPublic();
    const first = await run(t, failing);
    expect(first.sources[0]).toMatchObject({ status: 'failed', alerted: false });
    expect(t.alertSink.alerts).toHaveLength(0);
    expect(await t.ds.getRepository(SourceStateEntity).findOneByOrFail({ sourceId: 1 })).toMatchObject({ consecutiveFailures: 1 });

    const second = await run(t, failing);
    expect(second.sources[0]).toMatchObject({ status: 'failed', alerted: true });
    expect(t.alertSink.alerts).toHaveLength(1);
    expect(t.alertSink.alerts[0]).toMatchObject({ source: 'test_permits', consecutiveFailures: 2 });
    expect(t.alertSink.alerts[0]!.message).toMatch(/failed 2 runs in a row/);
    expect(await t.ds.getRepository(SourceAlertEntity).count()).toBe(1);
    expect(await t.ds.getRepository(SourceStateEntity).findOneByOrFail({ sourceId: 1 })).toMatchObject({ consecutiveFailures: 2, lastSuccess: null });

    const ok = await run(t, fakeTransport(feed(permit(1))));
    expect(ok.sources[0]).toMatchObject({ status: 'ok', alerted: false });
    expect(await t.ds.getRepository(SourceStateEntity).findOneByOrFail({ sourceId: 1 })).toMatchObject({ consecutiveFailures: 0, lastError: null });
    expect(t.alertSink.alerts).toHaveLength(1);
    expect(await t.ds.getRepository(SourceRunEntity).count()).toBe(3);
  });

  it('a record that cannot be mapped makes the run failed, is not remembered, and is tried again next run', async () => {
    const t = await setupPublic();
    const bad = new FakeLlmClient({ respond: (_r, _n, recs) => JSON.stringify(recs.map((r) => ({ ...fakeProjectFor(r), ownership: r.id === 'P2' ? 'Somewhat public' : 'Private' }))) });
    const r = await run(t, fakeTransport(feed(permit(1), permit(2))), {}, {}, t.deps(fakeTransport(feed(permit(1), permit(2))), { llm: bad }));
    expect(r.sources[0]).toMatchObject({ status: 'failed', kept: 1 });
    expect(r.sources[0]!.failures[0]).toMatch(/item P2: validation failed after one retry/);
    expect((await t.ds.getRepository(RawItemEntity).find()).map((x) => x.sourceItemId)).toEqual(['P1']);
    const again = await run(t, fakeTransport(feed(permit(1), permit(2))));
    expect(again.sources[0]).toMatchObject({ status: 'ok', unchanged: 1, kept: 1 });
  });

  it('the token cap aborts the source, not the run: what was mapped is stored and the rest is reported', async () => {
    const t = await setupPublic();
    const r = await run(t, fakeTransport(feed(...[1, 2, 3, 4, 5, 6].map((n) => permit(n)))), {}, { LLM_MAX_TOKENS_PER_RUN: '2000', LLM_BATCH_SIZE: '2' });
    const s = r.sources[0]!;
    expect(s.status).toBe('failed');
    expect(s.kept).toBe(2);
    expect(s.failures.length).toBe(4);
    expect(s.failures[0]).toMatch(/Token cap reached/);
    expect((await t.payloadRows())[0]!.payload.results).toHaveLength(2);
  });
});

describe('seed sources', () => {
  it('the shipped sources are the ones from the prototype, by state', async () => {
    const t = await setupPublic();
    await t.ds.query('UPDATE public_source SET enabled = false');
    const all = await t.sources.find({ order: { name: 'ASC' } });
    expect(all.find((s) => s.name === 'test_permits')).toBeDefined();
    expect((await t.ds.getRepository(PublicSourceEntity).find()).filter((s) => s.name !== 'test_permits').map((s) => `${s.name}:${s.stateCode.trim()}`).sort()).toEqual([
      'arkansas_edc_news_page:AR', 'dallas_building_permits:TX', 'fort_worth_development_permits:TX', 'globenewswire_real_estate_rss:US', 'kansas_city_permits:MO',
      'legistar_kansas_city:MO', 'legistar_nashville:TN', 'missouri_ded_press_room:MO', 'nashville_building_permit_applications:TN', 'nashville_building_permits_issued:TN',
      'prnewswire_real_estate_rss:US', 'sec_edgar_retail_reits:US', 'texas_governor_news_page:TX', 'texas_tdlr_tabs:TX', 'xna_procurements:AR',
    ]);
  });
});
