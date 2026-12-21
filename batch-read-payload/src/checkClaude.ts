// npm run check:claude  (from opportunity-app)
// Calls each configured Claude model once with a tiny question (about 50 tokens in total) and reports PASS or FAIL.
// It checks the API key and the model names (LLM_MODEL_MAP) the same way the batch uses them. The key is never printed.
import { pathToFileURL } from 'node:url';
import { AnthropicLlmClient } from './llm/anthropic.js';
import type { LlmClient } from './llm/types.js';
import { parseModelMap } from './config.js';

export interface ClaudeCheck {
  model: string;
  ok: boolean;
  detail: string;
}

/** One tiny call per distinct model. Never throws: a failure is reported. */
export async function checkClaude(env: NodeJS.ProcessEnv, makeClient: (key: string) => LlmClient = (k) => new AnthropicLlmClient(k)): Promise<ClaudeCheck[]> {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return [{ model: '(none)', ok: false, detail: 'ANTHROPIC_API_KEY is not set (put it in local-runner/.env.local, or in the environment)' }];
  const { default: def, escalate, agent } = parseModelMap(env.LLM_MODEL_MAP);
  const client = makeClient(key);
  const results: ClaudeCheck[] = [];
  for (const model of [...new Set([def, escalate, agent])]) {
    try {
      const r = await client.complete({ model, system: 'Answer with one word.', messages: [{ role: 'user', content: 'Say: ok' }], maxTokens: 16 });
      const ok = r.text.trim().length > 0;
      results.push({ model, ok, detail: ok ? `answered "${r.text.trim().slice(0, 20)}" (${r.inputTokens} tokens in, ${r.outputTokens} out)` : 'the answer was empty' });
    } catch (err) {
      results.push({ model, ok: false, detail: (err instanceof Error ? err.message : String(err)).replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-***').slice(0, 200) });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await checkClaude(process.env);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.model}  ${r.detail}`);
  console.log(results.every((r) => r.ok) ? 'Claude is reachable with this key.' : 'Claude check failed.');
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}
