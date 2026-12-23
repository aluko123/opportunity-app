// The public sources of one run. For each enabled source (its state is enabled for public sources, or it is national):
//   collect (code, or the agent for kind "agent") -> change check -> pre-filter -> look up missing owners and coordinates (code)
//   -> map with Claude -> validate -> store in `payload` (source 'public').
// The payload has the same shape as a ConstructConnect page (`results`), so publish -> queue -> processLead -> rules run unchanged.
// A failing source never stops the others: failures are counted per source, and two in a row raise an admin alert.
import { createHash } from 'node:crypto';
import { leadKey, methodLogger, type Logger, type ProjectLeadsResponse, type PublicSource } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import type { Config } from '../config.js';
import type { PayloadRepository } from '../payloadRepository.js';
import { COLLECTORS } from './collectors/index.js';
import type { PublicDeps } from './deps.js';
import { GuardedFetcher } from './fetcher.js';
import { lookUpCityCentres, lookUpFacts, type CityCentreStats, type LookupStats } from './lookup.js';
import { TokenBudget, mapRecords, type MapperContext } from './mapper.js';
import { loadPrefilterRules, prefilter } from './prefilter.js';
import { addDays, isoDay, type RawRecord } from './records.js';
import { SourceRepository } from './sourceRepository.js';

export interface SourceSummary {
  source: string;
  status: 'ok' | 'failed';
  found: number;
  unchanged: number;
  kept: number;
  skipped: number;
  skippedByReason: Record<string, number>;
  /** What the lookups found; null when lookups are off or nothing was left to look up. */
  lookups: LookupStats | null;
  /** City centres found for projects without coordinates; null when lookups are off or nothing was mapped. */
  cityCentres: CityCentreStats | null;
  failures: string[];
  tokensIn: number;
  tokensOut: number;
  payloadId: number | null;
  durationMs: number;
  alerted: boolean;
}

export interface PublicRunResult {
  sources: SourceSummary[];
  payloadIds: number[];
  skillHash: string;
}

export interface PublicRunOptions {
  cfg: Config;
  ds: DataSource;
  deps: PublicDeps;
  payloads: PayloadRepository;
  /** States enabled for public sources (territory_state). */
  publicStates: string[];
  transmissionId: string;
  now?: () => Date;
}

