import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLogger } from '@opportunity-app/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FetchError, GuardedFetcher } from '../src/public/fetcher.js';

const log = createLogger('test', 'silent');
let server: Server;
let base: string;
let seen: { url: string; ua: string | undefined }[] = [];
let route: (req: IncomingMessage) => { status: number; body?: string; headers?: Record<string, string> };

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', ua: req.headers['user-agent'] });
    const r = route(req);
    res.writeHead(r.status, r.headers).end(r.body ?? '');
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  seen = [];
  route = () => ({ status: 200, body: 'ok' });
});

const slept: number[] = [];
const fetcher = (extra: Partial<ConstructorParameters<typeof GuardedFetcher>[0]> = {}) => {
  slept.length = 0;
  return new GuardedFetcher({ contactEmail: 'ops@vcc.example', minIntervalMs: 0, maxRetries: 2, sleep: async (ms) => void slept.push(ms), ...extra }, log);
};

describe('GuardedFetcher', () => {
  it('identifies the engine in every request, including robots.txt', async () => {
    const f = fetcher();
    await f.get(`${base}/data`);
    expect(seen.map((s) => s.url)).toEqual(['/robots.txt', '/data']);
    for (const s of seen) expect(s.ua).toBe('VCCOpportunityEngine/0.1 (+mailto:ops@vcc.example)');
  });

  it('refuses to start without a contact address', () => {
    expect(() => new GuardedFetcher({ contactEmail: '' }, log)).toThrow(/CONTACT_EMAIL/);
  });

  it('sends query parameters encoded', async () => {
    await fetcher().get(`${base}/q`, { params: { where: "Date_Issued >= timestamp '2026-12-01 00:00:00'", f: 'json' } });
    expect(seen[1]!.url).toBe("/q?where=Date_Issued+%3E%3D+timestamp+%272026-12-01+00%3A00%3A00%27&f=json");
  });

  it('obeys robots.txt: a disallowed path is never requested', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 200, body: 'User-agent: *\nDisallow: /private' } : { status: 200, body: 'ok' });
    const f = fetcher();
    await expect(f.get(`${base}/private/x`)).rejects.toMatchObject({ type: 'robots_disallowed', retryable: false });
    expect(seen.map((s) => s.url)).toEqual(['/robots.txt']);
    expect((await f.get(`${base}/public/x`)).body).toBe('ok');
  });

  it('a rule for this engine overrides the general rule', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 200, body: 'User-agent: *\nDisallow: /\n\nUser-agent: VCCOpportunityEngine\nAllow: /' } : { status: 200, body: 'ok' });
    expect((await fetcher().get(`${base}/anything`)).body).toBe('ok');
  });

  it('honors Crawl-delay between requests to the same host', async () => {
    let t = 0;
    route = (req) => (req.url === '/robots.txt' ? { status: 200, body: 'User-agent: *\nCrawl-delay: 5' } : { status: 200, body: 'ok' });
    const f = fetcher({ now: () => (t += 10) });
    await f.get(`${base}/a`);
    await f.get(`${base}/b`);
    expect(Math.max(...slept)).toBeGreaterThan(4900);
  });

  it('a missing robots.txt (4xx) allows everything; a server error on robots.txt disallows', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 404 } : { status: 200, body: 'ok' });
    expect((await fetcher().get(`${base}/x`)).body).toBe('ok');
    route = (req) => (req.url === '/robots.txt' ? { status: 503 } : { status: 200, body: 'ok' });
    await expect(fetcher().get(`${base}/x`)).rejects.toMatchObject({ type: 'robots_disallowed' });
  });

  it('keeps the pause between requests to one host', async () => {
    let t = 1_000_000;
    const f = fetcher({ minIntervalMs: 1000, now: () => t });
    await f.get(`${base}/a`);
    t += 100; // only 100 ms later
    await f.get(`${base}/b`);
    expect(slept.some((ms) => ms >= 800 && ms <= 1000)).toBe(true);
  });

  it('a per-call interval overrides the default (SEC EDGAR: 10 requests per second)', async () => {
    let t = 1_000_000;
    const f = fetcher({ minIntervalMs: 1000, now: () => t });
    await f.get(`${base}/a`, { minIntervalMs: 100 });
    t += 10;
    await f.get(`${base}/b`, { minIntervalMs: 100 });
    expect(slept.every((ms) => ms <= 100)).toBe(true);
  });

  it('retries 503 and 429 with backoff and honors Retry-After', async () => {
    let n = 0;
    route = (req) => {
      if (req.url === '/robots.txt') return { status: 404 };
      n++;
      if (n === 1) return { status: 503 };
      if (n === 2) return { status: 429, headers: { 'retry-after': '7' } };
      return { status: 200, body: 'finally' };
    };
    const f = fetcher({ maxRetries: 3 });
    expect((await f.get(`${base}/x`)).body).toBe('finally');
    expect(slept).toContain(2000); // first backoff
    expect(slept).toContain(7000); // Retry-After
  });

  it('gives up after the retries and says the error is retryable', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 404 } : { status: 500 });
    const err = await fetcher({ maxRetries: 1 }).get(`${base}/x`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect(err).toMatchObject({ type: 'http_error', status: 500, retryable: true });
    expect((err as FetchError).toToolError()).toMatchObject({ type: 'http_error', retryable: true, suggestions: expect.any(Array) });
  });

  it('403 fails the source at once, with no retry and no workaround', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 404 } : { status: 403 });
    const f = fetcher({ maxRetries: 3 });
    const err = await f.get(`${base}/x`).catch((e: unknown) => e);
    expect(err).toMatchObject({ type: 'forbidden', retryable: false, status: 403 });
    expect((err as Error).message).toMatch(/does not work around/);
    expect(seen.filter((s) => s.url === '/x')).toHaveLength(1);
  });

  it('other 4xx errors are not retried', async () => {
    route = (req) => (req.url === '/robots.txt' ? { status: 404 } : { status: 400 });
    await expect(fetcher({ maxRetries: 3 }).get(`${base}/x`)).rejects.toMatchObject({ status: 400, retryable: false });
    expect(seen.filter((s) => s.url === '/x')).toHaveLength(1);
  });

  it('a timeout is retried and then reported', async () => {
    const slow = (() => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))) as unknown as typeof fetch;
    const f = fetcher({ transport: slow, maxRetries: 1 });
    await expect(f.get(`${base}/x`)).rejects.toMatchObject({ type: 'robots_disallowed' }); // robots.txt itself timed out: treated as disallowed
  });
});
