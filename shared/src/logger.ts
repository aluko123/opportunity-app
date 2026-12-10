import { randomUUID } from 'node:crypto';
import { pino, type Logger } from 'pino';

export type { Logger };

/**
 * Root logger for one component (`app` = batch-read-payload, process-lead-function, local-runner).
 * Default level: debug for local and dev, info for prod. LOG_LEVEL overrides.
 */
export function createLogger(app: string, level = process.env.LOG_LEVEL || (process.env.APP_PROFILE === 'prod' ? 'info' : 'debug')): Logger {
  return pino({
    level,
    base: { app, profile: process.env.APP_PROFILE },
    redact: ['apiKey', 'config.apiKey', 'config.databaseUrl', '*.password'],
  });
}

/** One id per batch run (one transmission). Every log line of the run carries it, and so does every lead message. */
export function createTransmissionId(): string {
  return randomUUID();
}

/** Child logger that tags each line with the class and method that wrote it. Inherits transmissionId. */
export function methodLogger(log: Logger, className: string, method: string): Logger {
  return log.child({ class: className, method });
}
