// Container entry point (dev / prod). Each start = one run, then exit.
// Scheduling (daily/weekly cron) and manual runs are handled outside the app,
// e.g. by an Azure Container Apps Job. Exit code 0 = success, 1 = failure.
// The local profile runs from local-runner instead: `npm run local` in opportunity-app.
import { createDataSource, createLogger, createTransmissionId, methodLogger, type Publisher } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { envFromArgs } from './cli.js';
import { loadConfig, redactConfig } from './config.js';
import { runJob } from './job.js';
import { createPublicDeps } from './public/deps.js';
import { EnvSecretProvider } from './public/secrets.js';
import { ServiceBusPublisher } from './messaging/serviceBusPublisher.js';

const transmissionId = createTransmissionId();
const rootLog = createLogger('batch-read-payload').child({ transmissionId });

async function main(): Promise<number> {
  const log = methodLogger(rootLog, 'Main', 'main');
  let ds: DataSource | undefined;
  let publisher: Publisher | undefined;
  try {
    const cfg = loadConfig(envFromArgs(process.argv.slice(2)));
    if (cfg.profile === 'local') {
      throw new Error('APP_PROFILE=local runs through local-runner (mock API, in-memory DB and queue): run `npm run local` in opportunity-app');
    }
    log.info(
      { ccBaseUrl: cfg.baseUrl, db: cfg.dbMode, queue: cfg.queueMode },
      'Starting batch: one run reads ConstructConnect and the public sources of the enabled states, stores the payloads and publishes one message per project',
    );
    log.debug({ config: redactConfig(cfg) }, 'Configuration loaded');
    ds = await createDataSource(cfg, rootLog);
    publisher = await ServiceBusPublisher.create(cfg.serviceBusNamespace!, cfg.serviceBusQueue, rootLog);
    const secrets = new EnvSecretProvider();
    const result = await runJob(cfg, ds, publisher, rootLog, transmissionId, { publicDeps: () => createPublicDeps(cfg, secrets, rootLog) });
    if (result.exitCode === 0) log.info('Done: batch completed successfully');
    else log.error('Done with errors: some payloads were not fully published, exiting with code 1');
    return result.exitCode;
  } catch (err) {
    log.error({ err: err instanceof Error ? { message: err.message, stack: err.stack } : err }, 'Batch failed: run aborted, exiting with code 1');
    return 1;
  } finally {
    await publisher?.close().catch((e: unknown) => log.warn({ err: String(e) }, 'Publisher close failed: continuing shutdown'));
    if (ds?.isInitialized) await ds.destroy().catch(() => undefined);
  }
}

process.exitCode = await main();
