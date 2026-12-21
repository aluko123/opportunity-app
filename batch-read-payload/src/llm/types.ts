// The model sits behind this interface: the pipeline never imports a vendor SDK. Adapters: anthropic.ts, fake.ts.
export interface LlmRequest {
  model: string;
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  maxTokens: number;
}
export interface LlmResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

/** One part of a message in a conversation with tools (the agent). */
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the tool input. */
  inputSchema: Record<string, unknown>;
}

export interface ConverseRequest {
  model: string;
  system: string;
  messages: { role: 'user' | 'assistant'; content: ContentBlock[] }[];
  tools: ToolSpec[];
  maxTokens: number;
}

export interface ConverseResponse {
  content: ContentBlock[];
  /** end_turn, tool_use, max_tokens, ... */
  stopReason: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResponse>;
  /** One turn of a conversation with tools. Needed by the agent only. */
  converse?(request: ConverseRequest): Promise<ConverseResponse>;
}
