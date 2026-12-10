import { methodLogger, type Logger, type Publisher } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { runBatch, type BatchResult } from './batch.js';
import { ConstructConnectClient } from './ccClient.js';
import type { Config } from './config.js';
import { PayloadRepository } from './payloadRepository.js';
import { publishPayloads, type PublishResult } from './publish.js';

export interface JobResult {
  batch: BatchResult;
  published: PublishResult;
  /** Payloads that ended Failed or PartiallyFailed. */
  withErrors: PublishResult['payloads'];
  exitCode: 0 | 1;
}

/**
 * One batch-read-payload run:
 *   1. read /ProjectLeads pages into `payload` (status Created)
 *   2. validate and publish one message per project (skip: no ccpiProjectId, or lead already exists)
 * The publisher is Service Bus in dev / prod, or the in-memory queue supplied by local-runner.
 */
export async function runJob(
  cfg: Config,
  ds: DataSource,
  publisher: Publisher,
  baseLog: Logger,
  transmissionId?: string,
): Promise<JobResult> {
  const log = methodLogger(baseLog, 'Job', 'runJob');
  const repo = new PayloadRepository(ds, baseLog);
  const batch = await runBatch(cfg, new ConstructConnectClient(cfg, baseLog), repo, baseLog);
  const published = await publishPayloads(cfg, ds, repo, publisher, baseLog, transmissionId);

  const withErrors = published.payloads.filter((p) => p.status !== 'Published');
  if (withErrors.length > 0) {
    log.error(
      { pages: batch.pages, projects: batch.projects, payloads: withErrors.map((p) => ({ id: p.payloadId, status: p.status, failed: p.failed })) },
      'Job finished with errors: some payloads were not fully published',
    );
  } else {
    log.info({ pages: batch.pages, projects: batch.projects, payloadsPublished: published.payloads.length }, 'Job finished: all payloads published');
  }
  return { batch, published, withErrors, exitCode: withErrors.length ? 1 : 0 };
}
