import { Brackets, IsNull, type DataSource, type Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import {
  PayloadEntity,
  isUniqueViolation,
  methodLogger,
  randomId,
  type Logger,
  type Payload,
  type PayloadStatus,
  type ProjectLeadsResponse,
} from '@opportunity-app/shared';

const MAX_ID_ATTEMPTS = 10;

export class PayloadRepository {
  private readonly repo: Repository<Payload>;

  constructor(ds: DataSource, private readonly baseLog: Logger) {
    this.repo = ds.getRepository(PayloadEntity);
  }

  /** Inserts a payload with status Created and a random int id (retried on collision). */
  async insert(payload: ProjectLeadsResponse, source: string, batchStart: Date): Promise<number> {
    const log = methodLogger(this.baseLog, 'PayloadRepository', 'insert');
    for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
      const id = randomId();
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

  /** Ids of rows waiting to be published: Created, or Publishing with lastupdate_date before staleBefore. */
  async findPublishableIds(staleBefore: Date): Promise<number[]> {
    const rows = await this.repo
      .createQueryBuilder('p')
      .select('p.id', 'id')
      .where(this.publishable(staleBefore))
      .orderBy('p.creation_date', 'ASC')
      .getRawMany<{ id: number }>();
    const ids = rows.map((r) => Number(r.id));
    methodLogger(this.baseLog, 'PayloadRepository', 'findPublishableIds').debug(
      { waiting: ids.length, staleBefore: staleBefore.toISOString() },
      'payload rows waiting to be published (Created, or Publishing past the stale time)',
    );
    return ids;
  }

  /**
   * Claims one row for publishing with a single conditional UPDATE, so two runs cannot claim the same row.
   * Returns the row if this caller won the claim, otherwise null.
   */
  async claim(id: number, staleBefore: Date): Promise<Payload | null> {
    const log = methodLogger(this.baseLog, 'PayloadRepository', 'claim');
    const res = await this.repo
      .createQueryBuilder()
      .update()
      .set({ status: 'Publishing', lastUpdateDate: new Date() })
      .where('id = :id', { id })
      .andWhere(this.publishable(staleBefore, ''))
      .execute();
    if ((res.affected ?? 0) !== 1) {
      log.debug({ id }, 'payload row not claimed: another run already holds it or it is no longer waiting');
      return null;
    }
    log.debug({ id }, 'payload row claimed, status set to Publishing');
    return this.repo.findOneBy({ id });
  }

  /** Sets the final publish status and lastupdate_date. */
  async setStatus(id: number, status: PayloadStatus): Promise<void> {
    await this.repo.update({ id }, { status, lastUpdateDate: new Date() });
    methodLogger(this.baseLog, 'PayloadRepository', 'setStatus').debug({ id, status }, 'payload status updated');
  }

  async findAll(): Promise<Payload[]> {
    return this.repo.find({ order: { creationDate: 'ASC', id: 'ASC' } });
  }

  private publishable(staleBefore: Date, alias = 'p.') {
    return new Brackets((qb) => {
      qb.where(`${alias}status = :created`, { created: 'Created' }).orWhere(
        `(${alias}status = :publishing AND ${alias}lastupdate_date < :staleBefore)`,
        { publishing: 'Publishing', staleBefore },
      );
    });
  }
}
