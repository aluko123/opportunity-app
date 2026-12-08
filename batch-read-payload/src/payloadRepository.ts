import { randomInt } from 'node:crypto';
import { IsNull, QueryFailedError, type DataSource, type Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { PayloadEntity, type Payload } from './entities/payload.js';
import { methodLogger, type Logger } from './logger.js';
import type { ProjectLeadsResponse } from './types.js';

const MAX_INT4 = 2_147_483_647;
const MAX_ID_ATTEMPTS = 10;

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const code = (err.driverError as { code?: string } | undefined)?.code;
  return code === '23505' || /duplicate key|unique/i.test(err.message);
}

export class PayloadRepository {
  private readonly repo: Repository<Payload>;

  constructor(ds: DataSource, private readonly baseLog: Logger) {
    this.repo = ds.getRepository(PayloadEntity);
  }

  /** Inserts a payload with status Created and a random int id (retried on collision). */
  async insert(payload: ProjectLeadsResponse, source: string, batchStart: Date): Promise<number> {
    const log = methodLogger(this.baseLog, 'PayloadRepository', 'insert');
    for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
      const id = randomInt(1, MAX_INT4);
      const now = new Date();
      try {
        const row: Payload = {
          id,
          payload,
          source,
          status: 'Created',
          creationDate: now,
          lastUpdateDate: now,
          batchStartTime: batchStart,
          batchEndTime: null,
        };
        // jsonb column: TypeORM's deep-partial type cannot express the open-ended API payload, so cast the full row.
        await this.repo.insert(row as QueryDeepPartialEntity<Payload>);
        log.debug({ id, source, rows: payload.results.length }, 'payload row inserted with status Created');
        return id;
      } catch (err) {
        if (isUniqueViolation(err)) {
          log.warn({ id, attempt }, 'random id collision on insert, retrying with a new id');
          continue;
        }
        throw err;
      }
    }
    throw new Error(`Could not allocate a unique payload id after ${MAX_ID_ATTEMPTS} attempts`);
  }

  /** Sets batch_end_time on every row of the batch that is still open. Returns rows updated. */
  async markBatchEnd(batchStart: Date, batchEnd: Date): Promise<number> {
    const res = await this.repo.update(
      { batchStartTime: batchStart, batchEndTime: IsNull() },
      { batchEndTime: batchEnd, lastUpdateDate: batchEnd },
    );
    const affected = res.affected ?? 0;
    methodLogger(this.baseLog, 'PayloadRepository', 'markBatchEnd').debug({ rowsClosed: affected }, 'open payload rows closed for batch');
    return affected;
  }

  async findAll(): Promise<Payload[]> {
    return this.repo.find({ order: { creationDate: 'ASC', id: 'ASC' } });
  }
}
