// Collectors for sources that publish filings and news: SEC EDGAR, RSS / Atom feeds, and pages checked for links.
import { XMLParser } from 'fast-xml-parser';
import { addDays, blankRecord, clean, configOf, isoDay, parseDay, stateFromText, stripTags, type CollectResult, type Collector } from '../records.js';

const errorText = (e: unknown) => `${e instanceof Error ? e.name : 'Error'}: ${e instanceof Error ? e.message : String(e)}`;
const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
type XmlNode = Record<string, unknown>;
const asNode = (v: unknown): XmlNode => (v && typeof v === 'object' ? (v as XmlNode) : {});

/** SEC EDGAR submissions JSON, one request per company, within the SEC's 10 requests per second. */
export const collectEdgar: Collector = async (source, ctx) => {
  const cfg = configOf(source);
  const items: CollectResult['items'] = [];
  const failures: string[] = [];
  const forms = new Set(asArray(cfg.forms as string[] | undefined));
  const intervalMs = Math.round(Number(cfg.min_interval_seconds ?? 0.15) * 1000);
  for (const [company, cik] of Object.entries((cfg.companies ?? {}) as Record<string, string>)) {
    try {
      const res = await ctx.fetcher.get(`https://data.sec.gov/submissions/CIK${cik}.json`, { accept: 'application/json', minIntervalMs: intervalMs });
      const recent = (JSON.parse(res.body) as { filings: { recent: Record<string, string[]> } }).filings.recent;
      const start = isoDay(ctx.window.start);
      recent.form!.forEach((form, i) => {
        const filed = parseDay(recent.filingDate![i]);
        if (!forms.has(form) || !filed || filed < start) return;
        const acc = recent.accessionNumber![i]!;
        const it = blankRecord();
        const itemCodes = recent.items?.[i] ?? '';
        it.id = acc;
        it.title = `${company} ${form} filed ${filed}`;
        it.permitType = form;
        it.date = filed;
        it.owner = company;
        it.description = `${recent.primaryDocDescription?.[i] ?? ''} ${itemCodes ? `(items: ${itemCodes})` : ''}`.trim();
        it.url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${recent.primaryDocument![i]}`;
        items.push(it);
      });
    } catch (e) {
      failures.push(`${company} (CIK ${cik}): ${errorText(e)}`);
    }
  }
  return { items, failures };
};

/** RSS and Atom feeds: keyword filter, and a state taken from the text (a state name, ", ST" or a place in `places`). */
export const collectRss: Collector = async (source, ctx) => {
  const cfg = configOf(source);
  const items: CollectResult['items'] = [];
  const failures: string[] = [];
  try {
    const res = await ctx.fetcher.get(source.url!, { accept: 'application/rss+xml, application/atom+xml, application/xml' });
    const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', processEntities: true }).parse(res.body) as XmlNode;
    const found = asNode(asNode(doc.rss).channel).item ?? asNode(doc['rdf:RDF']).item ?? asNode(doc.feed).entry;
    const entries = asArray(found as XmlNode | XmlNode[] | undefined).map(asNode);
    const text = (v: unknown): string => (v && typeof v === 'object' ? clean((v as XmlNode)['#text']) : clean(v));
    const keywords = asArray(cfg.keywords as string[] | undefined).map((k) => k.toLowerCase());
    const places = (cfg.places ?? {}) as Record<string, string>;
    const start = isoDay(ctx.window.start);
    for (const e of entries) {
      const title = stripTags(text(e.title));
      const desc = stripTags(text(e.description ?? e.summary));
      const linkNode = asArray<unknown>(e.link)[0];
      const link = typeof linkNode === 'string' ? linkNode : String(asNode(linkNode)['@_href'] ?? text(linkNode));
      const date = parseDay(text(e.pubDate ?? e.updated ?? e['dc:date'] ?? e.published));
      if (!date || date < start) continue;
      const blob = `${title} ${desc}`;
      if (keywords.length > 0 && !keywords.some((k) => blob.toLowerCase().includes(k))) continue;
      const state = stateFromText(blob, places);
      if (cfg.require_state_match && !state) continue;
      const it = blankRecord();
      Object.assign(it, { id: text(e.guid) || link, title, description: desc.slice(0, 500), url: link, date, state });
      items.push(it);
    }
  } catch (e) {
    failures.push(errorText(e));
  }
  return { items, failures };
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Page check: links on a page that match `link_pattern` and the keywords. The date is read from the markup near the link
 * (`list_date_regex`, month and day, year inferred), else from the linked page (`detail_date_regex`), else it is the day the
 * engine first saw the link.
 */
export const collectPageCheck: Collector = async (source, ctx) => {
  const cfg = configOf(source);
  const items: CollectResult['items'] = [];
  const failures: string[] = [];
  try {
    const res = await ctx.fetcher.get(source.url!, { accept: 'text/html' });
    const page = res.body;
    const lines = page.split('\n');
    const pattern = new RegExp(String(cfg.link_pattern));
    const keywords = asArray(cfg.keywords as string[] | undefined).map((k) => k.toLowerCase());
    const bad = asArray(cfg.exclude_keywords as string[] | undefined).map((k) => k.toLowerCase());
    const listDate = typeof cfg.list_date_regex === 'string' ? new RegExp(cfg.list_date_regex) : null;
    const detailDate = typeof cfg.detail_date_regex === 'string' ? new RegExp(cfg.detail_date_regex, 's') : null;
    const end = ctx.window.end;
    const start = isoDay(ctx.window.start);
    const seen = new Set<string>();
    for (const a of page.matchAll(/<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const url = new URL(a[1]!, source.url!).toString();
      const text = stripTags(a[2]!);
      if (seen.has(url) || !pattern.test(url) || text.length < 15) continue;
      seen.add(url);
      const low = text.toLowerCase();
      if ((keywords.length > 0 && !keywords.some((k) => low.includes(k))) || bad.some((k) => low.includes(k))) continue;

      let date: string | null = null;
      const lineNo = page.slice(0, a.index).split('\n').length;
      const context = lines.slice(Math.max(0, lineNo - 13), lineNo).join(' ');
      const md = listDate?.exec(context);
      if (md && MONTHS.includes(md[1]!.slice(0, 3).toLowerCase())) {
        for (const year of [end.getUTCFullYear(), end.getUTCFullYear() - 1]) {
          const cand = new Date(Date.UTC(year, MONTHS.indexOf(md[1]!.slice(0, 3).toLowerCase()), Number(md[2])));
          if (cand <= addDays(end, 0)) {
            date = isoDay(cand);
            break;
          }
        }
      }
      if (!date && detailDate) {
        // A link stored by an earlier run is not new: its page is not fetched again, and it is not returned again.
        if (ctx.knownIds.has(url)) continue;
        try {
          const detail = await ctx.fetcher.get(url, { accept: 'text/html' });
          const m = detailDate.exec(detail.body);
          date = m ? parseDay(m[1]) : null;
        } catch (e) {
          failures.push(`detail ${url}: ${errorText(e)}`);
        }
      }
      const it = blankRecord();
      Object.assign(it, { id: url, title: text, url, state: String(cfg.default_state ?? ''), date: date ?? isoDay(end), dateBasis: date ? 'published' : 'first_seen' });
      if (it.date! < start) continue;
      items.push(it);
    }
  } catch (e) {
    failures.push(errorText(e));
  }
  return { items, failures };
};
