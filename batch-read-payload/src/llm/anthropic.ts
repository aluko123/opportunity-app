import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlock, ConverseRequest, ConverseResponse, LlmClient, LlmRequest, LlmResponse } from './types.js';

/** Our content blocks -> the Anthropic message format. */
export function toAnthropicContent(blocks: ContentBlock[]): Anthropic.ContentBlockParam[] {
  return blocks.map((b): Anthropic.ContentBlockParam => {
    if (b.type === 'text') return { type: 'text', text: b.text };
    if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    return { type: 'tool_result', tool_use_id: b.toolUseId, content: b.content, ...(b.isError && { is_error: true }) };
  });
}

/** The Anthropic answer -> our content blocks (text and tool calls; other block types are not used). */
export function fromAnthropicContent(blocks: readonly Anthropic.ContentBlock[]): ContentBlock[] {
  const out: ContentBlock[] = [];
  for (const b of blocks) {
    if (b.type === 'text') out.push({ type: 'text', text: b.text });
    else if (b.type === 'tool_use') out.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input });
  }
  return out;
}

/** Claude through the Anthropic API with an API key. The SDK retries 429 and 5xx answers itself. */
export class AnthropicLlmClient implements LlmClient {
  private readonly client: Anthropic;
  constructor(apiKey: string) {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic');
    this.client = new Anthropic({ apiKey, maxRetries: 3, timeout: 180_000 });
  }
  async complete(req: LlmRequest): Promise<LlmResponse> {
    const res = await this.client.messages.create({ model: req.model, max_tokens: req.maxTokens, system: req.system, messages: req.messages });
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return { text, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, model: res.model };
  }
  async converse(req: ConverseRequest): Promise<ConverseResponse> {
    const res = await this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens,
      system: req.system,
      messages: req.messages.map((m) => ({ role: m.role, content: toAnthropicContent(m.content) })),
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema })),
    });
    return {
      content: fromAnthropicContent(res.content),
      stopReason: res.stop_reason ?? 'end_turn',
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
      model: res.model,
    };
  }
}
