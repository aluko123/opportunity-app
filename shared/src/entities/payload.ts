import { EntitySchema } from 'typeorm';
import type { ProjectLeadsResponse } from '../types.js';

export const PAYLOAD_STATUSES = ['Created', 'Publishing', 'Published', 'Failed', 'PartiallyFailed'] as const;
export type PayloadStatus = (typeof PAYLOAD_STATUSES)[number];

export interface Payload {
  id: number;
  payload: ProjectLeadsResponse;
  source: string;
  status: PayloadStatus;
  creationDate: Date;
  lastUpdateDate: Date;
  batchStartTime: Date;
  batchEndTime: Date | null;
}

/**
 * Maps the `payload` table (db/schema.sql) to the Payload type.
 * EntitySchema is used instead of decorators so tsx / vitest (esbuild) work without decorator metadata.
 * Keep in sync with db/schema.sql; TypeORM never changes the table (synchronize is off).
 */
export const PayloadEntity = new EntitySchema<Payload>({
  name: 'Payload',
  tableName: 'payload',
  columns: {
    id: { type: 'integer', primary: true },
    payload: { type: 'jsonb' },
    source: { type: 'text' },
    status: { type: 'text' },
    creationDate: { name: 'creation_date', type: 'timestamptz' },
    lastUpdateDate: { name: 'lastupdate_date', type: 'timestamptz' },
    batchStartTime: { name: 'batch_start_time', type: 'timestamptz' },
    batchEndTime: { name: 'batch_end_time', type: 'timestamptz', nullable: true },
  },
});
