import type { Config } from './config.js';
import { methodLogger, type Logger } from '@opportunity-app/shared';
import type { ProjectLeadsRequest, ProjectLeadsResponse } from './types.js';

const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ConstructConnectClient {
  constructor(
    private readonly cfg: Pick<Config, 'baseUrl' | 'apiKey' | 'maxRetries' | 'requestTimeoutMs'>,
    private readonly baseLog: Logger,
    private readonly retryDelayMs = 1000,
  ) {}

  async getProjectLeads(body: ProjectLeadsRequest): Promise<ProjectLeadsResponse> {
    const log = methodLogger(this.baseLog, 'ConstructConnectClient', 'getProjectLeads');
    const url = `${this.cfg.baseUrl}/ProjectLeads?x-api-key=${encodeURIComponent(this.cfg.apiKey)}`;
    // Never log the url: it carries the API key.
    const safeUrl = `${this.cfg.baseUrl}/ProjectLeads`;

    for (let attempt = 1; ; attempt++) {
      const started = Date.now();
      log.debug({ url: safeUrl, attempt, body }, 'POST /ProjectLeads request: calling ConstructConnect API');
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.cfg.requestTimeoutMs),
        });
        const elapsedMs = Date.now() - started;

        if (res.ok) {
          const json = (await res.json()) as ProjectLeadsResponse;
          if (!json || !Array.isArray(json.results)) {
            throw new Error('Unexpected response shape: "results" array missing');
          }
          log.debug(
            { status: res.status, elapsedMs, totalRowCount: json.totalRowCount, rowsReturned: json.rowsReturned },
            'POST /ProjectLeads response: success',
          );
          return json;
        }

        const text = (await res.text()).slice(0, 500);
        log.warn({ status: res.status, elapsedMs, attempt, responseBody: text }, 'POST /ProjectLeads non-2xx: API returned an error status');
        if (!RETRYABLE.has(res.status) || attempt > this.cfg.maxRetries) {
          throw new Error(`ConstructConnect API returned ${res.status}: ${text}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Non-retryable HTTP errors and shape errors are already final.
        if (msg.startsWith('ConstructConnect API returned') || msg.startsWith('Unexpected response')) throw err;
        log.warn({ attempt, err: msg }, 'POST /ProjectLeads network error: request failed or timed out');
        if (attempt > this.cfg.maxRetries) throw err;
      }
      const delay = this.retryDelayMs * 2 ** (attempt - 1);
      log.info({ attempt, delayMs: delay }, 'Retrying /ProjectLeads after backoff delay');
      await sleep(delay);
    }
  }
}
