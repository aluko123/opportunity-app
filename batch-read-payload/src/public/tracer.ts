// One trace per run, a span per source, fetch and Claude call. Spans go to the log now; an exporter (Application Insights)
// is added with the Azure setup. Never put a secret or a full payload in a span.
import { methodLogger, type Logger } from '@opportunity-app/shared';

export interface Tracer {
  /** Runs `fn` inside a span. `set` adds attributes (e.g. token counts) before the span ends. */
  span<T>(name: string, attributes: Record<string, unknown>, fn: (set: (more: Record<string, unknown>) => void) => Promise<T>): Promise<T>;
}

export class LogTracer implements Tracer {
  constructor(private readonly baseLog: Logger) {}

  async span<T>(name: string, attributes: Record<string, unknown>, fn: (set: (more: Record<string, unknown>) => void) => Promise<T>): Promise<T> {
    const log = methodLogger(this.baseLog, 'Trace', name);
    const attrs = { ...attributes };
    const started = Date.now();
    try {
      const out = await fn((more) => Object.assign(attrs, more));
      log.debug({ ...attrs, durationMs: Date.now() - started, span: name }, 'span ended');
      return out;
    } catch (err) {
      log.debug({ ...attrs, durationMs: Date.now() - started, span: name, error: err instanceof Error ? err.message : String(err) }, 'span failed');
      throw err;
    }
  }
}

/** No-op tracer for tests. */
export const noopTracer: Tracer = { span: (_n, _a, fn) => fn(() => undefined) };
