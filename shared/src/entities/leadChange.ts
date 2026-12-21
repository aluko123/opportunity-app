import { EntitySchema } from 'typeorm';
import type { LeadSource } from './lead.js';

/** write = stored value replaced; alternate = incoming value kept for review; conflict = a public value disagrees with ConstructConnect. */
export type LeadChangeKind = 'write' | 'alternate' | 'conflict';

export interface LeadFieldChange {
  id?: string; // BIGSERIAL, assigned by the database
  leadId: number;
  field: string;
  kind: LeadChangeKind;
  oldValue: unknown;
  newValue: unknown;
  source: LeadSource;
  publicSource: string | null;
  payloadId: number | null;
  changedAt: Date;
}

export const LeadFieldChangeEntity = new EntitySchema<LeadFieldChange>({
  name: 'LeadFieldChange',
  tableName: 'lead_field_change',
  columns: {
    id: { type: 'bigint', primary: true, generated: 'increment' },
    leadId: { name: 'lead_id', type: 'integer' },
    field: { type: 'text' },
    kind: { type: 'text' },
    oldValue: { name: 'old_value', type: 'jsonb', nullable: true },
    newValue: { name: 'new_value', type: 'jsonb', nullable: true },
    source: { type: 'text' },
    publicSource: { name: 'public_source', type: 'text', nullable: true },
    payloadId: { name: 'payload_id', type: 'integer', nullable: true },
    changedAt: { name: 'changed_at', type: 'timestamptz' },
  },
});
