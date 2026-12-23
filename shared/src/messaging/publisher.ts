import type { CcpiProject, CityCentre, PublicSourceMeta } from '../types.js';

/** Default queue name. Namespace: sbns-oie-<env>. */
export const LEAD_QUEUE_NAME = 'sbq-project-leads';

/** Body of one message on sbq-project-leads: one project from a stored payload. */
export interface LeadMessage {
  payloadId: number;
  project: CcpiProject;
  /** Id of the batch run that sent it, so the Function's logs can be matched to the batch's. */
  transmissionId?: string;
  /** Set for a project from a public source: which one, and how far to trust it (merge rule M6). */
  publicSource?: PublicSourceMeta;
  /** The centre of the project's city, when the project has no coordinates (ProjectLeadsResponse.cityCentres). */
  cityCentre?: CityCentre;
}

export interface OutgoingMessage {
  /** Deterministic `<payloadId>-<ccpiProjectId>`, so Service Bus duplicate detection can drop resends. */
  messageId: string;
  body: LeadMessage;
}

export interface Publisher {
  readonly kind: 'memory' | 'servicebus';
  send(message: OutgoingMessage): Promise<void>;
  close(): Promise<void>;
}

/** `<payloadId>-<ccpiProjectId>` for ConstructConnect, `<payloadId>-<publicLeadId>` for a public project. */
export function leadMessageId(payloadId: number, projectId: number | string): string {
  return `${payloadId}-${projectId}`;
}

/** Checks a received message body; throws with a clear reason if it is not a LeadMessage. */
export function parseLeadMessage(raw: unknown): LeadMessage {
  const body = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  if (!body || typeof body !== 'object') throw new Error('Lead message body is not an object');
  const m = body as Record<string, unknown>;
  if (typeof m.payloadId !== 'number') throw new Error('Lead message has no numeric payloadId');
  if (!m.project || typeof m.project !== 'object') throw new Error('Lead message has no project object');
  if (m.transmissionId !== undefined && typeof m.transmissionId !== 'string') throw new Error('Lead message transmissionId is not a string');
  return m as unknown as LeadMessage;
}
