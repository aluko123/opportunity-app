export const PROFILES = ['local', 'dev', 'prod'] as const;
export type Profile = (typeof PROFILES)[number];

export const REAL_CC_BASE_URL = 'https://api.io.constructconnect.com/ccpi/v2';
export const MOCK_CC_BASE_URL = 'http://localhost:4010/ccpi/v2';

export interface Config {
  /** local = mock API + in-memory DB. dev / prod = real ConstructConnect API + real PostgreSQL. */
  profile: Profile;
  dbMode: 'memory' | 'postgres';
  databaseUrl?: string;
  dbSsl: boolean;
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
}

function int(env: NodeJS.ProcessEnv, name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return n;
}

export function parseProfile(raw: string | undefined): Profile {
  if (!raw) throw new Error(`APP_PROFILE is required: one of ${PROFILES.join(', ')}`);
  if (!(PROFILES as readonly string[]).includes(raw)) {
    throw new Error(`APP_PROFILE must be one of ${PROFILES.join(', ')}, got "${raw}"`);
  }
  return raw as Profile;
}

function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    throw new Error(`CC_BASE_URL is not a valid URL: "${url}"`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const profile = parseProfile(env.APP_PROFILE);
  const local = profile === 'local';

  let baseUrl: string;
  let apiKey: string;
  if (local) {
    // local always uses the mock API and the in-memory database.
    baseUrl = env.CC_BASE_URL || MOCK_CC_BASE_URL;
    if (!isLocalHost(baseUrl)) {
      throw new Error(`APP_PROFILE=local only talks to the local mock API; CC_BASE_URL "${baseUrl}" is not localhost. Use APP_PROFILE=dev for the real API.`);
    }
    apiKey = env.CC_API_KEY || 'local-mock-key';
  } else {
    baseUrl = env.CC_BASE_URL || REAL_CC_BASE_URL;
    if (isLocalHost(baseUrl)) {
      throw new Error(`APP_PROFILE=${profile} must call the real ConstructConnect API; CC_BASE_URL "${baseUrl}" points at localhost (the mock).`);
    }
    if (!env.CC_API_KEY) throw new Error(`CC_API_KEY is required when APP_PROFILE=${profile}`);
    if (!env.DATABASE_URL) throw new Error(`DATABASE_URL is required when APP_PROFILE=${profile}`);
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
    profile,
    dbMode: local ? 'memory' : 'postgres',
    databaseUrl: local ? undefined : env.DATABASE_URL,
    // Azure Database for PostgreSQL requires TLS, so it is on by default outside local.
    dbSsl: local ? false : env.DB_SSL !== 'false',
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    pageSize: int(env, 'CC_PAGE_SIZE', 25),
    maxPages: int(env, 'CC_MAX_PAGES', 100),
    updatedAfter: env.CC_UPDATED_AFTER || undefined,
    expand: env.CC_EXPAND ? env.CC_EXPAND.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    filters,
    maxRetries: int(env, 'CC_MAX_RETRIES', 3),
    requestTimeoutMs: int(env, 'CC_TIMEOUT_MS', 30000),
    source: 'cc',
  };
}

/** Config safe to log (secrets masked). */
export function redactConfig(c: Config): Record<string, unknown> {
  return {
    ...c,
    apiKey: c.apiKey ? `***${c.apiKey.slice(-2)}` : '',
    databaseUrl: c.databaseUrl ? c.databaseUrl.replace(/\/\/[^@]*@/, '//***@') : undefined,
  };
}
