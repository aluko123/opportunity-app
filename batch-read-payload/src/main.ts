// Run-once entry point. Each start = one batch, then exit.
// Scheduling (daily/weekly cron) and manual runs are handled outside the app,
// e.g. by an Azure Container Apps Job. Exit code 0 = success, 1 = failure.
import { runBatch } from './batch.js';
import { ConstructConnectClient } from './ccClient.js';
import { loadConfig, redactConfig } from './config.js';
import type { DataSource } from 'typeorm';
import { createDataSource } from './db.js';
import { createLogger, createTransmissionId, methodLogger } from './logger.js';
import { PayloadRepository } from './payloadRepository.js';

const transmissionId = createTransmissionId();
const rootLog = createLogger().child({ transmissionId });

async function main(): Promise<number> {
  const log = methodLogger(rootLog, 'Main', 'main');
  let ds: DataSource | undefined;
  try {
    const cfg = loadConfig();
    log.info({ ccBaseUrl: cfg.baseUrl, db: cfg.dbMode }, 'Starting batch: one run reads ConstructConnect ProjectLeads and stores the pages');
    log.debug({ config: redactConfig(cfg) }, 'Configuration loaded');
    ds = await createDataSource(cfg, rootLog);
    const repo = new PayloadRepository(ds, rootLog);
    const result = await runBatch(cfg, new ConstructConnectClient(cfg, rootLog), repo, rootLog);

    if (cfg.dbMode === 'memory') {
      const rows = await repo.findAll();
      log.info(
        { rows: rows.map((r) => ({ id: r.id, status: r.status, source: r.source, projects: r.payload.results.length, end: r.batchEndTime })) },
        'In-memory table contents',
      );
    }
    log.info({ pages: result.pages, projects: result.projects }, 'Done: batch completed successfully');
    return 0;
  } catch (err) {
    log.error({ err: err instanceof Error ? { message: err.message, stack: err.stack } : err }, 'Batch failed: run aborted, exiting with code 1');
    return 1;
  } finally {
    if (ds?.isInitialized) await ds.destroy().catch(() => undefined);
  }
}

process.exitCode = await main();
