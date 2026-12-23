// Read one live source, then run a bounded sample through Claude and the production rules.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createDataSource, createLogger, createTransmissionId, leadKey, LeadEntity, RuleEvaluationEntity, RuleEvaluationDetailEntity, positiveInt } from '@opportunity-app/shared';
import { createPublicDeps, EnvSecretProvider, loadConfig, loadTerritory, PayloadRepository, envFromArgs } from 'batch-read-payload';
import { processLead } from 'process-lead-function';
import {
  SourceRepository, COLLECTORS, GuardedFetcher, loadPrefilterRules, prefilter,
  mapRecords, TokenBudget, addDays, isoDay, lookUpFacts, lookUpCityCentres, type RawRecord,
} from 'batch-read-payload/diagnostics';

const env = envFromArgs(process.argv.slice(2), process.env, { '--limit': 'SAMPLE_LIMIT' });
const limit = positiveInt(env, 'SAMPLE_LIMIT', 5);
if (limit > 10) throw new Error('Use --limit 1 to 10');
const cfg = loadConfig({ ...env, APP_PROFILE: 'local', LOCAL_DB: 'memory', PUBLIC_SOURCES_MODE: 'fixture', LLM_PROVIDER: 'anthropic' });
// Only this explicit diagnostic connects to a live site with a disposable database.
const pub = { ...cfg.publicSources, mode: 'live' as const };
const name = pub.only?.[0] ?? 'nashville_building_permits_issued';
if ((pub.only?.length ?? 0) > 1) throw new Error('Choose one source');
const log = createLogger('live-sample', 'silent');
const ds = await createDataSource(cfg, log);
try {
  const { publicStates } = await loadTerritory(ds, log, cfg.onlyStates);
  const [source] = await new SourceRepository(ds).enabledSources(publicStates, [name]);
  if (!source || !COLLECTORS[source.kind] || source.kind === 'agent') throw new Error('Choose an enabled structured API or feed');
  const deps = await createPublicDeps({ ...cfg, publicSources: pub }, new EnvSecretProvider(env), log);
  const fetcher = new GuardedFetcher({ contactEmail: pub.contactEmail!, minIntervalMs: pub.minIntervalSeconds * 1000, timeoutMs: pub.requestTimeoutMs, maxRetries: pub.maxRetries }, log);
  const started = new Date();
  const end = new Date(isoDay(started));
  const window = { start: addDays(end, -pub.windowDays), end };
  const collected = await COLLECTORS[source.kind]!(source, { fetcher, window, knownIds: new Set(), log });
  if (collected.failures.length) throw new Error(collected.failures.join(', '));
  const rules = await loadPrefilterRules(ds, publicStates, log);
  const seen = new Set<string>();
  const eligible: RawRecord[] = [];
  const skipped: Record<string, number> = {};
  for (const item of collected.items) {
    const key = leadKey(item)?.dedupeKey ?? 'id:' + item.id;
    const reason = prefilter(item, rules) ?? (seen.has(key) ? 'Duplicate in this run' : null);
    if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
    else { seen.add(key); eligible.push(item); }
  }
  const sample = eligible.slice(0, limit);
  // Same step as a run: public registers fill missing owners and coordinates before Claude (PUBLIC_LOOKUPS=off skips it).
  const lookups = env.PUBLIC_LOOKUPS === 'off' ? null : await lookUpFacts(source, sample, fetcher, log);
  const budget = new TokenBudget(cfg.llm.maxTokensPerRun);
  const calls: object[] = [];
  const complete = deps.llm.complete.bind(deps.llm);
  deps.llm.complete = async (req) => {
    const res = await complete(req);
    calls.push({ model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens });
    return res;
  };
  const folder = resolve('public-results');
  await mkdir(folder, { recursive: true });
  const file = resolve(folder, name + '-' + started.toISOString().replaceAll(':', '-') + '.json');
  const summary = { source: name, url: source.url, started, from: isoDay(window.start), found: collected.items.length, skipped, eligible: eligible.length, sampled: sample.length, lookups };
  console.log(summary, file);
  await writeFile(file, JSON.stringify({ ...summary, status: 'unmapped', sample }, null, 2), { mode: 0o600, flag: 'wx' });
  if (!sample.length) throw new Error('No eligible records');
  const mapped = await mapRecords(source, sample, { ...deps, ...cfg.llm, log }, budget);
  const publicSource = { id: source.id, name, kind: source.kind, stateCode: source.stateCode.trim(), quality: source.quality, windowDays: pub.windowDays };
  const results = mapped.projects.map(p => p.project);
  // Same step as a run: the centre of the city of each project still without coordinates, for the distance rule.
  const centres = env.PUBLIC_LOOKUPS === 'off' ? null : await lookUpCityCentres(results, fetcher, log);
  const payloadId = await new PayloadRepository(ds, log).insert({ results, publicSource, totalRowCount: results.length, rowsReturned: results.length, ...(centres?.centres.some(Boolean) && { cityCentres: centres.centres }) }, 'public', started);
  const transmissionId = createTransmissionId();
  const records = [];
  for (const [i, { record, project }] of mapped.projects.entries()) {
    const cityCentre = centres?.centres[i] ?? undefined;
    const result = await processLead(ds, { project, payloadId, publicSource, transmissionId, ...(cityCentre && { cityCentre }) }, log);
    const lead = await ds.getRepository(LeadEntity).findOneByOrFail({ id: result.leadId });
    const evaluation = await ds.getRepository(RuleEvaluationEntity).findOneByOrFail({ id: lead.ruleDecisionId! });
    const details = await ds.getRepository(RuleEvaluationDetailEntity).find({ where: { evaluationId: evaluation.id }, order: { executionOrder: 'ASC' } });
    records.push({ status: lead.status, reason: evaluation.reason, record, project, cityCentre, lead, evaluation, details });
  }
  const report = { ...summary, cityCentres: centres?.stats ?? null, status: mapped.failures.length ? 'partial' : 'complete', calls, skillHash: deps.skill.hash, records, failures: mapped.failures };
  await writeFile(file, JSON.stringify(report, null, 2) + '\n');
  console.log(calls, records.map(r => [r.status, r.reason]), 'failures', mapped.failures.length);
  if (mapped.failures.length) process.exitCode = 1;
} finally {
  await ds.destroy();
}
