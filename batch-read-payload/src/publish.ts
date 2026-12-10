import type { DataSource } from 'typeorm';
import { LeadEntity, leadMessageId, methodLogger, type Logger, type PayloadStatus, type Publisher } from '@opportunity-app/shared';
import type { Config } from './config.js';
import type { PayloadRepository } from './payloadRepository.js';

export interface PayloadPublishResult {
  payloadId: number;
  status: PayloadStatus;
  sent: number;
  skippedExisting: number;
  skippedNoId: number;
  failed: number;
}

export interface PublishResult {
  claimed: number;
  notClaimed: number;
  payloads: PayloadPublishResult[];
}

/** Published when nothing failed (skips count as success), Failed when nothing was sent, otherwise PartiallyFailed. */
export function publishStatus(sent: number, failed: number): PayloadStatus {
  if (failed === 0) return 'Published';
  return sent === 0 ? 'Failed' : 'PartiallyFailed';
}

/**
 * Publishes every waiting payload row: one message per project in `results`.
 * Projects already in the lead table, or without a ccpiProjectId, are skipped.
 */
export async function publishPayloads(
  cfg: Pick<Config, 'publishStaleMinutes'>,
  ds: DataSource,
  payloads: PayloadRepository,
  publisher: Publisher,
  baseLog: Logger,
  transmissionId?: string,
): Promise<PublishResult> {
  const log = methodLogger(baseLog, 'Publish', 'publishPayloads');
  const leads = ds.getRepository(LeadEntity);
  const staleBefore = new Date(Date.now() - cfg.publishStaleMinutes * 60_000);
  const ids = await payloads.findPublishableIds(staleBefore);
  log.info({ waiting: ids.length, staleBefore: staleBefore.toISOString(), publisher: publisher.kind }, 'Publish started: sending one message per project for every waiting payload');

  const result: PublishResult = { claimed: 0, notClaimed: 0, payloads: [] };
  for (const id of ids) {
    const row = await payloads.claim(id, staleBefore);
    if (!row) {
      result.notClaimed++;
      log.info({ payloadId: id }, 'Payload skipped: already claimed by another run');
      continue;
    }
    result.claimed++;
    const plog = log.child({ payloadId: id });
    const projects = Array.isArray(row.payload?.results) ? row.payload.results : [];
    const r: PayloadPublishResult = { payloadId: id, status: 'Publishing', sent: 0, skippedExisting: 0, skippedNoId: 0, failed: 0 };
    plog.debug({ projects: projects.length }, 'Payload claimed: publishing its projects');

    for (const [index, project] of projects.entries()) {
      const ccpiProjectId = project?.ccpiProjectId;
      if (typeof ccpiProjectId !== 'number') {
        r.skippedNoId++;
        plog.warn({ index, projectId: project?.projectId ?? null }, 'Project not sent: it has no ccpiProjectId');
        continue;
      }
      try {
        if (await leads.existsBy({ ccpiProjectId })) {
          r.skippedExisting++;
          plog.info({ ccpiProjectId }, 'Project not sent: lead already exists for this ccpiProjectId');
          continue;
        }
        const messageId = leadMessageId(id, ccpiProjectId);
        await publisher.send({ messageId, body: { payloadId: id, project, ...(transmissionId && { transmissionId }) } });
        r.sent++;
        plog.debug({ ccpiProjectId, messageId }, 'Message sent to the queue');
      } catch (err) {
        r.failed++;
        plog.error({ ccpiProjectId, err: err instanceof Error ? err.message : String(err) }, 'Message not sent: error while checking the lead or sending');
      }
    }

    r.status = publishStatus(r.sent, r.failed);
    try {
      await payloads.setStatus(id, r.status);
    } catch (err) {
      // Row stays Publishing; a later run reclaims it after publishStaleMinutes.
      plog.error({ status: r.status, err: err instanceof Error ? err.message : String(err) }, 'Payload status not updated: row stays Publishing and is reclaimed after the stale time');
    }
    const level = r.status === 'Published' ? 'info' : 'error';
    plog[level]({ ...r, projects: projects.length }, 'Payload publish finished: status set from sent and failed counts');
    result.payloads.push(r);
  }

  const totals = result.payloads.reduce(
    (t, p) => ({ sent: t.sent + p.sent, skipped: t.skipped + p.skippedExisting + p.skippedNoId, failed: t.failed + p.failed }),
    { sent: 0, skipped: 0, failed: 0 },
  );
  log.info({ claimed: result.claimed, notClaimed: result.notClaimed, ...totals }, 'Publish finished: all waiting payloads handled');
  return result;
}
