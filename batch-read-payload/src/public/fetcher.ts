// The only way the engine reads a public site (the VCC SOW rules):
//   - obey robots.txt per host, including Crawl-delay; no robots.txt (4xx) = allowed; a server error on robots.txt = disallowed
//   - per-host pause between requests
//   - identify the engine in every request: User-Agent VCCOpportunityEngine/0.1 (+mailto:<contact>); never pretend to be a browser
//   - retry 429 and 5xx with backoff and Retry-After; every request has a timeout
//   - 403, or terms that forbid automated access: fail the source with a clear message; never work around it
import robotsParser from 'robots-parser';
import { methodLogger, type Logger } from '@opportunity-app/shared';

export const ENGINE_NAME = 'VCCOpportunityEngine';
export const ENGINE_VERSION = '0.1';

export type FetchErrorType = 'robots_disallowed' | 'forbidden' | 'http_error' | 'network' | 'timeout';

/** Errors are returned to the model (and logged) as { type, message, retryable, suggestions }. */
export class FetchError extends Error {
  constructor(
    readonly type: FetchErrorType,
    message: string,
    readonly retryable: boolean,
    readonly suggestions: string[],
    readonly status?: number,
  ) {
    super(message);
  }
  toToolError() {
    return { type: this.type, message: this.message, retryable: this.retryable, suggestions: this.suggestions };
  }
}

export interface FetcherOptions {
  contactEmail: string;
  /** fetch-compatible function; local runs pass a fixture transport. */
  transport?: typeof fetch;
  /** Pause between two requests to one host (default 1 second). */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface GetOptions {
  params?: Record<string, string | number>;
  /** Overrides the default pause for this call (SEC EDGAR allows 10 requests per second). */
  minIntervalMs?: number;
  accept?: string;
}

export interface GetResult {
  status: number;
  body: string;
  headers: Headers;
}

type Robots = ReturnType<typeof robotsParser> | 'allow_all' | 'disallow_all';

export class GuardedFetcher {
  readonly userAgent: string;
  requestCount = 0;
  private readonly transport: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly robots = new Map<string, Robots>();
  private readonly lastHit = new Map<string, number>();
  private readonly log: Logger;

  constructor(opts: FetcherOptions, baseLog: Logger) {
    if (!opts.contactEmail) throw new Error('CONTACT_EMAIL is required: every request must identify the engine with a contact address');
    this.userAgent = `${ENGINE_NAME}/${ENGINE_VERSION} (+mailto:${opts.contactEmail})`;
    this.transport = opts.transport ?? fetch;
    this.minIntervalMs = opts.minIntervalMs ?? 1000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 2;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.log = methodLogger(baseLog, 'GuardedFetcher', 'get');
  }

  private async robotsFor(url: URL): Promise<Robots> {
    const cached = this.robots.get(url.origin);
    if (cached) return cached;
    let result: Robots;
    try {
      await this.throttle(url, 0);
      this.requestCount++;
      const res = await this.transport(`${url.origin}/robots.txt`, {
        headers: { 'user-agent': this.userAgent, accept: 'text/plain' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.ok) result = robotsParser(`${url.origin}/robots.txt`, await res.text());
      else if (res.status >= 400 && res.status < 500) result = 'allow_all'; // RFC 9309: no robots file = no restrictions
      else result = 'disallow_all'; // server error: assume disallowed
    } catch {
      result = 'disallow_all';
    }
    this.log.debug({ origin: url.origin, robots: typeof result === 'string' ? result : 'parsed' }, 'robots.txt loaded');
    this.robots.set(url.origin, result);
    return result;
  }

  private async throttle(url: URL, wantMs: number | undefined, crawlDelayS?: number): Promise<void> {
    const wait = Math.max(wantMs ?? this.minIntervalMs, (crawlDelayS ?? 0) * 1000);
    const elapsed = this.now() - (this.lastHit.get(url.host) ?? 0);
    if (elapsed < wait) await this.sleep(wait - elapsed);
    this.lastHit.set(url.host, this.now());
  }

  async get(rawUrl: string, opts: GetOptions = {}): Promise<GetResult> {
    const url = new URL(rawUrl);
    for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, String(v));
    const safeUrl = `${url.origin}${url.pathname}`; // query strings can carry search terms: never logged

    const robots = await this.robotsFor(url);
    let crawlDelay: number | undefined;
    if (robots === 'disallow_all') {
      throw new FetchError('robots_disallowed', `robots.txt of ${url.host} could not be read, so ${safeUrl} is treated as disallowed`, false, ['Check the site by hand', 'Try again on the next run']);
    }
    if (robots !== 'allow_all') {
      if (robots.isAllowed(url.toString(), ENGINE_NAME) === false) {
        throw new FetchError('robots_disallowed', `robots.txt of ${url.host} disallows ${safeUrl}`, false, ['Use another source or an official API for this data', 'Ask the site owner for access']);
      }
      crawlDelay = robots.getCrawlDelay(ENGINE_NAME);
    }

    let lastError: FetchError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.throttle(url, opts.minIntervalMs, crawlDelay);
      this.requestCount++;
      const started = this.now();
      try {
        const res = await this.transport(url.toString(), {
          headers: { 'user-agent': this.userAgent, accept: opts.accept ?? '*/*' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        this.log.debug({ url: safeUrl, status: res.status, attempt, elapsedMs: this.now() - started }, 'Request answered');
        if (res.ok) return { status: res.status, body: await res.text(), headers: res.headers };
        if (res.status === 403) {
          throw new FetchError('forbidden', `HTTP 403 from ${url.host}: the site refuses automated access. Its terms of use may forbid it; the engine does not work around this`, false, ['Review the site terms of use', 'Request access or use an official feed'], 403);
        }
        const retryable = res.status === 429 || (res.status >= 500 && res.status <= 504);
        lastError = new FetchError('http_error', `HTTP ${res.status} for ${safeUrl}`, retryable, retryable ? ['Retry later'] : ['Check the source URL and parameters'], res.status);
        if (!retryable || attempt === this.maxRetries) throw lastError;
        const retryAfter = Number(res.headers.get('retry-after'));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 2 ** (attempt + 1) * 1000);
      } catch (err) {
        if (err instanceof FetchError) {
          if (!err.retryable || attempt === this.maxRetries) throw err;
          continue;
        }
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        lastError = new FetchError(timedOut ? 'timeout' : 'network', `${timedOut ? 'Timeout' : 'Network error'} for ${safeUrl}: ${err instanceof Error ? err.message : String(err)}`, true, ['Retry later']);
        if (attempt === this.maxRetries) throw lastError;
        await this.sleep(2 ** (attempt + 1) * 1000);
      }
    }
    throw lastError ?? new FetchError('network', `No response from ${safeUrl}`, true, []);
  }
}
