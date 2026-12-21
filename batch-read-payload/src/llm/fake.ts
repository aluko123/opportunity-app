import type { ContentBlock, ConverseRequest, ConverseResponse, LlmClient, LlmRequest, LlmResponse } from './types.js';
import type { RawRecord } from '../public/records.js';

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** A valid CcpiProject for a record, built only from what the record states. */
export function fakeProjectFor(rec: RawRecord) {
  return {
    ccpiProjectId: null,
    title: rec.title.slice(0, 120),
    projectValue: rec.value,
    projectStatus: 'Under Construction',
    stage: null,
    documentCount: 0,
    addendaCount: 0,
    projectUrl: null,
    ownership: 'Private',
    contractType: 'None Specified',
    listDate: rec.date,
    details: [
      { Type: 'Scope', Details: rec.title },
      { Type: 'Notes', Details: `Source link: ${rec.url}` },
    ],
    categories: [{ Name: 'Other', Rank: 1 }],
    projectTypes: [{ projectTypeName: 'New Construction', isVertical: true }],
    address: rec.street || rec.city || rec.state ? [{ AddressLine1: rec.street ? titleCase(rec.street) : null, City: rec.city ? titleCase(rec.city) : null, StateProvince: rec.state || null, PostalCode: rec.zip || null }] : [],
    location: { latitude: rec.lat, longitude: rec.lon },
  };
}

export interface FakeLlmOptions {
  /** Replace the answer; `call` counts from 1. Used by tests to return invalid JSON, wrong counts, and so on. */
  respond?: (request: LlmRequest, call: number, records: RawRecord[]) => string;
  /** Replace the agent's turns; `call` counts the converse calls from 1. */
  converse?: (request: ConverseRequest, call: number) => ConverseResponse;
}

const textOf = (blocks: ContentBlock[]) => blocks.map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : '')).join('\n');

const answer = (content: ContentBlock[], request: ConverseRequest): ConverseResponse => ({
  content,
  stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
  inputTokens: Math.ceil((request.system.length + JSON.stringify(request.messages).length) / 4),
  outputTokens: Math.ceil(JSON.stringify(content).length / 4),
  model: request.model,
});

/**
 * The offline agent: fetches the start URL, submits every link of four words or more that is not stored yet, then stops.
 * Enough to run the pipeline without Claude; it does not judge what a project is.
 */
export function fakeAgentTurn(request: ConverseRequest, call: number): ConverseResponse {
  const last = request.messages[request.messages.length - 1]!.content;
  if (request.messages.length === 1) {
    const start = /Start URL: (\S+)/.exec(textOf(last))?.[1];
    return answer(start ? [{ type: 'tool_use', id: `fake-${call}`, name: 'fetch_url', input: { url: start } }] : [{ type: 'text', text: 'No start URL.' }], request);
  }
  const page = textOf(last);
  if (page.startsWith('URL: ')) {
    const items = [...page.matchAll(/^\[\d+\] (.+) -> (\S+)$/gm)]
      .filter((m) => m[1]!.trim().split(/\s+/).length >= 4)
      .map((m) => ({ url: m[2], title: m[1]!.trim() }));
    if (items.length > 0) return answer([{ type: 'tool_use', id: `fake-${call}`, name: 'submit_items', input: { items } }], request);
  }
  return answer([{ type: 'text', text: 'Done.' }], request);
}

/** Deterministic answers without a network: for tests and for LLM_PROVIDER=fake (offline runs). */
export class FakeLlmClient implements LlmClient {
  calls = 0;
  converseCalls = 0;
  readonly requests: LlmRequest[] = [];
  /** A copy of every agent request, as sent. */
  readonly conversations: ConverseRequest[] = [];

  constructor(private readonly opts: FakeLlmOptions = {}) {}

  async converse(request: ConverseRequest): Promise<ConverseResponse> {
    this.converseCalls++;
    this.conversations.push(structuredClone(request));
    return (this.opts.converse ?? fakeAgentTurn)(request, this.converseCalls);
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.calls++;
    this.requests.push(request);
    const last = request.messages[request.messages.length - 1]!.content;
    const parsed = JSON.parse(last.slice(last.lastIndexOf('{"records"'))) as { records: RawRecord[] };
    const text = this.opts.respond ? this.opts.respond(request, this.calls, parsed.records) : JSON.stringify(parsed.records.map(fakeProjectFor));
    return { text, inputTokens: Math.ceil((request.system.length + last.length) / 4), outputTokens: Math.ceil(text.length / 4), model: request.model };
  }
}
