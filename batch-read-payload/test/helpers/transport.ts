import type { PublicSource } from '@opportunity-app/shared';
import { createLogger } from '@opportunity-app/shared';
import { GuardedFetcher } from '../../src/public/fetcher.js';
import type { CollectContext } from '../../src/public/records.js';

export const log = createLogger('test', 'silent');
type Answer = string | { status?: number; body?: string; headers?: Record<string, string> };

/** A fetch that answers from a function of the URL (no network). robots.txt is a 404 unless the function answers it. */
export function fakeTransport(answer: (url: URL) => Answer | undefined, calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    calls.push(url.pathname + url.search);
    const a = answer(url) ?? (url.pathname === '/robots.txt' ? { status: 404 } : { status: 404 });
    const r = typeof a === 'string' ? { status: 200, body: a } : a;
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
}

export const fetcherFor = (transport: typeof fetch) =>
  new GuardedFetcher({ contactEmail: 'ops@vcc.example', transport, minIntervalMs: 0, maxRetries: 0, sleep: async () => undefined }, log);

export const ctx = (transport: typeof fetch, extra: Partial<CollectContext> = {}): CollectContext => ({
  fetcher: fetcherFor(transport),
  window: { start: new Date('2026-12-09T00:00:00Z'), end: new Date('2026-12-19T00:00:00Z') },
  knownIds: new Set(),
  log,
  ...extra,
});

export const source = (over: Partial<PublicSource> & { config: Record<string, unknown> }): PublicSource => ({
  id: 1, name: 'test_source', sourceType: 'Building permits and plan review', stateCode: 'TN', area: null, kind: 'arcgis', method: 'api',
  url: 'https://data.example.org/query', quality: 'record', enabled: true, disabledReason: null, ...over,
});
