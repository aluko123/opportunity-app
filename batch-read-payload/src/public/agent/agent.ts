// The agent collector (source kind "agent"): Claude reads a site with tools instead of code written for that site.
//   get_source_config -> fetch_url (GuardedFetcher, allowed hosts only) -> submit_items, until Claude stops or a limit is hit.
// It returns the same RawRecords as every collector, so the change check, pre-filter, mapping, validation and storage are
// the ones the other sources use. Limits per source run: max_pages, max_steps and the token cap (LLM_MAX_TOKENS_PER_RUN).
import { methodLogger } from '@opportunity-app/shared';
import type { ContentBlock, ConverseRequest, LlmClient } from '../../llm/types.js';
import { TokenBudgetExceeded, type TokenBudget } from '../mapper.js';
import type { CollectResult, Collector } from '../records.js';
import type { Skill } from '../skill.js';
import type { Tracer } from '../tracer.js';
import { agentStartPrompt, agentSystemPrompt } from './prompt.js';
import { AgentSession, TOOL_SPECS, agentSettings } from './tools.js';

/** What runPublic gives the agent for one source run. */
export interface AgentRuntime {
  llm: LlmClient;
  model: string;
  /** Shared with the mapping step of the same source, so the cap covers both. */
  budget: TokenBudget;
  skill: Pick<Skill, 'textFor'>;
  tracer: Tracer;
  maxOutputTokens: number;
}

export const collectWithAgent: Collector = async (source, ctx): Promise<CollectResult> => {
  const log = methodLogger(ctx.log, 'Agent', 'collectWithAgent');
  const rt = ctx.agent;
  if (!rt) return { items: [], failures: ['The agent needs a model: no agent runtime was passed to the collector'] };
  if (!rt.llm.converse) return { items: [], failures: ['The configured LLM client does not support tools, so it cannot run the agent'] };
  let settings;
  try {
    settings = agentSettings(source);
  } catch (e) {
    return { items: [], failures: [e instanceof Error ? e.message : String(e)] };
  }
  const session = new AgentSession(source, settings, ctx);
  const system = agentSystemPrompt(rt.skill.textFor('agent', source.stateCode));
  const messages: ConverseRequest['messages'] = [{ role: 'user', content: [{ type: 'text', text: agentStartPrompt(source, settings, ctx) }] }];
  let steps = 0;
  let finished = false;
  const stepFailures: string[] = [];
  const startTokens = { in: rt.budget.inputTokens, out: rt.budget.outputTokens };
  while (steps < settings.maxSteps) {
    steps++;
    let res;
    try {
      res = await rt.tracer.span('agent_step', { source: source.name, step: steps }, () =>
        rt.llm.converse!({ model: rt.model, system, messages, tools: TOOL_SPECS, maxTokens: Math.min(rt.maxOutputTokens, 4096) }),
      );
    } catch (e) {
      // keep what was submitted before the model call failed
      stepFailures.push(`agent model call failed on step ${steps}: ${e instanceof Error ? e.message : String(e)}`);
      break;
    }
    rt.budget.add(res.inputTokens, res.outputTokens);
    messages.push({ role: 'assistant', content: res.content });
    const calls = res.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');
    log.debug({ step: steps, stopReason: res.stopReason, tools: calls.map((c) => c.name), inputTokens: res.inputTokens, outputTokens: res.outputTokens }, 'Agent step');
    if (calls.length === 0) {
      if (res.stopReason === 'max_tokens') stepFailures.push(`agent answer cut at the output token limit on step ${steps}`);
      else finished = true;
      break;
    }
    const results: ContentBlock[] = [];
    for (const c of calls) {
      const r = await session.run(c.name, c.input);
      results.push({ type: 'tool_result', toolUseId: c.id, content: r.content, isError: r.isError });
    }
    messages.push({ role: 'user', content: results });
    if (rt.budget.used > rt.budget.limit) {
      stepFailures.push(new TokenBudgetExceeded(rt.budget.limit, rt.budget.used).message);
      break;
    }
  }
  if (!finished && stepFailures.length === 0) stepFailures.push(`agent stopped at the step limit (${settings.maxSteps}) before it finished`);
  const items = [...session.items.values()];
  const failures = [...session.failures, ...stepFailures.map((f) => `${f}; kept ${items.length} submitted item(s)`)];
  log.info(
    {
      steps, finished, pages: session.pagesFetched, submitted: items.length, failures: failures.length,
      tokensIn: rt.budget.inputTokens - startTokens.in, tokensOut: rt.budget.outputTokens - startTokens.out, model: rt.model,
    },
    `Agent ${finished ? 'finished' : 'stopped'}: ${session.pagesFetched} page(s) read, ${items.length} item(s) submitted in ${steps} step(s)`,
  );
  return { items, failures };
};
