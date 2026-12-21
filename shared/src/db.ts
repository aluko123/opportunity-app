import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DataSource, type Logger as OrmLogger } from 'typeorm';
import type { DbConfig } from './config.js';
import { RULE_AUDIT_ENTITIES } from './entities/audit.js';
import { LeadEntity } from './entities/lead.js';
import { LeadFieldChangeEntity } from './entities/leadChange.js';
import { PayloadEntity } from './entities/payload.js';
import { PUBLIC_SOURCE_ENTITIES } from './entities/publicSources.js';
import { RULE_CONFIG_ENTITIES } from './entities/rules.js';
import type { Logger } from './logger.js';

/** opportunity-app/db/schema.sql, resolved from both shared/src (tsx) and shared/dist (built). */
export const SCHEMA_SQL_PATH = fileURLToPath(new URL('../../db/schema.sql', import.meta.url));
/** opportunity-app/db/rules_data.sql: rules engine configuration data. */
export const RULES_DATA_SQL_PATH = fileURLToPath(new URL('../../db/rules_data.sql', import.meta.url));
/** opportunity-app/db/public_sources_data.sql: source types by state and the public sources. */
export const PUBLIC_SOURCES_DATA_SQL_PATH = fileURLToPath(new URL('../../db/public_sources_data.sql', import.meta.url));

export interface CreateDataSourceOptions {
  /** In-memory database only: extra SQL files applied after schema.sql and rules_data.sql (e.g. local mock seed data). */
  extraSqlFiles?: string[];
}

/** Sends TypeORM logs to pino. Queries go to debug with the parameter count only (payloads are large). */
class PinoOrmLogger implements OrmLogger {
  constructor(private readonly pino: Logger) {}
  logQuery(query: string, parameters?: unknown[]) {
    this.pino.debug({ query, paramCount: parameters?.length ?? 0 }, 'SQL');
  }
  logQueryError(error: string | Error, query: string, parameters?: unknown[]) {
    this.pino.error({ err: error instanceof Error ? error.message : error, query, paramCount: parameters?.length ?? 0 }, 'SQL failed');
  }
  logQuerySlow(time: number, query: string) {
    this.pino.warn({ timeMs: time, query }, 'Slow SQL');
  }
  logSchemaBuild(message: string) {
    this.pino.debug(message);
  }
  logMigration(message: string) {
    this.pino.info(message);
  }
  log(level: 'log' | 'info' | 'warn', message: unknown) {
    if (level === 'warn') this.pino.warn({ message }, 'TypeORM');
    else this.pino.debug({ message }, 'TypeORM');
  }
}

/**
 * local profile: in-memory pg-mem with db/schema.sql and db/rules_data.sql and db/public_sources_data.sql applied automatically, or a localhost PostgreSQL
 * when LOCAL_DB=postgres (both files run manually).
 * dev / prod: real PostgreSQL via DATABASE_URL. The schema must already exist (run db/schema.sql manually).
 */
export async function createDataSource(
  cfg: DbConfig,
  log: Logger,
  options: CreateDataSourceOptions = {},
): Promise<DataSource> {
  const common = {
    type: 'postgres' as const,
    entities: [PayloadEntity, LeadEntity, LeadFieldChangeEntity, ...RULE_CONFIG_ENTITIES, ...RULE_AUDIT_ENTITIES, ...PUBLIC_SOURCE_ENTITIES],
    synchronize: false,
    migrationsRun: false,
    logger: new PinoOrmLogger(log),
    logging: ['query', 'error', 'warn', 'schema'] as ('query' | 'error' | 'warn' | 'schema')[],
    maxQueryExecutionTime: 2000,
  };

  if (cfg.dbMode === 'memory') {
    if (cfg.profile !== 'local') throw new Error(`In-memory database is only allowed with APP_PROFILE=local (got ${cfg.profile})`);
    let newDb: typeof import('pg-mem').newDb;
    try {
      ({ newDb } = await import('pg-mem'));
    } catch (err) {
      throw new Error('pg-mem is not installed. APP_PROFILE=local needs dev dependencies (npm install); the production image does not include them.', { cause: err });
    }
    const mem = newDb();
    // TypeORM calls these on connect; pg-mem does not implement them.
    mem.public.registerFunction({ name: 'current_database', implementation: () => 'local' });
    mem.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 16 (pg-mem)' });
    const sqlFiles = [SCHEMA_SQL_PATH, RULES_DATA_SQL_PATH, PUBLIC_SOURCES_DATA_SQL_PATH, ...(options.extraSqlFiles ?? [])];
    for (const file of sqlFiles) mem.public.none(await readFile(file, 'utf8'));
    log.info({ sqlFiles }, 'Using in-memory PostgreSQL (pg-mem); schema and rules data applied. Data is lost when the process exits.');
    const ds = (await mem.adapters.createTypeormDataSource(common)) as DataSource;
    await ds.initialize();
    return ds;
  }

  const target = cfg.databaseUrl ? new URL(cfg.databaseUrl) : undefined;
  log.info({ host: target?.hostname, database: target?.pathname.slice(1), ssl: cfg.dbSsl }, 'Using PostgreSQL');
  const ds = new DataSource({
    ...common,
    url: cfg.databaseUrl,
    ssl: cfg.dbSsl ? { rejectUnauthorized: true } : false,
    poolSize: 5,
  });
  await ds.initialize();
  await assertSchema(ds);
  return ds;
}

/** Fails fast with a clear message if db/schema.sql has not been run. */
async function assertSchema(ds: DataSource): Promise<void> {
  for (const table of ['payload', 'lead', 'lead_field_change', 'qualification_rule', 'scoring_rule', 'calculated_field', 'rule_evaluation', 'rule_evaluation_detail', 'public_source', 'source_state', 'source_run', 'raw_item', 'skipped_item', 'source_alert']) {
    const rows = (await ds.query(`SELECT to_regclass($1) AS t`, [`public.${table}`])) as { t: string | null }[];
    if (!rows[0]?.t) {
      throw new Error(`Table "${table}" does not exist. Run db/schema.sql against this database first (psql "$DATABASE_URL" -f db/schema.sql); an older database also needs db/migrations/001_lead_push_columns.sql, 002_public_sources_and_lead_identity.sql, 003_lead_source_hashes.sql and 004_agent_sources.sql.`);
    }
  }
}
