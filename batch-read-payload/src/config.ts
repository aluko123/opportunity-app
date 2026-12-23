import { fileURLToPath } from 'node:url';
import { LEAD_QUEUE_NAME, isLocalHost, loadDbConfig, positiveInt, redactUrl, type DbConfig } from '@opportunity-app/shared';

export const REAL_CC_BASE_URL = 'https://api.io.constructconnect.com/ccpi/v2';
export const MOCK_CC_BASE_URL = 'http://localhost:4010/ccpi/v2';

/** Package root: one level above src/ (tsx) and dist/ (built). */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const inPackage = (relative: string) => fileURLToPath(new URL(`../${relative}`, import.meta.url));

export interface LlmConfig {
  /** anthropic = Claude through the Anthropic API. fake = deterministic canned answers (tests, offline runs). */
  provider: 'anthropic' | 'fake';
  /** Required for provider anthropic; checked when the public sources start, not when the config loads. */
  apiKey?: string;
  /** Model names come from config, never from code: `default` for every call, `escalate` after a validation failure. */
  /** default maps records, escalate retries a failed batch, agent reads the sites of kind "agent". */
  models: { default: string; escalate: string; agent: string };
  /** Hard cap on the tokens one source may use in one run (input + output). The source is aborted, not the run. */
  maxTokensPerRun: number;
  maxOutputTokens: number;
  /** Records sent to Claude in one call. */
  batchSize: number;
}

export interface PublicSourcesConfig {
  /** fixture = local fixture files (profile local only, the default there). live = the real sites. dev / prod are always live. */
  mode: 'fixture' | 'live';
  /** Days of history asked from each source. */
  windowDays: number;
  /** Goes into the User-Agent of every request; the SEC requires a real contact. Required for live runs. */
  contactEmail?: string;
  /** Business rules and mapping notes for Claude (written by another team). */
  skillPath: string;
  /** The ConstructConnect API definition the output schema is generated from. */
  apiYamlPath: string;
  /** Few-shot examples: *.json files with { input, output }. */
  examplesDir: string;
  /** Run only these sources (names), for testing one source. */
  only?: string[];
  /** Look up missing owners and coordinates in public registers (lookup.ts). Default: on for live runs, off with fixtures. */
  lookups: boolean;
  /** Sources processed at the same time. */
  concurrency: number;
  /** Pause between two requests to the same host. */
  minIntervalSeconds: number;
  requestTimeoutMs: number;
  maxRetries: number;
  /** Failures in a row before the admin is alerted. */
  consecutiveFailuresBeforeAlert: number;
  /** console, or file:<path> (one JSON line per alert). */
  alertTarget: string;
}

export interface Config extends DbConfig {
  /** Limit the run to these states (territory_state still decides whether each is enabled). */
  onlyStates?: string[];
  llm: LlmConfig;
  publicSources: PublicSourcesConfig;
  baseUrl: string;
  apiKey: string;
  pageSize: number;
  maxPages: number;
  updatedAfter?: string;
  expand?: string[];
  filters?: Record<string, unknown>;
  maxRetries: number;
  requestTimeoutMs: number;
  source: string;
  /** local = in-memory queue supplied by local-runner. dev / prod = Azure Service Bus. */
  queueMode: 'memory' | 'servicebus';
  /** e.g. sbns-oie-dev (".servicebus.windows.net" is added if missing). Required for dev / prod. */
  serviceBusNamespace?: string;
  serviceBusQueue: string;
  /** A payload stuck in Publishing longer than this may be claimed again. */
  publishStaleMinutes: number;
}

