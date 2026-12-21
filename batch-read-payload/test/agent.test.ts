import { beforeAll, describe, expect, it } from 'vitest';
import { fromAnthropicContent, toAnthropicContent } from '../src/llm/anthropic.js';
import { FakeLlmClient } from '../src/llm/fake.js';
import type { ContentBlock, ConverseRequest, ConverseResponse } from '../src/llm/types.js';
import { collectWithAgent, type AgentRuntime } from '../src/public/agent/agent.js';
import { normalizeUrl, pageToText } from '../src/public/agent/tools.js';
import { TokenBudget } from '../src/public/mapper.js';
import { loadSkill } from '../src/public/skill.js';
import { noopTracer } from '../src/public/tracer.js';
import { runPublicSources } from '../src/public/runPublic.js';
import { config, ready, setupPublic } from './helpers/publicRun.js';
import { ctx, fakeTransport, log, source } from './helpers/transport.js';

const START = 'https://news.example.org/press';
const LIST = `<html><body><nav><a href="/about">About</a></nav>
<a href="/press/new-plant-in-joplin">Company announces new manufacturing plant in Joplin</a>
<a href="/press/director-named">New communications director named for the department</a>
<a href="https://other.example.com/story">Story on another site about a plant</a>
<script>var x = "ignore me";</script></body></html>`;
const DETAIL = '<html><body><time datetime="2026-12-15"></time><p>Midwest Foods will invest $38 million in a new 140,000 SF plant at 2200 Industrial Dr, Joplin.</p></body></html>';
const site = (calls: string[] = []) =>
  fakeTransport((u) => {
    if (u.pathname === '/robots.txt') return { status: 404 };
    if (u.pathname === '/press') return { body: LIST, headers: { 'content-type': 'text/html' } };
    if (u.pathname === '/press/new-plant-in-joplin') return { body: DETAIL, headers: { 'content-type': 'text/html' } };
    if (u.pathname === '/press/director-named') return { status: 403 };
    return undefined;
  }, calls);

const AGENT_SOURCE = source({ name: 'test_press', kind: 'agent', url: START, stateCode: 'MO', config: { look_for: 'company plants and expansions', default_state: 'MO', max_pages: 5, max_steps: 6 } });

const use = (name: string, input: unknown, id = name): ContentBlock => ({ type: 'tool_use', id, name, input });
const turn = (request: ConverseRequest, content: ContentBlock[], tokens = 100): ConverseResponse => ({
  content, stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', inputTokens: tokens, outputTokens: 10, model: request.model,
});
/** Claude scripted turn by turn. */
const scripted = (...turns: ((r: ConverseRequest) => ContentBlock[])[]) =>
  new FakeLlmClient({ converse: (r, n) => turn(r, n <= turns.length ? turns[n - 1]!(r) : [{ type: 'text', text: 'Done.' }]) });

