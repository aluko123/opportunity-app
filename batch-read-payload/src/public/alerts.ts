// Where an admin alert goes. The interface is fixed; the destinations that need Azure (email, Teams) are added with the Azure setup.
import { appendFile } from 'node:fs/promises';
import { methodLogger, type Logger } from '@opportunity-app/shared';

export interface Alert {
  source: string;
  consecutiveFailures: number;
  message: string;
  at: Date;
}

export interface AlertSink {
  send(alert: Alert): Promise<void>;
}

/** Writes the alert to the log at error level. */
export class ConsoleAlertSink implements AlertSink {
  constructor(private readonly baseLog: Logger) {}
  async send(alert: Alert): Promise<void> {
    methodLogger(this.baseLog, 'AlertSink', 'send').error({ source: alert.source, consecutiveFailures: alert.consecutiveFailures }, `ALERT: ${alert.message}`);
  }
}

/** Appends one JSON line per alert to a file. */
export class FileAlertSink implements AlertSink {
  constructor(
    private readonly path: string,
    private readonly baseLog: Logger,
  ) {}
  async send(alert: Alert): Promise<void> {
    await appendFile(this.path, `${JSON.stringify({ time: alert.at.toISOString(), source: alert.source, consecutive_failures: alert.consecutiveFailures, message: alert.message })}\n`);
    methodLogger(this.baseLog, 'AlertSink', 'send').error({ source: alert.source, consecutiveFailures: alert.consecutiveFailures, file: this.path }, `ALERT written to file: ${alert.message}`);
  }
}

/** ADMIN_ALERT_TARGET: `console` or `file:<path>`. */
export function createAlertSink(target: string, log: Logger): AlertSink {
  if (target === 'console') return new ConsoleAlertSink(log);
  if (target.startsWith('file:') && target.length > 5) return new FileAlertSink(target.slice(5), log);
  throw new Error(`ADMIN_ALERT_TARGET must be "console" or "file:<path>", got "${target}" (email and Teams alerts come with the Azure setup)`);
}