/**
 * local: mock API (localhost only), in-memory DB, in-memory queue; never connects to Azure.
 * dev / prod: real API, real PostgreSQL, Azure Service Bus.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const db = loadDbConfig(env);
  const { profile } = db;
  const local = profile === 'local';

  let baseUrl: string;
  let apiKey: string;
  if (local) {
    baseUrl = env.CC_BASE_URL || MOCK_CC_BASE_URL;
    if (!isLocalHost(baseUrl, 'CC_BASE_URL')) {
      throw new Error(`APP_PROFILE=local only talks to the local mock API; CC_BASE_URL "${baseUrl}" is not localhost. Use APP_PROFILE=dev for the real API.`);
    }
    apiKey = env.CC_API_KEY || 'local-mock-key';
    if (env.SERVICE_BUS_NAMESPACE) {
      throw new Error('APP_PROFILE=local uses the in-memory queue and never connects to Azure; unset SERVICE_BUS_NAMESPACE or use APP_PROFILE=dev.');
    }
  } else {
    baseUrl = env.CC_BASE_URL || REAL_CC_BASE_URL;
    if (isLocalHost(baseUrl, 'CC_BASE_URL')) {
      throw new Error(`APP_PROFILE=${profile} must call the real ConstructConnect API; CC_BASE_URL "${baseUrl}" points at localhost (the mock).`);
    }
    if (!env.CC_API_KEY) throw new Error(`CC_API_KEY is required when APP_PROFILE=${profile}`);
    if (!env.SERVICE_BUS_NAMESPACE) throw new Error(`SERVICE_BUS_NAMESPACE is required when APP_PROFILE=${profile} (e.g. sbns-oie-${profile})`);
    apiKey = env.CC_API_KEY;
  }

  let filters: Record<string, unknown> | undefined;
  if (env.CC_FILTERS) {
    try {
      filters = JSON.parse(env.CC_FILTERS) as Record<string, unknown>;
    } catch {
      throw new Error('CC_FILTERS must be valid JSON');
    }
  }

  const modelMap = parseModelMap(env.LLM_MODEL_MAP);
  const provider = env.LLM_PROVIDER ?? 'anthropic';
  if (provider !== 'anthropic' && provider !== 'fake') throw new Error(`LLM_PROVIDER must be "anthropic" or "fake", got "${provider}"`);
  // Public sites: the in-memory database always uses the fixture files; a real PostgreSQL (local:pg, dev, prod) reads the
  // real sites. local:pg may set PUBLIC_SOURCES_MODE=fixture to work offline.
  const memory = db.dbMode === 'memory';
  const mode = memory ? 'fixture' : local ? (env.PUBLIC_SOURCES_MODE ?? 'live') : 'live';
  if (mode !== 'fixture' && mode !== 'live') throw new Error(`PUBLIC_SOURCES_MODE must be "fixture" or "live", got "${mode}"`);
  if (memory && env.PUBLIC_SOURCES_MODE === 'live') throw new Error('The in-memory database uses the fixture files; run with LOCAL_DB=postgres (npm run local:pg) to read the real public sites.');
  if (!local && env.PUBLIC_SOURCES_MODE === 'fixture') throw new Error(`APP_PROFILE=${profile} reads the real sites; PUBLIC_SOURCES_MODE=fixture is only for APP_PROFILE=local.`);

  return {
    ...db,
    onlyStates: csv(env.ONLY_STATES)?.map((s) => s.toUpperCase()),
    llm: {
      provider,
      apiKey: env.ANTHROPIC_API_KEY || undefined,
      models: modelMap,
      maxTokensPerRun: positiveInt(env, 'LLM_MAX_TOKENS_PER_RUN', 300_000),
      maxOutputTokens: positiveInt(env, 'LLM_MAX_OUTPUT_TOKENS', 16_000),
      batchSize: positiveInt(env, 'LLM_BATCH_SIZE', 8),
    },
    publicSources: {
      mode,
      windowDays: positiveInt(env, 'WINDOW_DAYS', 10),
      contactEmail: env.CONTACT_EMAIL || undefined,
      skillPath: env.SKILL_PATH || inPackage('skills/public-source-leads/SKILL.md'),
      apiYamlPath: env.API_YAML_PATH || inPackage('config/project-intelligence-v2-api.yaml'),
      examplesDir: env.EXAMPLES_DIR || inPackage('config/examples'),
      only: csv(env.PUBLIC_ONLY),
      lookups: onOff(env, 'PUBLIC_LOOKUPS', mode === 'live'),
      concurrency: positiveInt(env, 'PUBLIC_CONCURRENCY', 2),
      minIntervalSeconds: Number(env.PUBLIC_MIN_INTERVAL_SECONDS ?? 1),
      requestTimeoutMs: positiveInt(env, 'PUBLIC_TIMEOUT_MS', 30_000),
      maxRetries: positiveInt(env, 'PUBLIC_MAX_RETRIES', 2),
      consecutiveFailuresBeforeAlert: positiveInt(env, 'ALERT_AFTER_FAILURES', 2),
      alertTarget: env.ADMIN_ALERT_TARGET || 'console',
    },
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    pageSize: positiveInt(env, 'CC_PAGE_SIZE', 25),
    maxPages: positiveInt(env, 'CC_MAX_PAGES', 100),
    updatedAfter: env.CC_UPDATED_AFTER || undefined,
    expand: env.CC_EXPAND ? env.CC_EXPAND.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    filters,
    maxRetries: positiveInt(env, 'CC_MAX_RETRIES', 3),
    requestTimeoutMs: positiveInt(env, 'CC_TIMEOUT_MS', 30000),
    source: 'cc',
    queueMode: local ? 'memory' : 'servicebus',
    serviceBusNamespace: local ? undefined : env.SERVICE_BUS_NAMESPACE,
    serviceBusQueue: env.SERVICE_BUS_QUEUE || LEAD_QUEUE_NAME,
    publishStaleMinutes: positiveInt(env, 'PUBLISH_STALE_MINUTES', 30),
  };
}

const csv = (v: string | undefined): string[] | undefined => {
  const list = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
};

function onOff(env: Record<string, string | undefined>, name: string, fallback: boolean): boolean {
  const v = env[name];
  if (v === undefined || v === '') return fallback;
  if (v === 'on' || v === 'off') return v === 'on';
  throw new Error(`${name} must be "on" or "off", got "${v}"`);
}

export function parseModelMap(raw: string | undefined): { default: string; escalate: string; agent: string } {
  const fallback = { default: 'claude-haiku-5-5', escalate: 'claude-sonnet-5-5', agent: 'claude-sonnet-5-5' };
  if (!raw) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error('LLM_MODEL_MAP must be JSON like {"default":"claude-haiku-5-5","escalate":"claude-sonnet-5-5","agent":"claude-sonnet-5-5"}', { cause: err });
  }
  const m = parsed as Record<string, unknown>;
  const def = m.default ?? fallback.default;
  const esc = m.escalate ?? def;
  const agent = m.agent ?? esc;
  if ([def, esc, agent].some((x) => typeof x !== 'string' || !x)) throw new Error('LLM_MODEL_MAP "default", "escalate" and "agent" must be model names');
  return { default: def as string, escalate: esc as string, agent: agent as string };
}

/** Config safe to log (secrets masked). */
export function redactConfig(c: Config): Record<string, unknown> {
  return {
    ...c,
    apiKey: c.apiKey ? `***${c.apiKey.slice(-2)}` : '',
    llm: { ...c.llm, apiKey: c.llm.apiKey ? '***' : undefined },
    databaseUrl: redactUrl(c.databaseUrl),
  };
}

export { PACKAGE_ROOT };
