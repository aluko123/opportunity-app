import { EntitySchema } from 'typeorm';

// Public source tables (db/schema.sql). Keep in sync with db/schema.sql.

export interface PublicSourceType {
  id: number;
  sourceType: string;
  stateCode: string;
  examples: string | null;
  collectionMethod: string | null;
  reveals: string | null;
  enabled: boolean;
}
export const PublicSourceTypeEntity = new EntitySchema<PublicSourceType>({
  name: 'PublicSourceType',
  tableName: 'public_source_type',
  columns: {
    id: { type: 'integer', primary: true },
    sourceType: { name: 'source_type', type: 'text' },
    stateCode: { name: 'state_code', type: 'char', length: 2 },
    examples: { type: 'text', nullable: true },
    collectionMethod: { name: 'collection_method', type: 'text', nullable: true },
    reveals: { type: 'text', nullable: true },
    enabled: { type: 'boolean' },
  },
});

export type SourceKind = 'arcgis' | 'socrata' | 'legistar' | 'edgar' | 'rss' | 'page_check' | 'agent' | 'tabs';
export type SourceQuality = 'record' | 'news' | 'social';

export interface PublicSource {
  id: number;
  name: string;
  sourceType: string;
  /** MO, AR, TN, TX or US (national). */
  stateCode: string;
  area: string | null;
  kind: SourceKind;
  method: string | null;
  url: string | null;
  quality: SourceQuality;
  config: Record<string, unknown>;
  enabled: boolean;
  disabledReason: string | null;
}
export const PublicSourceEntity = new EntitySchema<PublicSource>({
  name: 'PublicSource',
  tableName: 'public_source',
  columns: {
    id: { type: 'integer', primary: true },
    name: { type: 'text', unique: true },
    sourceType: { name: 'source_type', type: 'text' },
    stateCode: { name: 'state_code', type: 'char', length: 2 },
    area: { type: 'text', nullable: true },
    kind: { type: 'text' },
    method: { type: 'text', nullable: true },
    url: { type: 'text', nullable: true },
    quality: { type: 'text' },
    config: { type: 'jsonb' },
    enabled: { type: 'boolean' },
    disabledReason: { name: 'disabled_reason', type: 'text', nullable: true },
  },
});

export interface SourceState {
  sourceId: number;
  lastSuccess: Date | null;
  consecutiveFailures: number;
  lastError: string | null;
}
export const SourceStateEntity = new EntitySchema<SourceState>({
  name: 'SourceState',
  tableName: 'source_state',
  columns: {
    sourceId: { name: 'source_id', type: 'integer', primary: true },
    lastSuccess: { name: 'last_success', type: 'timestamptz', nullable: true },
    consecutiveFailures: { name: 'consecutive_failures', type: 'integer', default: 0 },
    lastError: { name: 'last_error', type: 'text', nullable: true },
  },
});

export interface SourceRun {
  id: number;
  runId: string;
  sourceId: number;
  runTime: Date;
  status: 'ok' | 'failed';
  itemsFound: number;
  itemsUnchanged: number;
  itemsKept: number;
  itemsSkipped: number;
  failures: string[];
  llmTokensIn: number;
  llmTokensOut: number;
  durationMs: number;
}
export const SourceRunEntity = new EntitySchema<SourceRun>({
  name: 'SourceRun',
  tableName: 'source_run',
  columns: {
    id: { type: 'integer', primary: true },
    runId: { name: 'run_id', type: 'text' },
    sourceId: { name: 'source_id', type: 'integer' },
    runTime: { name: 'run_time', type: 'timestamptz' },
    status: { type: 'text' },
    itemsFound: { name: 'items_found', type: 'integer' },
    itemsUnchanged: { name: 'items_unchanged', type: 'integer' },
    itemsKept: { name: 'items_kept', type: 'integer' },
    itemsSkipped: { name: 'items_skipped', type: 'integer' },
    failures: { type: 'jsonb' },
    llmTokensIn: { name: 'llm_tokens_in', type: 'integer' },
    llmTokensOut: { name: 'llm_tokens_out', type: 'integer' },
    durationMs: { name: 'duration_ms', type: 'integer' },
  },
});

export interface RawItem {
  sourceId: number;
  sourceItemId: string;
  contentHash: string;
  fetchedAt: Date;
}
export const RawItemEntity = new EntitySchema<RawItem>({
  name: 'RawItem',
  tableName: 'raw_item',
  columns: {
    sourceId: { name: 'source_id', type: 'integer', primary: true },
    sourceItemId: { name: 'source_item_id', type: 'text', primary: true },
    contentHash: { name: 'content_hash', type: 'text' },
    fetchedAt: { name: 'fetched_at', type: 'timestamptz' },
  },
});

export interface SkippedItem {
  id?: string; // BIGSERIAL, assigned by the database
  sourceId: number;
  sourceItemId: string;
  reason: string;
  title: string | null;
  runId: string;
  createdAt: Date;
}
export const SkippedItemEntity = new EntitySchema<SkippedItem>({
  name: 'SkippedItem',
  tableName: 'skipped_item',
  columns: {
    id: { type: 'bigint', primary: true, generated: 'increment' },
    sourceId: { name: 'source_id', type: 'integer' },
    sourceItemId: { name: 'source_item_id', type: 'text' },
    reason: { type: 'text' },
    title: { type: 'text', nullable: true },
    runId: { name: 'run_id', type: 'text' },
    createdAt: { name: 'created_at', type: 'timestamptz' },
  },
});

export interface SourceAlert {
  id: number;
  sourceId: number;
  createdAt: Date;
  consecutiveFailures: number;
  message: string;
}
export const SourceAlertEntity = new EntitySchema<SourceAlert>({
  name: 'SourceAlert',
  tableName: 'source_alert',
  columns: {
    id: { type: 'integer', primary: true },
    sourceId: { name: 'source_id', type: 'integer' },
    createdAt: { name: 'created_at', type: 'timestamptz' },
    consecutiveFailures: { name: 'consecutive_failures', type: 'integer' },
    message: { type: 'text' },
  },
});

export const PUBLIC_SOURCE_ENTITIES = [
  PublicSourceTypeEntity,
  PublicSourceEntity,
  SourceStateEntity,
  SourceRunEntity,
  RawItemEntity,
  SkippedItemEntity,
  SourceAlertEntity,
];
