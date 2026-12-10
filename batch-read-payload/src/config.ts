import { LEAD_QUEUE_NAME, isLocalHost, loadDbConfig, positiveInt, redactUrl, type DbConfig } from '@opportunity-app/shared';

export const REAL_CC_BASE_URL = 'https://api.io.constructconnect.com/ccpi/v2';
export const MOCK_CC_BASE_URL = 'http://localhost:4010/ccpi/v2';

export interface Config extends DbConfig {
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

  return {
    ...db,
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

/** Config safe to log (secrets masked). */
export function redactConfig(c: Config): Record<string, unknown> {
  return { ...c, apiKey: c.apiKey ? `***${c.apiKey.slice(-2)}` : '', databaseUrl: redactUrl(c.databaseUrl) };
}
