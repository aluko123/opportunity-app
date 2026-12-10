// Profile and database settings used by every component.

export const PROFILES = ['local', 'dev', 'prod'] as const;
export type Profile = (typeof PROFILES)[number];

export interface DbConfig {
  /** local = in-memory DB (local-runner only). dev / prod = real PostgreSQL. */
  profile: Profile;
  dbMode: 'memory' | 'postgres';
  databaseUrl?: string;
  dbSsl: boolean;
}

export function parseProfile(raw: string | undefined): Profile {
  if (!raw) throw new Error(`APP_PROFILE is required: one of ${PROFILES.join(', ')}`);
  if (!(PROFILES as readonly string[]).includes(raw)) {
    throw new Error(`APP_PROFILE must be one of ${PROFILES.join(', ')}, got "${raw}"`);
  }
  return raw as Profile;
}

/** Positive integer env var with a default. */
export function positiveInt(env: NodeJS.ProcessEnv, name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return n;
}

/** True when the URL points at this machine. `name` is used in the error for an invalid URL. */
export function isLocalHost(url: string, name = 'URL'): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    throw new Error(`${name} is not a valid URL: "${url}"`);
  }
}

/** local: in-memory DB, DATABASE_URL ignored. dev / prod: DATABASE_URL required, TLS on unless DB_SSL=false. */
export function loadDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const profile = parseProfile(env.APP_PROFILE);
  if (profile === 'local') return { profile, dbMode: 'memory', databaseUrl: undefined, dbSsl: false };
  if (!env.DATABASE_URL) throw new Error(`DATABASE_URL is required when APP_PROFILE=${profile}`);
  // Azure Database for PostgreSQL requires TLS, so it is on by default outside local.
  return { profile, dbMode: 'postgres', databaseUrl: env.DATABASE_URL, dbSsl: env.DB_SSL !== 'false' };
}

/** Database URL safe to log (credentials masked). */
export function redactUrl(url: string | undefined): string | undefined {
  return url ? url.replace(/\/\/[^@]*@/, '//***@') : undefined;
}
