// Local stand-in for the public sites: a fetch that answers from files in mock/public/, by source.
//   <source name>.json | .xml | .html          the page or feed at the source's URL
//   <source name>__<last path part>.html       a page linked from it, on the same site (e.g. a press release)
//   SEC EDGAR is built here for any CIK.
// Dates in the files are tokens, expanded when served so the rows are always inside the 10-day window:
//   @epoch(-3) milliseconds (unquoted), @iso(-3) 2026-12-17T00:00:00, @date(-3) 2026-12-17, @usdate(-3) 12/17/26, @rfc822(-3) Thu, 17 Dec 2026 12:00:00 GMT
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PublicSourceEntity } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';

const DIR = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES: Record<string, string> = { json: 'application/json', xml: 'application/rss+xml', html: 'text/html' };

const dayOf = (today: Date, offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset, 12));

export function expandDateTokens(text: string, today: Date): string {
  return text
    .replace(/"@epoch\((-?\d+)\)"/g, (_, n: string) => String(dayOf(today, Number(n)).getTime()))
    .replace(/@iso\((-?\d+)\)/g, (_, n: string) => `${dayOf(today, Number(n)).toISOString().slice(0, 10)}T00:00:00`)
    .replace(/@date\((-?\d+)\)/g, (_, n: string) => dayOf(today, Number(n)).toISOString().slice(0, 10))
    .replace(/@usdate\((-?\d+)\)/g, (_, n: string) => {
      const iso = dayOf(today, Number(n)).toISOString();
      return `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}`;
    })
    .replace(/@rfc822\((-?\d+)\)/g, (_, n: string) => dayOf(today, Number(n)).toUTCString());
}

const exists = (file: string) => access(file).then(() => true, () => false);

function edgarSubmissions(cik: string, today: Date): string {
  // Half of the companies have a filing in the window (a CIK ending in an even digit).
  const filed = Number(cik.slice(-1)) % 2 === 0;
  const date = dayOf(today, -2).toISOString().slice(0, 10);
  const acc = `${cik}-26-000123`;
  return JSON.stringify({
    filings: {
      recent: {
        form: filed ? ['8-K'] : [],
        filingDate: filed ? [date] : [],
        accessionNumber: filed ? [acc] : [],
        primaryDocument: filed ? ['form8k.htm'] : [],
        primaryDocDescription: filed ? ['8-K'] : [],
        items: filed ? ['1.01,8.01'] : [],
      },
    },
  });
}

/** A fetch for local runs. `now` is read on every call so the dates follow the clock. */
export async function createFixtureTransport(ds: DataSource, now: () => Date = () => new Date()): Promise<typeof fetch> {
  const sources = await ds.getRepository(PublicSourceEntity).find();
  const byUrl = sources.filter((s) => s.url).map((s) => ({ name: s.name, base: s.url!.split('?')[0]! }));

  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const key = `${url.origin}${url.pathname}`;
    const reply = (body: string, type: string, status = 200) => new Response(body, { status, headers: { 'content-type': type } });

    if (url.pathname === '/robots.txt') return reply('', 'text/plain', 404);
    const edgar = /^\/submissions\/CIK(\d+)\.json$/.exec(url.pathname);
    if (url.hostname === 'data.sec.gov' && edgar) return reply(edgarSubmissions(edgar[1]!, now()), TYPES.json!);

    const candidates: string[] = [];
    for (const s of byUrl) {
      if (key === s.base.replace(/\/+$/, '')) candidates.push(...['json', 'xml', 'html'].map((e) => `${s.name}.${e}`));
      // a page linked from it: below the source URL, or anywhere on the same site (the agent follows links)
      else if (key.startsWith(`${s.base.replace(/\/+$/, '')}/`) || url.origin === new URL(s.base).origin) candidates.push(`${s.name}__${key.split('/').pop()}.html`);
    }
    for (const name of candidates) {
      const file = `${DIR}${name}`;
      if (await exists(file)) return reply(expandDateTokens(await readFile(file, 'utf8'), now()), TYPES[name.split('.').pop()!]!);
    }
    return reply(JSON.stringify({ error: `no local fixture for ${key}` }), TYPES.json!, 404);
  }) as typeof fetch;
}
