// Local only: runs batch-read-payload and processLead in ONE process, so they share the in-memory database.
// batch-read-payload reads the mock API, stores payloads, validates and publishes to the in-memory queue;
// the queue calls processLead (the same code the Azure Function runs), retries, and dead-letters.
import {
  InMemoryQueue,
  LeadEntity,
  createDataSource,
  createLogger,
  createTransmissionId,
  methodLogger,
  positiveInt,
} from '@opportunity-app/shared';
import { PayloadRepository, loadConfig, redactConfig, runJob, type JobResult } from 'batch-read-payload';
import { processLead } from 'process-lead-function';
import type { DataSource } from 'typeorm';

export interface LocalRunResult {
  job: JobResult;
  delivered: number;
  deadLettered: number;
  leads: number;
  exitCode: 0 | 1;
}

export async function runLocal(env: NodeJS.ProcessEnv = process.env, logLevel?: string): Promise<LocalRunResult> {
  const transmissionId = createTransmissionId();
  const rootLog = createLogger('local-runner', logLevel).child({ transmissionId });
  const log = methodLogger(rootLog, 'LocalRunner', 'runLocal');
  let ds: DataSource | undefined;
  try {
    const cfg = loadConfig(env);
    if (cfg.profile !== 'local') throw new Error(`local-runner only runs with APP_PROFILE=local (got ${cfg.profile})`);
    const maxDeliveryCount = positiveInt(env, 'LOCAL_MAX_DELIVERY_COUNT', 10);
    log.info(
      { ccBaseUrl: cfg.baseUrl, db: cfg.dbMode, queue: cfg.serviceBusQueue, maxDeliveryCount },
      'Starting local run: batch-read-payload and processLead in one process (mock API, in-memory DB and queue)',
    );
    log.debug({ config: redactConfig(cfg) }, 'Configuration loaded');

    const db = await createDataSource(cfg, rootLog);
    ds = db;
    const queue = new InMemoryQueue(cfg.profile, (body) => processLead(db, body, rootLog), rootLog, maxDeliveryCount);
    const job = await runJob(cfg, db, queue, rootLog, transmissionId);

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

    const rows = await new PayloadRepository(db, rootLog).findAll();
    log.info(
      { rows: rows.map((r) => ({ id: r.id, status: r.status, source: r.source, projects: r.payload.results.length, end: r.batchEndTime })) },
      'In-memory payload table contents',
    );
    const leads = await db.getRepository(LeadEntity).count();
    log.info({ leads }, 'In-memory lead table row count');

    const exitCode = job.exitCode === 0 && queue.deadLetters.length === 0 ? 0 : 1;
    if (exitCode === 0) log.info({ pages: job.batch.pages, projects: job.batch.projects, leads }, 'Done: local run completed successfully');
    else log.error({ payloadsWithErrors: job.withErrors.length, deadLettered: queue.deadLetters.length }, 'Done with errors: exiting with code 1');
    return { job, delivered: queue.delivered, deadLettered: queue.deadLetters.length, leads, exitCode };
  } finally {
    if (ds?.isInitialized) await ds.destroy().catch(() => undefined);
  }
}
