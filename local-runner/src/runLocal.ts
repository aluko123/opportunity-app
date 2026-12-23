// Local only: runs batch-read-payload and processLead in ONE process, so they share the in-memory database.
// batch-read-payload reads the mock API, stores payloads, validates and publishes to the in-memory queue;
// the queue calls processLead (the same code the Azure Function runs), retries, and dead-letters.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  PayloadEntity,
  InMemoryQueue,
  LeadEntity,
  RuleEvaluationDetailEntity,
  RuleEvaluationEntity,
  createDataSource,
  createLogger,
  createTransmissionId,
  methodLogger,
  positiveInt,
} from '@opportunity-app/shared';
import { EnvSecretProvider, PayloadRepository, createPublicDeps, loadConfig, redactConfig, runJob, type JobResult } from 'batch-read-payload';
import { processLead } from 'process-lead-function';
import type { DataSource } from 'typeorm';
import { mockFactsFor } from '../mock/mock-data.js';
import { createFixtureTransport } from '../mock/publicFixtures.js';

/** Local-only rules data: office coordinates and the mock category mapping. */
export const MOCK_RULES_SEED_PATH = fileURLToPath(new URL('../mock/mock-rules-seed.sql', import.meta.url));

export interface LocalRunResult {
  job: JobResult;
  delivered: number;
  deadLettered: number;
  leads: number;
  /** Lead count per status (Stop, Early, Research, Send). */
  leadStatuses: Record<string, number>;
  /** Lead count per source ('cc' or 'public'). */
  leadSources: Record<string, number>;
  evaluations: number;
  evaluationDetails: number;
  exitCode: 0 | 1;
}

/** Writes the payloads and leads of the in-memory database to a JSON file (the database itself disappears when the run ends). */
async function dumpTo(path: string, db: DataSource): Promise<void> {
  const payloads = await db.getRepository(PayloadEntity).find({ order: { creationDate: 'ASC' } });
  const leads = await db.getRepository(LeadEntity).find({ order: { id: 'ASC' } });
  await writeFile(path, JSON.stringify({ generatedAt: new Date().toISOString(), payloads, leads }, null, 2));
}

export async function runLocal(env: NodeJS.ProcessEnv = process.env, logLevel?: string, dump?: string): Promise<LocalRunResult> {
  const transmissionId = createTransmissionId();
  const rootLog = createLogger('local-runner', logLevel).child({ transmissionId });
  const log = methodLogger(rootLog, 'LocalRunner', 'runLocal');
  let ds: DataSource | undefined;
  try {
    // Expand projectRoles so the engine can find the owner (s3_key_fact_owner_filled).
    const cfg = loadConfig({ ...env, CC_EXPAND: env.CC_EXPAND ?? 'projectRoles' });
    if (cfg.profile !== 'local') throw new Error(`local-runner only runs with APP_PROFILE=local (got ${cfg.profile})`);
    const maxDeliveryCount = positiveInt(env, 'LOCAL_MAX_DELIVERY_COUNT', 10);
    log.info(
      { ccBaseUrl: cfg.baseUrl, db: cfg.dbMode, queue: cfg.serviceBusQueue, maxDeliveryCount },
      'Starting local run: batch-read-payload and processLead in one process (mock API, in-memory DB and queue)',
    );
    log.debug({ config: redactConfig(cfg) }, 'Configuration loaded');

    const db = await createDataSource(cfg, rootLog, { extraSqlFiles: [MOCK_RULES_SEED_PATH] });
    ds = db;
    const queue = new InMemoryQueue(cfg.profile, (body) => processLead(db, body, rootLog, { facts: (project) => mockFactsFor(project.ccpiProjectId) }), rootLog, maxDeliveryCount);
    // Public sources: fixture files with the in-memory database; the real sites with LOCAL_DB=postgres (unless PUBLIC_SOURCES_MODE=fixture).
    const transport = cfg.publicSources.mode === 'fixture' ? await createFixtureTransport(db) : undefined;
    const secrets = new EnvSecretProvider(env);
    const publicFixtures = env.LOCAL_PUBLIC_FIXTURES === '1';
    const job = await runJob(cfg, db, queue, rootLog, transmissionId, {
      skipConstructConnect: publicFixtures,
      publicDeps: () => createPublicDeps(cfg, secrets, rootLog, { transport }),
    });

    await queue.drain();
    log.info(
      { delivered: queue.delivered, deadLettered: queue.deadLetters.length },
      'In-memory queue drained: every message was processed by processLead or dead-lettered',
    );
    for (const d of queue.deadLetters) {
      log.error(
        { messageId: d.messageId, ccpiProjectId: d.body.project.ccpiProjectId, deliveryCount: d.deliveryCount, reason: d.reason },
        'Dead-lettered message: processLead failed on every delivery',
      );
    }

    if (dump) {
      await dumpTo(dump, db);
      log.info({ file: dump }, 'In-memory payloads and leads written to the dump file');
    }
    const rows = await new PayloadRepository(db, rootLog).findAll();
    log.info(
      { rows: rows.map((r) => ({ id: r.id, status: r.status, source: r.source, projects: r.payload.results.length, end: r.batchEndTime })) },
      'In-memory payload table contents',
    );
    const leadRows = await db.getRepository(LeadEntity).find({ select: { status: true, source: true } });
    const leads = leadRows.length;
    const leadStatuses: Record<string, number> = {};
    const leadSources: Record<string, number> = {};
    for (const l of leadRows) {
      leadStatuses[l.status] = (leadStatuses[l.status] ?? 0) + 1;
      leadSources[l.source] = (leadSources[l.source] ?? 0) + 1;
    }
    const evaluations = await db.getRepository(RuleEvaluationEntity).count();
    const evaluationDetails = await db.getRepository(RuleEvaluationDetailEntity).count();
    log.info({ leads, leadSources, leadStatuses, evaluations, evaluationDetails }, 'Lead table and rules audit: lead count per source and status, evaluations and rule rows stored');

    const fixtureError = publicFixtures && (!job.publicRun?.sources.length || job.publicRun.sources.some((s) => s.status === 'failed'));
    if (fixtureError) log.error('No public sources matched or a public source failed. Check source names, enabled states and source logs.');
    const exitCode = job.exitCode === 0 && queue.deadLetters.length === 0 && !fixtureError ? 0 : 1;
    if (exitCode === 0) log.info({ pages: job.batch.pages, projects: job.batch.projects, leads }, 'Done: local run completed successfully');
    else log.error({ payloadsWithErrors: job.withErrors.length, deadLettered: queue.deadLetters.length }, 'Done with errors: exiting with code 1');
    return { job, delivered: queue.delivered, deadLettered: queue.deadLetters.length, leads, leadStatuses, leadSources, evaluations, evaluationDetails, exitCode };
  } finally {
    if (ds?.isInitialized) await ds.destroy().catch(() => undefined);
  }
}
