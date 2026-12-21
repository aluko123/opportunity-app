// The agent's tools. Every page goes through the GuardedFetcher (robots.txt, pause per host, honest User-Agent, 403 = stop),
// and only hosts of the source may be fetched, so Claude cannot reach any other site.
import type { ToolSpec } from '../../llm/types.js';
import { FetchError } from '../fetcher.js';
import { blankRecord, clean, isoDay, parseDay, parseValue, stripTags, type CollectContext, type RawRecord } from '../records.js';
import type { PublicSource } from '@opportunity-app/shared';

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'get_source_config',
    description: 'Returns the settings of the source being read: start URL, area, state, what to look for, the date window, allowed hosts and the page limit.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fetch_url',
    description:
      'Downloads one page of the source and returns its text and its links. Only URLs on the allowed hosts work, and only URLs that appeared on a page you fetched (or the start URL). Counts against the page limit.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'Absolute URL' } }, required: ['url'], additionalProperties: false },
  },
  {
    name: 'submit_items',
    description:
      'Submits construction leads found on the pages. Call it as you go; you may call it more than once. Give only facts the page states; leave a field out when it is not stated.',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              url: { type: 'string', description: 'The page of this item (an URL you fetched or saw as a link)' },
              title: { type: 'string', description: 'The headline or notice title, as written' },
              date: { type: 'string', description: 'Publication or notice date, YYYY-MM-DD, when the page shows one' },
              street: { type: 'string' },
              city: { type: 'string' },
              state: { type: 'string', description: 'Two-letter state code' },
              zip: { type: 'string' },
              value: { type: 'number', description: 'Construction or investment value in USD, when stated' },
              owner: { type: 'string', description: 'Owner, developer or company behind the project, when stated' },
              description: { type: 'string', description: 'Two or three sentences with the project facts from the page' },
              status: { type: 'string', description: 'Status shown on the page (e.g. Open, Closed, Awarded)' },
            },
            required: ['url', 'title'],
            additionalProperties: false,
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
];

export interface AgentSettings {
  lookFor: string;
  allowedHosts: string[];
  maxPages: number;
  maxSteps: number;
  maxPageChars: number;
  defaultState: string;
  defaultCity: string;
}

/** Reads public_source.config of an agent source. `look_for` is required. */
export function agentSettings(source: PublicSource): AgentSettings {
  const cfg = source.config ?? {};
  const lookFor = typeof cfg.look_for === 'string' ? cfg.look_for.trim() : '';
  if (!lookFor) throw new Error(`Source "${source.name}" (kind agent) needs config.look_for: what the agent should look for`);
  if (!source.url) throw new Error(`Source "${source.name}" (kind agent) needs a url to start from`);
  const hosts = Array.isArray(cfg.allowed_hosts) ? cfg.allowed_hosts.filter((h): h is string => typeof h === 'string') : [];
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback);
  return {
    lookFor,
    allowedHosts: [...new Set([new URL(source.url).hostname, ...hosts].map((h) => h.toLowerCase()))],
    maxPages: num(cfg.max_pages, 10),
    maxSteps: num(cfg.max_steps, 12),
    maxPageChars: num(cfg.max_page_chars, 15_000),
    defaultState: typeof cfg.default_state === 'string' ? cfg.default_state : source.stateCode.trim(),
    defaultCity: typeof cfg.default_city === 'string' ? cfg.default_city : '',
  };
}

