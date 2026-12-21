import { describe, expect, it } from 'vitest';
import { checkClaude } from '../src/checkClaude.js';
import type { LlmClient } from '../src/llm/types.js';

const client = (answer: (model: string) => string | Error): LlmClient => ({
  async complete(req) {
    const a = answer(req.model);
    if (a instanceof Error) throw a;
    return { text: a, inputTokens: 21, outputTokens: 4, model: req.model };
  },
});

describe('checkClaude', () => {
  it('passes for each configured model and checks every distinct model once', async () => {
    const seen: string[] = [];
    const r = await checkClaude({ ANTHROPIC_API_KEY: 'sk-ant-test-key', LLM_MODEL_MAP: '{"default":"small","escalate":"large"}' }, () =>
      client((m) => (seen.push(m), 'ok')),
    );
    expect(r).toEqual([
      { model: 'small', ok: true, detail: 'answered "ok" (21 tokens in, 4 out)' },
      { model: 'large', ok: true, detail: 'answered "ok" (21 tokens in, 4 out)' },
    ]);
    const same = await checkClaude({ ANTHROPIC_API_KEY: 'k', LLM_MODEL_MAP: '{"default":"only"}' }, () => client(() => 'ok'));
    expect(same.map((x) => x.model)).toEqual(['only']);
  });

  it('uses the default model names when LLM_MODEL_MAP is not set', async () => {
    const r = await checkClaude({ ANTHROPIC_API_KEY: 'k' }, () => client(() => 'ok'));
    expect(r.map((x) => x.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
  });

  it('reports a failing model and keeps checking the other; the key never appears in the message', async () => {
    const r = await checkClaude({ ANTHROPIC_API_KEY: 'k' }, () =>
      client((m) => (m === 'claude-haiku-5-5' ? new Error('401 invalid x-api-key sk-ant-svc-SECRETSECRET123') : 'ok')),
    );
    expect(r[0]).toMatchObject({ model: 'claude-haiku-5-5', ok: false });
    expect(r[0]!.detail).toContain('401 invalid x-api-key');
    expect(r[0]!.detail).not.toContain('SECRETSECRET');
    expect(r[1]).toMatchObject({ model: 'claude-sonnet-5-5', ok: true });
  });

  it('fails clearly without a key, and without calling anything', async () => {
    let called = false;
    const r = await checkClaude({}, () => ((called = true), client(() => 'ok')));
    expect(called).toBe(false);
    expect(r).toEqual([{ model: '(none)', ok: false, detail: expect.stringMatching(/ANTHROPIC_API_KEY is not set/) }]);
  });
});
