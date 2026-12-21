// Builds everything the public sources need: the model, the skill file, the output schema, the examples, the alert sink.
// Anything missing fails here, with a message that says what to set.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { methodLogger, type Logger } from '@opportunity-app/shared';
import type { Config } from '../config.js';
import { AnthropicLlmClient } from '../llm/anthropic.js';
import { FakeLlmClient } from '../llm/fake.js';
import type { LlmClient } from '../llm/types.js';
import { createAlertSink, type AlertSink } from './alerts.js';
import type { Example } from './mapper.js';
import { buildOutputSchema, type OutputSchema } from './schema.js';
import type { SecretProvider } from './secrets.js';
import { loadSkill, type Skill } from './skill.js';
import { LogTracer, type Tracer } from './tracer.js';

export interface PublicDeps {
  llm: LlmClient;
  schema: OutputSchema;
  skill: Skill;
  examples: Example[];
  alertSink: AlertSink;
  tracer: Tracer;
  /** fetch used to read the sites; local runs pass a fixture transport. */
  transport?: typeof fetch;
  /** Pause between retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

export interface DepsOverrides {
  transport?: typeof fetch;
  llm?: LlmClient;
  alertSink?: AlertSink;
}

export async function createPublicDeps(cfg: Config, secrets: SecretProvider, baseLog: Logger, overrides: DepsOverrides = {}): Promise<PublicDeps> {
  const log = methodLogger(baseLog, 'PublicDeps', 'createPublicDeps');
  const pub = cfg.publicSources;
  if (pub.mode === 'live' && !pub.contactEmail) throw new Error('CONTACT_EMAIL is required to read the public sites: it goes into the User-Agent of every request');

  let llm = overrides.llm;
  if (!llm) {
    if (cfg.llm.provider === 'fake') llm = new FakeLlmClient();
    else {
      const apiKey = cfg.llm.apiKey ?? (await secrets.get('ANTHROPIC_API_KEY'));
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic (set it in the env file, or use LLM_PROVIDER=fake for an offline run)');
      llm = new AnthropicLlmClient(apiKey);
    }
  }

  let yamlText: string;
  try {
    yamlText = await readFile(pub.apiYamlPath, 'utf8');
  } catch (err) {
    throw new Error(`API definition not found: ${pub.apiYamlPath} (set API_YAML_PATH)`, { cause: err });
  }
  const schema = buildOutputSchema(yamlText);
  const skill = await loadSkill(pub.skillPath);
  const examples = await loadExamples(pub.examplesDir);
  log.info(
    { provider: cfg.llm.provider, models: cfg.llm.models, mode: pub.mode, skill: skill.path, skillHash: skill.hash, examples: examples.map((e) => e.name) },
    'Public source dependencies ready: the skill file hash identifies the rule version every payload of this run was made with',
  );
  return { llm, schema, skill, examples, alertSink: overrides.alertSink ?? createAlertSink(pub.alertTarget, baseLog), tracer: new LogTracer(baseLog), transport: overrides.transport };
}

async function loadExamples(dir: string): Promise<Example[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const examples: Example[] = [];
  for (const n of names) {
    const e = JSON.parse(await readFile(join(dir, n), 'utf8')) as Partial<Example>;
    if (!e.input || !e.output) throw new Error(`Example ${n} must have "input" and "output"`);
    examples.push({ name: e.name ?? n.replace(/\.json$/, ''), input: e.input, output: e.output });
  }
  return examples;
}
