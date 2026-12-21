import { randomUUID } from 'node:crypto';
import { pino, type Logger } from 'pino';

export type { Logger };

/**
 * Root logger for one component (`app` = batch-read-payload, process-lead-function, local-runner).
 * Default level: debug for local and dev, info for prod. LOG_LEVEL overrides.
 */
export function createLogger(
  app: string,
  level = process.env.LOG_LEVEL || (process.env.APP_PROFILE === 'prod' ? 'info' : 'debug'),
  out: { write(line: string): unknown } = process.stdout,
): Logger {
  return pino(
    {
      level,
      base: { app, profile: process.env.APP_PROFILE },
      redact: ['apiKey', 'config.apiKey', 'config.anthropicApiKey', 'config.databaseUrl', '*.password', '*.apiKey', '*.anthropicApiKey'],
    },
    // Safety net: an Anthropic key is removed from every log line, wherever it came from.
    { write: (line: string) => out.write(line.replace(SECRET_PATTERN, 'sk-ant-***')) },
  );
}

const SECRET_PATTERN = /sk-ant-[A-Za-z0-9_-]{6,}/g;

/** One id per batch run (one transmission). Every log line of the run carries it, and so does every lead message. */
export function createTransmissionId(): string {
  return randomUUID();
}

/** Child logger that tags each line with the class and method that wrote it. Inherits transmissionId. */
export function methodLogger(log: Logger, className: string, method: string): Logger {
  return log.child({ class: className, method });
}