// A record dated the day it was first seen (the page shows no date) must not look changed tomorrow, so that date is left out.
const hashOf = (item: RawRecord) => createHash('sha1').update(JSON.stringify(item.dateBasis === 'first_seen' ? { ...item, date: null } : item)).digest('hex');
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runPublicSources(opts: PublicRunOptions, baseLog: Logger): Promise<PublicRunResult> {
  const { cfg, ds, deps, payloads, publicStates, transmissionId } = opts;
  const pub = cfg.publicSources;
  const now = opts.now ?? (() => new Date());
  const log = methodLogger(baseLog, 'PublicRun', 'runPublicSources');
  const repo = new SourceRepository(ds);

  const sources = await repo.enabledSources(publicStates, pub.only);
  const rules = await loadPrefilterRules(ds, publicStates, baseLog);
  const batchStart = now();
  const end = new Date(`${isoDay(batchStart)}T00:00:00Z`);
  const window = { start: addDays(end, -pub.windowDays), end };
  const fetcher = new GuardedFetcher(
    {
      contactEmail: pub.contactEmail ?? 'local@example.invalid',
      transport: deps.transport,
      minIntervalMs: pub.mode === 'fixture' ? 0 : pub.minIntervalSeconds * 1000,
      timeoutMs: pub.requestTimeoutMs,
      maxRetries: pub.maxRetries,
      sleep: deps.sleep,
    },
    baseLog,
  );
  log.info(
    { states: publicStates, sources: sources.map((s) => s.name), mode: pub.mode, window: { from: isoDay(window.start), to: isoDay(window.end) }, skillHash: deps.skill.hash },
    'Public sources started: one pass over every enabled source of the enabled states',
  );

  const mapper: Omit<MapperContext, 'log'> = {
    llm: deps.llm,
    schema: deps.schema,
    skill: deps.skill,
    examples: deps.examples,
    models: cfg.llm.models,
    maxOutputTokens: cfg.llm.maxOutputTokens,
    batchSize: cfg.llm.batchSize,
    tracer: deps.tracer,
  };

  const runOne = async (source: PublicSource): Promise<SourceSummary> => {
    const started = Date.now();
    const slog = baseLog.child({ source: source.name });
    const sl = methodLogger(slog, 'PublicRun', 'runSource');
    const failures: string[] = [];
    const skippedByReason: Record<string, number> = {};
    let found = 0;
    let unchanged = 0;
    let kept = 0;
    let payloadId: number | null = null;
    let lookups: LookupStats | null = null;
    let cityCentres: CityCentreStats | null = null;
    const budget = new TokenBudget(cfg.llm.maxTokensPerRun);

    try {
      await deps.tracer.span('source', { source: source.name, kind: source.kind, state: source.stateCode.trim() }, async () => {
        const collector = COLLECTORS[source.kind];
        if (!collector) throw new Error(`No collector for source kind "${source.kind}"`);

        const known = await repo.knownItems(source.id);
        const collected = await deps.tracer.span('collect', { source: source.name }, () =>
          collector(source, {
            fetcher, window, knownIds: new Set(known.keys()), log: slog,
            agent: { llm: deps.llm, model: cfg.llm.models.agent, budget, skill: deps.skill, tracer: deps.tracer, maxOutputTokens: cfg.llm.maxOutputTokens },
          }),
        );
        failures.push(...collected.failures);
        found = collected.items.length;

        // Change check: a record whose hash is unchanged since the last stored run is not processed again.
        const fresh: { item: RawRecord; hash: string }[] = [];
        for (const item of collected.items) {
          const hash = hashOf(item);
          if (known.get(item.id) === hash) unchanged++;
          else fresh.push({ item, hash });
        }

        // Pre-filter (same settings as the rules engine) and one record per lead in this run.
        const toMap: { item: RawRecord; hash: string }[] = [];
        const done: { id: string; hash: string }[] = [];
        const skippedRows: { sourceId: number; sourceItemId: string; reason: string; title: string; runId: string }[] = [];
        const seenKeys = new Set<string>();
        for (const f of fresh) {
          const key = leadKey({ street: f.item.street, city: f.item.city, state: f.item.state, title: f.item.title })?.dedupeKey ?? `id:${f.item.id}`;
          const reason = prefilter(f.item, rules) ?? (seenKeys.has(key) ? 'Duplicate in this run' : null);
          if (reason) {
            skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
            skippedRows.push({ sourceId: source.id, sourceItemId: f.item.id, reason, title: f.item.title, runId: transmissionId });
            done.push({ id: f.item.id, hash: f.hash });
            continue;
          }
          seenKeys.add(key);
          toMap.push(f);
        }

        // Public registers fill what the records leave out (owner, coordinates, land use), before Claude sees them.
        if (pub.lookups && toMap.length > 0) {
          lookups = await deps.tracer.span('lookup', { source: source.name, records: toMap.length }, () => lookUpFacts(source, toMap.map((f) => f.item), fetcher, slog));
        }

        // Claude maps what is left.
        const mapped = toMap.length > 0 ? await mapRecords(source, toMap.map((f) => f.item), { ...mapper, log: slog }, budget) : null;
        for (const f of mapped?.failures ?? []) failures.push(`item ${f.record.id}: ${f.error}`);
        kept = mapped?.projects.length ?? 0;

        // Store the valid projects as one payload (same shape as a ConstructConnect page).
        if (mapped && mapped.projects.length > 0) {
          const results = mapped.projects.map((p) => p.project);
          // Projects still without coordinates: the centre of their city, for the distance rule (kept beside the project).
          const centres = pub.lookups
            ? await deps.tracer.span('city_centres', { source: source.name, projects: results.length }, () => lookUpCityCentres(results, fetcher, slog))
            : null;
          cityCentres = centres?.stats ?? null;
          const payload: ProjectLeadsResponse = {
            totalRowCount: mapped.projects.length,
            rowsReturned: mapped.projects.length,
            results,
            publicSource: { id: source.id, name: source.name, kind: source.kind, stateCode: source.stateCode.trim(), quality: source.quality, windowDays: pub.windowDays },
            ...(centres?.centres.some(Boolean) && { cityCentres: centres.centres }),
          };
          payloadId = await payloads.insert(payload, 'public', batchStart);
          const hashes = new Map(toMap.map((f) => [f.item.id, f.hash]));
          for (const p of mapped.projects) done.push({ id: p.record.id, hash: hashes.get(p.record.id)! });
        }
        // Failed records are not remembered, so the next run tries them again.
        await repo.saveRawItems(source.id, done, now());
        await repo.addSkipped(skippedRows, now());
      });
    } catch (err) {
      failures.push(errorText(err));
    }

    // Monitoring: any failure makes the run of this source failed; two in a row raise an alert.
    const runTime = now();
    const failed = failures.length > 0;
    const prev = await repo.getState(source.id);
    const state = {
      sourceId: source.id,
      lastSuccess: failed ? prev.lastSuccess : runTime,
      consecutiveFailures: failed ? prev.consecutiveFailures + 1 : 0,
      lastError: failed ? failures[0]!.slice(0, 500) : null,
    };
    await repo.saveState(state);
    let alerted = false;
    if (failed && state.consecutiveFailures >= pub.consecutiveFailuresBeforeAlert) {
      const message = `Source '${source.name}' failed ${state.consecutiveFailures} runs in a row. Latest: ${failures.join('; ').slice(0, 500)}`;
      await deps.alertSink.send({ source: source.name, consecutiveFailures: state.consecutiveFailures, message, at: runTime });
      await repo.addAlert({ sourceId: source.id, consecutiveFailures: state.consecutiveFailures, message, at: runTime });
      alerted = true;
    }
    const skipped = Object.values(skippedByReason).reduce((a, b) => a + b, 0);
    const durationMs = Date.now() - started;
    await repo.recordRun({
      runId: transmissionId, sourceId: source.id, runTime, status: failed ? 'failed' : 'ok', itemsFound: found, itemsUnchanged: unchanged,
      itemsKept: kept, itemsSkipped: skipped, failures, llmTokensIn: budget.inputTokens, llmTokensOut: budget.outputTokens, durationMs,
    });
    const summary: SourceSummary = {
      source: source.name, status: failed ? 'failed' : 'ok', found, unchanged, kept, skipped, skippedByReason, lookups, cityCentres, failures,
      tokensIn: budget.inputTokens, tokensOut: budget.outputTokens, payloadId, durationMs, alerted,
    };
    sl[failed ? 'warn' : 'info'](
      { ...summary, failures: failures.map((f) => f.slice(0, 200)) },
      `Source ${failed ? 'failed' : 'finished'}: found ${found}, unchanged ${unchanged}, kept ${kept}, skipped ${skipped}${failed ? `, ${failures.length} failure(s)` : ''}`,
    );
    return summary;
  };

  // A small worker pool; one source failing never stops the others.
  const queue = [...sources];
  const summaries: SourceSummary[] = [];
  await Promise.all(
    Array.from({ length: Math.min(pub.concurrency, queue.length) }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) summaries.push(await runOne(s));
    }),
  );
  summaries.sort((a, b) => a.source.localeCompare(b.source));
  await payloads.markBatchEnd(batchStart, now());

  const total = (f: (s: SourceSummary) => number) => summaries.reduce((t, s) => t + f(s), 0);
  log.info(
    {
      sources: summaries.length, failedSources: summaries.filter((s) => s.status === 'failed').length, found: total((s) => s.found), unchanged: total((s) => s.unchanged),
      kept: total((s) => s.kept), skipped: total((s) => s.skipped), failures: total((s) => s.failures.length), tokensIn: total((s) => s.tokensIn), tokensOut: total((s) => s.tokensOut),
      payloads: summaries.filter((s) => s.payloadId !== null).length,
    },
    'Public sources finished: sources, records found, kept, skipped, failures and Claude tokens',
  );
  return { sources: summaries, payloadIds: summaries.flatMap((s) => (s.payloadId === null ? [] : [s.payloadId])), skillHash: deps.skill.hash };
}
