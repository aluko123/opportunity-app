// Lead processing used by the Azure Function `processLead` (src/functions/processLead.ts)
// and by local-runner's in-memory queue. Keep this file free of Azure code:
// it receives a plain message and a TypeORM DataSource.
import { LeadEntity, isUniqueViolation, methodLogger, randomId, type Lead, type LeadMessage, type Logger } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { mapLead } from './mapLead.js';

const MAX_ID_ATTEMPTS = 10;

export type ProcessLeadResult = { outcome: 'created'; leadId: number } | { outcome: 'exists' };

/**
 * Inserts one lead with status New.
 * If a lead with the same ccpi_project_id already exists, logs it and returns `exists` (treated as success).
 * Any other error is thrown so the queue retries the message and eventually dead-letters it.
 */
export async function processLead(ds: DataSource, message: LeadMessage, baseLog: Logger): Promise<ProcessLeadResult> {
  const log = methodLogger(baseLog, 'Lead', 'processLead');
  const repo = ds.getRepository(LeadEntity);
  const { lead, invalidFields } = mapLead(message.project, message.payloadId);
  const ctx = { payloadId: message.payloadId, ccpiProjectId: lead.ccpiProjectId };
  if (invalidFields.length) log.warn({ ...ctx, invalidFields }, 'Lead fields not converted: stored as null');

  for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
    const now = new Date();
    const row: Lead = { ...lead, id: randomId(), creationDate: now, lastUpdateDate: now };
    try {
      // jsonb columns (details, categories) need the full-row cast, same as the payload table.
      await repo.insert(row as QueryDeepPartialEntity<Lead>);
      log.debug({ ...ctx, leadId: row.id }, 'Lead created with status New');
      return { outcome: 'created', leadId: row.id };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Either ccpi_project_id already exists, or the random id collided. Tell them apart by looking up the project.
      if (await repo.existsBy({ ccpiProjectId: lead.ccpiProjectId })) {
        log.info(ctx, 'Lead already exists: message treated as successful');
        return { outcome: 'exists' };
      }
      log.warn({ ...ctx, attempt }, 'random id collision on insert, retrying with a new id');
    }
  }
  throw new Error(`Could not allocate a unique lead id after ${MAX_ID_ATTEMPTS} attempts`);
}