let skill: Awaited<ReturnType<typeof loadSkill>>;
beforeAll(async () => {
  await ready;
  skill = await loadSkill(new URL('../skills/public-source-leads/SKILL.md', import.meta.url).pathname);
});
const runtime = (llm: FakeLlmClient, limit = 100_000): AgentRuntime => ({ llm, model: 'agent-model', budget: new TokenBudget(limit), skill, tracer: noopTracer, maxOutputTokens: 16_000 });
const lastResults = (llm: FakeLlmClient, call: number) =>
  llm.conversations[call - 1]!.messages.at(-1)!.content.filter((b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result');

describe('agent page reading', () => {
  it('turns a page into text and same-site links, keeping machine dates', () => {
    const p = pageToText(LIST + DETAIL, 'text/html', START, ['news.example.org'], 10_000);
    expect(p.links.map((l) => l.url)).toEqual(['https://news.example.org/about', 'https://news.example.org/press/new-plant-in-joplin', 'https://news.example.org/press/director-named']);
    expect(p.text).toContain('2026-12-15');
    expect(p.text).not.toContain('ignore me');
    expect(normalizeUrl('/a/#top', START)).toBe('https://news.example.org/a');
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('agent collector', () => {
  it('fetches, follows a link, submits what the page states and stops', async () => {
    const llm = scripted(
      () => [use('get_source_config', {})],
      () => [use('fetch_url', { url: START })],
      () => [use('fetch_url', { url: 'https://news.example.org/press/new-plant-in-joplin' })],
      () => [use('submit_items', { items: [{ url: 'https://news.example.org/press/new-plant-in-joplin', title: 'Company announces new manufacturing plant in Joplin', date: '2026-12-15', street: '2200 Industrial Dr', city: 'Joplin', value: 38_000_000, description: 'New 140,000 SF plant.' }] })],
    );
    const rt = runtime(llm);
    const r = await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: rt }));
    expect(r.failures).toEqual([]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ id: 'https://news.example.org/press/new-plant-in-joplin', state: 'MO', city: 'Joplin', value: 38_000_000, date: '2026-12-15', dateBasis: 'published' });
    expect(llm.converseCalls).toBe(5);
    expect(llm.conversations[0]!.model).toBe('agent-model');
    expect(llm.conversations[0]!.tools.map((t) => t.name)).toEqual(['get_source_config', 'fetch_url', 'submit_items']);
    expect(JSON.parse(lastResults(llm, 2)[0]!.content)).toMatchObject({ look_for: 'company plants and expansions', allowed_hosts: ['news.example.org'], pages_left: 5 });
    expect(lastResults(llm, 3)[0]!.content).toContain('-> https://news.example.org/press/new-plant-in-joplin');
    expect(rt.budget.inputTokens).toBe(500);
  });

  it('refuses other hosts, guessed URLs and items it never saw', async () => {
    const calls: string[] = [];
    const llm = scripted(
      () => [use('fetch_url', { url: 'https://other.example.com/story', }, 'a'), use('fetch_url', { url: 'https://news.example.org/secret-page' }, 'b'), use('fetch_url', { url: START }, 'c')],
      () => [use('submit_items', { items: [{ url: 'https://news.example.org/made-up', title: 'Invented project' }, { url: 'https://news.example.org/press/new-plant-in-joplin', title: 'Plant in Joplin' }] })],
    );
    const r = await collectWithAgent(AGENT_SOURCE, ctx(site(calls), { agent: runtime(llm) }));
    const [other, guessed, start] = lastResults(llm, 2);
    expect(other).toMatchObject({ isError: true });
    expect(other!.content).toContain('not_allowed');
    expect(guessed!.content).toContain('not_linked');
    expect(start!.isError).toBe(false);
    expect(calls).toEqual(['/robots.txt', '/press']); // nothing else was requested
    expect(JSON.parse(lastResults(llm, 3)[0]!.content)).toMatchObject({ accepted: 1, rejected: [{ url: 'https://news.example.org/made-up' }] });
    expect(r.items.map((i) => i.id)).toEqual(['https://news.example.org/press/new-plant-in-joplin']);
    expect(r.items[0]).toMatchObject({ dateBasis: 'first_seen', date: '2026-12-19' });
  });

  it('a 403 page is returned to Claude as an error and fails the source run; submitted items are kept', async () => {
    const llm = scripted(
      () => [use('fetch_url', { url: START })],
      () => [use('submit_items', { items: [{ url: 'https://news.example.org/press/new-plant-in-joplin', title: 'Plant in Joplin' }] }), use('fetch_url', { url: 'https://news.example.org/press/director-named' }, 'x')],
    );
    const r = await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: runtime(llm) }));
    expect(lastResults(llm, 3)[1]).toMatchObject({ isError: true });
    expect(lastResults(llm, 3)[1]!.content).toContain('forbidden');
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatch(/director-named: forbidden/);
    expect(r.items).toHaveLength(1);
  });

  it('skips stored pages, drops items older than the window and lists stored URLs in the first message', async () => {
    const joplin = 'https://news.example.org/press/new-plant-in-joplin';
    const llm = scripted(
      () => [use('fetch_url', { url: START })],
      () => [use('fetch_url', { url: joplin })],
      () => [use('submit_items', { items: [{ url: START, title: 'Old notice on the press page', date: '2026-11-01' }] })],
    );
    const calls: string[] = [];
    const r = await collectWithAgent(AGENT_SOURCE, ctx(site(calls), { agent: runtime(llm), knownIds: new Set([joplin]) }));
    expect(JSON.stringify(llm.conversations[0]!.messages[0])).toContain(joplin);
    expect(lastResults(llm, 2)[0]!.content).toContain(`${joplin} (already stored)`);
    expect(lastResults(llm, 3)[0]!.content).toContain('Already stored');
    expect(calls).not.toContain('/press/new-plant-in-joplin');
    expect(JSON.parse(lastResults(llm, 4)[0]!.content).rejected[0].reason).toMatch(/before the window start/);
    expect(r.items).toEqual([]);
  });

  it('stops at the page limit, the step limit and the token cap, keeping what was submitted', async () => {
    const pages = scripted(() => [use('fetch_url', { url: START })], () => [use('fetch_url', { url: 'https://news.example.org/press/new-plant-in-joplin' })]);
    await collectWithAgent(source({ ...AGENT_SOURCE, config: { ...AGENT_SOURCE.config, max_pages: 1 } }), ctx(site(), { agent: runtime(pages) }));
    expect(lastResults(pages, 3)[0]!.content).toContain('page_limit');

    const forever = new FakeLlmClient({ converse: (r, n) => turn(r, [use('get_source_config', {}, `s${n}`)]) });
    const steps = await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: runtime(forever) }));
    expect(forever.converseCalls).toBe(6);
    expect(steps.failures[0]).toMatch(/step limit \(6\)/);

    const costly = new FakeLlmClient({ converse: (r, n) => turn(r, [use('get_source_config', {}, `s${n}`)], 400) });
    const capped = await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: runtime(costly, 1000) }));
    expect(costly.converseCalls).toBe(3);
    expect(capped.failures[0]).toMatch(/Token cap reached/);
  });

  it('fails clearly without look_for, without a runtime, or when the model call fails', async () => {
    const noLook = await collectWithAgent(source({ ...AGENT_SOURCE, config: {} }), ctx(site(), { agent: runtime(scripted()) }));
    expect(noLook.failures[0]).toMatch(/needs config.look_for/);
    expect((await collectWithAgent(AGENT_SOURCE, ctx(site()))).failures[0]).toMatch(/needs a model/);
    const broken = new FakeLlmClient({ converse: () => { throw new Error('overloaded'); } });
    expect((await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: runtime(broken) }))).failures[0]).toMatch(/model call failed on step 1: overloaded/);
  });

  it('the offline agent (LLM_PROVIDER=fake) fetches the start page and submits its long links', async () => {
    const r = await collectWithAgent(AGENT_SOURCE, ctx(site(), { agent: runtime(new FakeLlmClient()) }));
    expect(r.failures).toEqual([]);
    expect(r.items.map((i) => i.title)).toEqual(['Company announces new manufacturing plant in Joplin', 'New communications director named for the department']);
  });
});