/** Same page, same text: no fragment, no trailing slash. */
export function normalizeUrl(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw, base);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** A page as the agent sees it: readable text and the links on the allowed hosts. */
export function pageToText(body: string, contentType: string, pageUrl: string, allowedHosts: readonly string[], maxChars: number): { text: string; links: { url: string; text: string }[] } {
  const isHtml = /html/i.test(contentType) || (/^\s*</.test(body) && /<html|<body|<a\s/i.test(body));
  if (!isHtml) return { text: body.slice(0, maxChars), links: [] };
  const links: { url: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const a of body.matchAll(/<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = normalizeUrl(a[1]!, pageUrl);
    const text = stripTags(a[2]!);
    if (!url || seen.has(url) || !text || !allowedHosts.includes(new URL(url).hostname.toLowerCase())) continue;
    seen.add(url);
    links.push({ url, text: text.slice(0, 200) });
  }
  const text = stripTags(
    body
      .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
      // keep machine-readable dates, which stripTags would lose
      .replace(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/gi, ' $1 '),
  );
  return { text, links };
}

/** What the tools share during one agent run of one source. */
export class AgentSession {
  readonly fetched = new Set<string>();
  /** URLs the agent may fetch or submit: the start URL and every link on a fetched page. */
  readonly reachable = new Set<string>();
  readonly items = new Map<string, RawRecord>();
  readonly failures: string[] = [];
  pagesFetched = 0;

  constructor(
    readonly source: PublicSource,
    readonly settings: AgentSettings,
    readonly ctx: CollectContext,
  ) {
    this.reachable.add(normalizeUrl(source.url!)!);
  }

  config() {
    const s = this.settings;
    return {
      name: this.source.name,
      start_url: this.source.url,
      area: this.source.area,
      state: s.defaultState,
      look_for: s.lookFor,
      window: { from: isoDay(this.ctx.window.start), to: isoDay(this.ctx.window.end) },
      allowed_hosts: s.allowedHosts,
      max_pages: s.maxPages,
      pages_left: s.maxPages - this.pagesFetched,
    };
  }

  /** Runs one tool call. Returns the text for the model and whether it is an error. */
  async run(name: string, input: unknown): Promise<{ content: string; isError: boolean }> {
    try {
      if (name === 'get_source_config') return ok(this.config());
      if (name === 'fetch_url') return await this.fetchUrl(input);
      if (name === 'submit_items') return ok(this.submit(input));
      return toolError('unknown_tool', `There is no tool "${name}"`, ['Use get_source_config, fetch_url or submit_items']);
    } catch (e) {
      return toolError('tool_failed', e instanceof Error ? e.message : String(e), []);
    }
  }

  private async fetchUrl(input: unknown) {
    const raw = (input as { url?: unknown } | null)?.url;
    const url = typeof raw === 'string' ? normalizeUrl(raw) : null;
    if (!url) return toolError('bad_input', 'fetch_url needs an absolute http(s) URL in "url"', []);
    const host = new URL(url).hostname.toLowerCase();
    if (!this.settings.allowedHosts.includes(host)) {
      return toolError('not_allowed', `Host ${host} is not allowed for this source`, [`Only fetch pages on: ${this.settings.allowedHosts.join(', ')}`]);
    }
    if (!this.reachable.has(url)) {
      return toolError('not_linked', 'Only the start URL and links that appeared on a fetched page can be fetched; do not guess URLs', ['Pick a URL from the LINKS of a page you fetched']);
    }
    if (this.ctx.knownIds.has(url)) {
      return ok({ url, note: 'Already stored by an earlier run: not fetched again. Do not submit it again unless something on another page shows it changed.' });
    }
    if (this.fetched.has(url)) return toolError('already_fetched', 'This page was fetched already in this run', ['Use the text you have']);
    if (this.pagesFetched >= this.settings.maxPages) {
      return toolError('page_limit', `The page limit (${this.settings.maxPages}) is reached`, ['Submit what you found with submit_items, then stop']);
    }
    this.pagesFetched++;
    this.fetched.add(url);
    try {
      const res = await this.ctx.fetcher.get(url, { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5' });
      const page = pageToText(res.body, res.headers.get('content-type') ?? '', url, this.settings.allowedHosts, this.settings.maxPageChars);
      for (const l of page.links) this.reachable.add(l.url);
      const linkText = page.links.slice(0, 150).map((l, i) => `[${i + 1}] ${l.text} -> ${l.url}${this.ctx.knownIds.has(l.url) ? ' (already stored)' : ''}`);
      const text = page.text.length > this.settings.maxPageChars ? `${page.text.slice(0, this.settings.maxPageChars)} ...(cut)` : page.text;
      return { content: `URL: ${url}\nSTATUS: ${res.status}\n\nTEXT:\n${text}\n\nLINKS (${page.links.length}):\n${linkText.join('\n')}`, isError: false };
    } catch (e) {
      // Same rule as every collector: a failed request fails the run of this source (403 and robots.txt included).
      const err = e instanceof FetchError ? e.toToolError() : { type: 'network', message: e instanceof Error ? e.message : String(e), retryable: false, suggestions: [] };
      this.failures.push(`fetch ${url}: ${err.type}: ${err.message}`);
      return { content: JSON.stringify(err), isError: true };
    }
  }

  private submit(input: unknown) {
    const list = (input as { items?: unknown } | null)?.items;
    if (!Array.isArray(list)) return { accepted: 0, rejected: [{ url: null, reason: '"items" must be a list' }] };
    const start = isoDay(this.ctx.window.start);
    const rejected: { url: unknown; reason: string }[] = [];
    let accepted = 0;
    for (const raw of list as Record<string, unknown>[]) {
      const url = typeof raw?.url === 'string' ? normalizeUrl(raw.url) : null;
      const title = clean(raw?.title).slice(0, 300);
      if (!url || !title) {
        rejected.push({ url: raw?.url ?? null, reason: 'url and title are required' });
        continue;
      }
      if (!this.reachable.has(url)) {
        rejected.push({ url, reason: 'not a page you fetched or a link on one: only submit items you found on the pages' });
        continue;
      }
      const date = parseDay(raw.date);
      if (date && date < start) {
        rejected.push({ url, reason: `dated ${date}, before the window start ${start}` });
        continue;
      }
      const it = blankRecord();
      Object.assign(it, {
        id: url,
        url,
        title,
        street: clean(raw.street),
        city: clean(raw.city) || this.settings.defaultCity,
        state: (clean(raw.state) || this.settings.defaultState).slice(0, 2).toUpperCase(),
        zip: clean(raw.zip).slice(0, 5),
        value: parseValue(raw.value),
        owner: clean(raw.owner),
        description: clean(raw.description).slice(0, 1000),
        status: clean(raw.status),
        // no date on the page: dated the day the engine saw it (left out of the change check, like the page check)
        date: date ?? isoDay(this.ctx.window.end),
        dateBasis: date ? 'published' : 'first_seen',
      } satisfies Partial<RawRecord>);
      this.items.set(url, it);
      accepted++;
    }
    return { accepted, rejected, total_submitted: this.items.size };
  }
}

const ok = (value: unknown) => ({ content: JSON.stringify(value), isError: false });
const toolError = (type: string, message: string, suggestions: string[]) => ({ content: JSON.stringify({ type, message, retryable: false, suggestions }), isError: true });
