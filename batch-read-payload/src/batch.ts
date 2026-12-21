import type { ConstructConnectClient } from './ccClient.js';
import type { Config } from './config.js';
import { methodLogger, type Logger } from '@opportunity-app/shared';
import type { PayloadRepository } from './payloadRepository.js';
import type { ProjectLeadsRequest } from './types.js';

export interface BatchResult {
  pages: number;
  projects: number;
  payloadIds: number[];
  batchStart: Date;
  batchEnd: Date;
}

type BatchConfig = Pick<Config, 'pageSize' | 'maxPages' | 'updatedAfter' | 'expand' | 'filters' | 'source'>;

/** Pages through /ProjectLeads and stores each page response as one payload row. */
export async function runBatch(
  cfg: BatchConfig,
  client: ConstructConnectClient,
  repo: PayloadRepository,
  baseLog: Logger,
  /** Enabled ConstructConnect states, asked for in one call ("stateAbbr": ["MO","AR","TN"]). Omitted = no state filter. */
  states?: string[],
): Promise<BatchResult> {
  const log = methodLogger(baseLog, 'Batch', 'runBatch');
  const batchStart = new Date();
  const payloadIds: number[] = [];
  let projects = 0;
  let page = 1;
  if (states && states.length > 0 && cfg.filters && 'stateAbbr' in cfg.filters) {
    log.warn({ configured: cfg.filters.stateAbbr, states }, 'CC_FILTERS has a stateAbbr: ignored, the enabled states in territory_state are used');
  }
  const filters = states && states.length > 0 ? { ...cfg.filters, stateAbbr: states } : cfg.filters;
  log.info({ batchStart: batchStart.toISOString(), pageSize: cfg.pageSize, maxPages: cfg.maxPages, states: states ?? 'all' }, 'Batch started: reading ProjectLeads page by page');

  for (; page <= cfg.maxPages; page++) {
    const body: ProjectLeadsRequest = {
      page_number: page,
      page_size: cfg.pageSize,
      sortDir: 'desc',
      ...(cfg.updatedAfter && { updatedAfter: cfg.updatedAfter }),
      ...(cfg.expand && { $expand: cfg.expand }),
      ...(filters && { filters }),
    };
    const res = await client.getProjectLeads(body);
    if (res.results.length === 0) {
      log.info({ page }, 'Empty page returned: no more projects, stopping');
      break;
    }
    const id = await repo.insert(res, cfg.source, batchStart);
    payloadIds.push(id);
    projects += res.results.length;
    log.info({ page, payloadId: id, rows: res.results.length, fetched: projects, total: res.totalRowCount }, 'Page stored: API response saved as one payload row');
    if (projects >= res.totalRowCount) break;
    if (page === cfg.maxPages) log.warn({ maxPages: cfg.maxPages, fetched: projects, total: res.totalRowCount }, 'CC_MAX_PAGES reached before all rows were read: result is partial');
  }

  const batchEnd = new Date();
  const updated = await repo.markBatchEnd(batchStart, batchEnd);
  log.info({ pages: payloadIds.length, projects, rowsClosed: updated, durationMs: batchEnd.getTime() - batchStart.getTime() }, 'Batch finished: payload rows closed with batch end time');
  return { pages: payloadIds.length, projects, payloadIds, batchStart, batchEnd };
}
