import { methodLogger, type Logger, type Publisher } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { runBatch, type BatchResult } from './batch.js';
import { ConstructConnectClient } from './ccClient.js';
import type { Config } from './config.js';
import { PayloadRepository } from './payloadRepository.js';
import type { PublicDeps } from './public/deps.js';
import { runPublicSources, type PublicRunResult } from './public/runPublic.js';
import { publishPayloads, type PublishResult } from './publish.js';
import { loadTerritory, type Territory } from './territory.js';

export interface RunJobOptions {
  /** Skip ConstructConnect collection for isolated public fixture runs. */
  skipConstructConnect?: boolean;
  /**
   * Builds what the public sources need (Claude, the skill file, the schema). Called only when a state is enabled for public
   * sources, so a missing key fails the run with a clear message and a ConstructConnect-only run needs none of it.
   */
  publicDeps?: () => Promise<PublicDeps>;
}

export interface JobResult {
  territory: Territory;
  /** ConstructConnect pages stored; zeros when no state is enabled for ConstructConnect. */
  batch: BatchResult;
  /** null when no state is enabled for public sources, or they are not configured. */
  publicRun: PublicRunResult | null;
  published: PublishResult;
  /** Payloads that ended Failed or PartiallyFailed. */
  withErrors: PublishResult['payloads'];
  exitCode: 0 | 1;
}

/**
 * One batch-read-payload run:
 *   1. territory_state decides what is called: 'cc' ConstructConnect, 'public' the public sources, 'cc,public' both.
 *      A state that is not enabled is never called.
 *   2. ConstructConnect first: /ProjectLeads once for all its enabled states ("stateAbbr": ["MO","AR","TN"]), pages stored in `payload`.
 *   3. then the public sources of the enabled states: records mapped to the same project JSON by Claude, stored in `payload` (source 'public').
 *   4. validate and publish one message per project (processLead stores or updates the lead).
 * The publisher is Service Bus in dev / prod, or the in-memory queue supplied by local-runner.
 * A failing public source is counted and alerted, but does not fail the job: the exit code is 1 only when a payload is not fully published.
 */
export async function runJob(
  cfg: Config,
  ds: DataSource,
  publisher: Publisher,
  baseLog: Logger,
  transmissionId?: string,
  options: RunJobOptions = {},
): Promise<JobResult> {
  const log = methodLogger(baseLog, 'Job', 'runJob');
  const repo = new PayloadRepository(ds, baseLog);
  const territory = await loadTerritory(ds, baseLog, cfg.onlyStates);

  if (options.skipConstructConnect) territory.ccStates = [];
  let batch: BatchResult;
  if (territory.ccStates.length > 0) {
    batch = await runBatch(cfg, new ConstructConnectClient(cfg, baseLog), repo, baseLog, territory.ccStates);
  } else {
    if (options.skipConstructConnect) log.info('Skipping ConstructConnect for public fixtures');
    else log.warn('No state is enabled for ConstructConnect: it is not called');
    const now = new Date();
    batch = { pages: 0, projects: 0, payloadIds: [], batchStart: now, batchEnd: now };
  }

  let publicRun: PublicRunResult | null = null;
  if (territory.publicStates.length > 0) {
    if (!options.publicDeps) {
      log.warn({ states: territory.publicStates }, 'States are enabled for public sources, but they are not configured in this run: the public sources are skipped');
    } else {
      publicRun = await runPublicSources(
        { cfg, ds, deps: await options.publicDeps(), payloads: repo, publicStates: territory.publicStates, transmissionId: transmissionId ?? 'no-transmission-id' },
        baseLog,
      );
    }
  } else {
    log.info('No state is enabled for public sources: they are not called');
  }

  const published = await publishPayloads(cfg, ds, repo, publisher, baseLog, transmissionId);
  const withErrors = published.payloads.filter((p) => p.status !== 'Published');
  const summary = {
    ccPages: batch.pages, ccProjects: batch.projects, publicSources: publicRun?.sources.length ?? 0, publicPayloads: publicRun?.payloadIds.length ?? 0,
    payloadsPublished: published.payloads.length - withErrors.length,
  };
  if (withErrors.length > 0) {
    log.error({ ...summary, payloads: withErrors.map((p) => ({ id: p.payloadId, status: p.status, failed: p.failed })) }, 'Job finished with errors: some payloads were not fully published');
  } else {
    log.info(summary, 'Job finished: all payloads published');
  }
  return { territory, batch, publicRun, published, withErrors, exitCode: withErrors.length ? 1 : 0 };
}
