import {
  PublicSourceEntity,
  RawItemEntity,
  SkippedItemEntity,
  SourceAlertEntity,
  SourceRunEntity,
  SourceStateEntity,
  isUniqueViolation,
  randomId,
  type PublicSource,
  type SourceRun,
  type SourceState,
} from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';

/** Reads and writes the public source tables. */
export class SourceRepository {
  constructor(private readonly ds: DataSource) {}

  /**
   * Enabled sources for the states enabled for public sources. A source of state 'US' (national) runs once
   * when at least one state is enabled; a state source runs only when its own state is enabled.
   */
  async enabledSources(publicStates: string[], only?: string[]): Promise<PublicSource[]> {
    if (publicStates.length === 0) return [];
    const all = await this.ds.getRepository(PublicSourceEntity).find({ where: { enabled: true }, order: { id: 'ASC' } });
    const states = new Set(publicStates.map((s) => s.toUpperCase()));
    const names = only?.length ? new Set(only) : null;
    return all.filter((s) => (s.stateCode.trim().toUpperCase() === 'US' || states.has(s.stateCode.trim().toUpperCase())) && (!names || names.has(s.name)));
  }

  /** source_item_id -> content hash of every stored record of the source (the change check). */
  async knownItems(sourceId: number): Promise<Map<string, string>> {
    const rows = await this.ds.getRepository(RawItemEntity).find({ where: { sourceId }, select: { sourceItemId: true, contentHash: true } });
    return new Map(rows.map((r) => [r.sourceItemId, r.contentHash]));
  }

  async saveRawItems(sourceId: number, items: { id: string; hash: string }[], at: Date): Promise<void> {
    if (items.length === 0) return;
    await this.ds.getRepository(RawItemEntity).save(items.map((i) => ({ sourceId, sourceItemId: i.id, contentHash: i.hash, fetchedAt: at })), { chunk: 200 });
  }

  async addSkipped(rows: { sourceId: number; sourceItemId: string; reason: string; title: string; runId: string }[], at: Date): Promise<void> {
    if (rows.length === 0) return;
    await this.ds.getRepository(SkippedItemEntity).insert(rows.map((r) => ({ ...r, title: r.title.slice(0, 200), createdAt: at })));
  }

  async getState(sourceId: number): Promise<SourceState> {
    const found = await this.ds.getRepository(SourceStateEntity).findOneBy({ sourceId });
    return found ?? { sourceId, lastSuccess: null, consecutiveFailures: 0, lastError: null };
  }

  async saveState(state: SourceState): Promise<void> {
    await this.ds.getRepository(SourceStateEntity).save(state);
  }

  async recordRun(run: Omit<SourceRun, 'id'>): Promise<number> {
    return this.insertWithRandomId((id) => this.ds.getRepository(SourceRunEntity).insert({ ...run, id } as QueryDeepPartialEntity<SourceRun>));
  }

  async addAlert(alert: { sourceId: number; consecutiveFailures: number; message: string; at: Date }): Promise<number> {
    return this.insertWithRandomId((id) =>
      this.ds.getRepository(SourceAlertEntity).insert({ id, sourceId: alert.sourceId, createdAt: alert.at, consecutiveFailures: alert.consecutiveFailures, message: alert.message }),
    );
  }

  private async insertWithRandomId(insert: (id: number) => Promise<unknown>): Promise<number> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const id = randomId();
      try {
        await insert(id);
        return id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error('Could not allocate a unique id after 10 attempts');
  }
}