describe('agent in the public run', () => {
  it('an agent source goes through the same change check, pre-filter, mapping and storage, sharing one token budget', async () => {
    const t = await setupPublic({ kind: 'agent', url: START, stateCode: 'MO', config: AGENT_SOURCE.config });
    const r = await runPublicSources(
      { cfg: config({ PUBLIC_SOURCES_MODE: 'fixture' }), ds: t.ds, deps: t.deps(site()), payloads: t.payloads, publicStates: ['AR', 'MO', 'TN'], transmissionId: 'tx-1', now: () => new Date('2026-12-19T12:00:00Z') },
      log,
    );
    const s = r.sources[0]!;
    expect(s).toMatchObject({ status: 'ok', found: 2, kept: 2 });
    expect(t.llm.converseCalls).toBe(3);
    expect(t.llm.conversations[0]!.model).toBe('claude-sonnet-5-5');
    expect(t.llm.calls).toBe(1); // the mapping step
    expect(s.tokensIn).toBeGreaterThan(t.llm.requests[0]!.system.length / 4); // agent and mapping tokens together
    const [row] = await t.payloadRows();
    expect((row!.payload as { publicSource: { kind: string } }).publicSource.kind).toBe('agent');
    const again = await runPublicSources(
      { cfg: config({ PUBLIC_SOURCES_MODE: 'fixture' }), ds: t.ds, deps: t.deps(site()), payloads: t.payloads, publicStates: ['AR', 'MO', 'TN'], transmissionId: 'tx-2', now: () => new Date('2026-12-20T12:00:00Z') },
      log,
    );
    // stored pages are marked "(already stored)", so the agent does not submit them again: no new payload, no mapping call
    expect(again.sources[0]).toMatchObject({ status: 'ok', found: 0, kept: 0 });
    expect(t.llm.calls).toBe(1);
    expect(await t.payloadRows()).toHaveLength(1);
  });
});

describe('Anthropic tool format', () => {
  it('converts tool calls and results both ways', () => {
    expect(toAnthropicContent([{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 't1', name: 'fetch_url', input: { url: START } }, { type: 'tool_result', toolUseId: 't1', content: 'page', isError: true }])).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'tool_use', id: 't1', name: 'fetch_url', input: { url: START } },
      { type: 'tool_result', tool_use_id: 't1', content: 'page', is_error: true },
    ]);
    expect(fromAnthropicContent([{ type: 'text', text: 'ok', citations: null }, { type: 'tool_use', id: 't2', name: 'submit_items', input: { items: [] }, caller: { type: 'direct' } }] as never)).toEqual([
      { type: 'text', text: 'ok' },
      { type: 'tool_use', id: 't2', name: 'submit_items', input: { items: [] } },
    ]);
  });
});
