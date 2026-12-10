import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DataSource, type Logger as OrmLogger } from 'typeorm';
import type { DbConfig } from './config.js';
import { LeadEntity } from './entities/lead.js';
import { PayloadEntity } from './entities/payload.js';
import type { Logger } from './logger.js';

/** opportunity-app/db/schema.sql, resolved from both shared/src (tsx) and shared/dist (built). */
export const SCHEMA_SQL_PATH = fileURLToPath(new URL('../../db/schema.sql', import.meta.url));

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
 * local profile: in-memory pg-mem with db/schema.sql applied automatically.
 * dev / prod: real PostgreSQL via DATABASE_URL. The schema must already exist (run db/schema.sql manually).
 */
export async function createDataSource(
  cfg: DbConfig,
  log: Logger,
): Promise<DataSource> {
  const common = {
    type: 'postgres' as const,
    entities: [PayloadEntity, LeadEntity],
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
    const sql = await readFile(SCHEMA_SQL_PATH, 'utf8');
    mem.public.none(sql);
    log.info({ schema: SCHEMA_SQL_PATH }, 'Using in-memory PostgreSQL (pg-mem); schema applied. Data is lost when the process exits.');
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
  for (const table of ['payload', 'lead']) {
    const rows = (await ds.query(`SELECT to_regclass($1) AS t`, [`public.${table}`])) as { t: string | null }[];
    if (!rows[0]?.t) {
      throw new Error(`Table "${table}" does not exist. Run db/schema.sql against this database first (psql "$DATABASE_URL" -f db/schema.sql).`);
    }
  }
}
