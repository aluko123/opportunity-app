import type { DataSource } from 'typeorm';
import { LeadEntity, isFinalLeadStatus, leadKeyOfProject, leadMessageId, methodLogger, projectHash, type CcpiProject, type Logger, type PayloadStatus, type Publisher } from '@opportunity-app/shared';
import type { Config } from './config.js';
import type { PayloadRepository } from './payloadRepository.js';

export interface PayloadPublishResult {
  payloadId: number;
  status: PayloadStatus;
  sent: number;
  /** The lead is in a final status (Converted, Won, Lost, Rejected, Ignored): it is never updated, so nothing is sent. */
  skippedFinal: number;
  /** The project has the same hash as the one its lead stored last time: nothing changed, so nothing is sent. */
  skippedUnchanged: number;
  /** No way to identify the project: no ccpiProjectId (ConstructConnect), or no title (public). */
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
 * A project is identified by its payload's source: ccpiProjectId for ConstructConnect, address + title for a public source.
 * Existing leads are sent too (processLead updates them), except a lead in a final status, a project identical to the one its lead stored
 * (same hash, nothing to update), and a project that cannot be identified.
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
    const r: PayloadPublishResult = { payloadId: id, status: 'Publishing', sent: 0, skippedFinal: 0, skippedUnchanged: 0, skippedNoId: 0, failed: 0 };
    const isPublic = row.source === 'public';
    plog.debug({ projects: projects.length, source: row.source }, 'Payload claimed: publishing its projects');

    for (const [index, project] of projects.entries()) {
      const identity = identify(project, isPublic);
      if (!identity) {
        r.skippedNoId++;
        plog.warn(
          { index, projectId: project?.projectId ?? null, source: row.source },
          isPublic ? 'Project not sent: it has no title to identify it' : 'Project not sent: it has no ccpiProjectId',
        );
        continue;
      }
      try {
        const existing = await leads.findOne({ where: identity.where, select: { id: true, status: true, sourceHashes: true } });
        if (existing && isFinalLeadStatus(existing.status)) {
          r.skippedFinal++;
          plog.info({ [identity.label]: identity.value, leadId: existing.id, status: existing.status }, 'Project not sent: its lead is in a final status and is never updated');
          continue;
        }
        if (existing?.sourceHashes?.[isPublic ? 'public' : 'cc'] === projectHash(project)) {
          r.skippedUnchanged++;
          plog.debug({ [identity.label]: identity.value, leadId: existing.id }, 'Project not sent: unchanged since the last time (same hash)');
          continue;
        }
        const messageId = leadMessageId(id, identity.value);
        await publisher.send({
          messageId,
          body: {
            payloadId: id,
            project,
            ...(transmissionId && { transmissionId }),
            ...(row.payload.publicSource && { publicSource: row.payload.publicSource }),
            ...(row.payload.cityCentres?.[index] && { cityCentre: row.payload.cityCentres[index] }),
          },
        });
        r.sent++;
        plog.debug({ [identity.label]: identity.value, messageId, existingLead: existing?.id ?? null }, 'Message sent to the queue');
      } catch (err) {
        r.failed++;
        plog.error({ [identity.label]: identity.value, err: err instanceof Error ? err.message : String(err) }, 'Message not sent: error while checking the lead or sending');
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
    (t, p) => ({ sent: t.sent + p.sent, skipped: t.skipped + p.skippedFinal + p.skippedUnchanged + p.skippedNoId, failed: t.failed + p.failed }),
    { sent: 0, skipped: 0, failed: 0 },
  );
  log.info({ claimed: result.claimed, notClaimed: result.notClaimed, ...totals }, 'Publish finished: all waiting payloads handled');
  return result;
}

/** How a project is found in the lead table, and the id used in its message id. Null when it cannot be identified. */
function identify(project: CcpiProject | undefined, isPublic: boolean) {
  if (!project) return null;
  if (isPublic) {
    const key = leadKeyOfProject(project);
    return key ? { label: 'publicLeadId', value: key.publicLeadId, where: { dedupeKey: key.dedupeKey } } : null;
  }
  const id = project.ccpiProjectId;
  return typeof id === 'number' ? { label: 'ccpiProjectId', value: id, where: { ccpiProjectId: id } } : null;
}
