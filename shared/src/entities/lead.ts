import { EntitySchema } from 'typeorm';

/**
 * New = stored, rules not run yet. Stop / Early / Research / Send come from the deciding qualification_rule:
 * action exclude -> Stop; action keep -> outcome stop -> Stop, early_stage -> Early, research -> Research, push -> Send.
 * Converted / Won / Lost / Rejected / Ignored are outcomes set from Pipedrive: a lead in one of them is never updated.
 */
export const LEAD_STATUSES = ['New', 'Stop', 'Early', 'Research', 'Send', 'Converted', 'Won', 'Lost', 'Rejected', 'Ignored'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** Statuses that freeze a lead: a new payload no longer updates it. */
export const FINAL_LEAD_STATUSES: readonly LeadStatus[] = ['Converted', 'Won', 'Lost', 'Rejected', 'Ignored'];
export const isFinalLeadStatus = (s: string): boolean => (FINAL_LEAD_STATUSES as readonly string[]).includes(s);

export type LeadSource = 'cc' | 'public';

/** Which source wrote a stored field (merge rule M6). rank: 3 record, 2 news, 1 social; ConstructConnect is always kept. */
export interface FieldSource {
  source: LeadSource;
  rank: number;
  /** public_source.name; absent for ConstructConnect */
  publicSource?: string;
  at: string;
}

export const PUSH_STATUSES = ['NotPushed', 'Pushing', 'Pushed', 'Failed', 'Review'] as const;
export type PushStatus = (typeof PUSH_STATUSES)[number];
export interface Lead {
  id: number;
  projectId: number | null;
  /** ConstructConnect id; null for a lead that only has public sources. */
  ccpiProjectId: number | null;
  /** 'cc' once ConstructConnect has the project (it always wins), otherwise 'public'. */
  source: LeadSource;
  /** Standardized address + cleaned title; matches a public lead to its later ConstructConnect record. */
  dedupeKey: string | null;
  /** First 16 hex characters of SHA-1(dedupeKey), e.g. 767a8f0b8c865f96. */
  publicLeadId: string | null;
  /** Per field: who wrote the stored value. */
  fieldSources: Record<string, FieldSource> | null;
  /** Hash of the last project each source delivered (see projectHash): an identical project is not sent or processed again. */
  sourceHashes: Partial<Record<LeadSource, string>> | null;
  title: string | null;
  /** numeric(15,2); the pg driver returns numeric as a string to avoid precision loss. */
  projectValue: string | null;
  projectStatus: string | null;
  squareFootage: number | null;
  documentCount: number | null;
  addendaCount: number | null;
  projectUrl: string | null;
  materialDemand: string | null;
  projectUpdates: string | null;
  ownership: string | null;
  contractType: string | null;
  listDate: Date | null;
  stage: string | null;
  singleTradeClassification: string | null;
  details: unknown[] | null;
  categories: unknown[] | null;
  leedCertificationIntent: string | null;
  documentAcqAvailabilityName: string | null;
  documentAcqAvailabilityId: number | null;
  csiCodes: string | null;
  /** date columns are YYYY-MM-DD strings. */
  commenceDate: string | null;
  completionDate: string | null;
  floorsAboveGround: number | null;
  floorsBelowGround: number | null;
  parkingSpaces: number | null;
  units: number | null;
  addressLine1: string | null;
  city: string | null;
  stateProvince: string | null;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  status: LeadStatus;
  ruleDecisionId: number | null;
  payloadId: number | null;
  priority: string | null;
  projectDesc: string | null;
  /** office_location.office_name closest to the site (M4); null when unknown. Groups the weekly push cap. */
  nearestOffice: string | null;
  /** Pipedrive push (weekly job). The Engine ID in Pipedrive is `id`. */
  pipedriveLeadId: string | null;
  pushStatus: PushStatus;
  pushAttempts: number;
  pushError: string | null;
  pushStartedAt: Date | null;
  pushedAt: Date | null;
  creationDate: Date;
  lastUpdateDate: Date;
}

const text = (name: string) => ({ name, type: 'text' as const, nullable: true });
const int = (name: string) => ({ name, type: 'integer' as const, nullable: true });

/** Maps the `lead` table (db/schema.sql). Keep in sync with db/schema.sql. */
export const LeadEntity = new EntitySchema<Lead>({
  name: 'Lead',
  tableName: 'lead',
  columns: {
    id: { type: 'integer', primary: true },
    projectId: int('project_id'),
    ccpiProjectId: { name: 'ccpi_project_id', type: 'integer', unique: true, nullable: true },
    source: { type: 'text', default: 'cc' },
    dedupeKey: { name: 'dedupe_key', type: 'text', unique: true, nullable: true },
    publicLeadId: { name: 'public_lead_id', type: 'text', unique: true, nullable: true },
    fieldSources: { name: 'field_sources', type: 'jsonb', nullable: true },
    sourceHashes: { name: 'source_hashes', type: 'jsonb', nullable: true },
    title: text('title'),
    projectValue: { name: 'project_value', type: 'numeric', precision: 15, scale: 2, nullable: true },
    projectStatus: text('project_status'),
    squareFootage: int('square_footage'),
    documentCount: int('document_count'),
    addendaCount: int('addenda_count'),
    projectUrl: text('project_url'),
    materialDemand: text('material_demand'),
    projectUpdates: text('project_updates'),
    ownership: text('ownership'),
    contractType: text('contract_type'),
    listDate: { name: 'list_date', type: 'timestamptz', nullable: true },
    stage: text('stage'),
    singleTradeClassification: text('single_trade_classification'),
    details: { name: 'details', type: 'jsonb', nullable: true },
    categories: { name: 'categories', type: 'jsonb', nullable: true },
    leedCertificationIntent: text('leed_certification_intent'),
    documentAcqAvailabilityName: text('document_acq_availability_name'),
    documentAcqAvailabilityId: int('document_acq_availability_id'),
    csiCodes: text('csi_codes'),
    commenceDate: { name: 'commence_date', type: 'date', nullable: true },
    completionDate: { name: 'completion_date', type: 'date', nullable: true },
    floorsAboveGround: int('floors_above_ground'),
    floorsBelowGround: int('floors_below_ground'),
    parkingSpaces: int('parking_spaces'),
    units: int('units'),
    addressLine1: text('address_line1'),
    city: text('city'),
    stateProvince: text('state_province'),
    postalCode: text('postal_code'),
    latitude: { name: 'latitude', type: 'double precision', nullable: true },
    longitude: { name: 'longitude', type: 'double precision', nullable: true },
    status: { type: 'text' },
    ruleDecisionId: int('rule_decision_id'),
    payloadId: int('payload_id'),
    priority: text('priority'),
    projectDesc: text('project_desc'),
    nearestOffice: text('nearest_office'),
    pipedriveLeadId: text('pipedrive_lead_id'),
    pushStatus: { name: 'push_status', type: 'text', default: 'NotPushed' },
    pushAttempts: { name: 'push_attempts', type: 'integer', default: 0 },
    pushError: text('push_error'),
    pushStartedAt: { name: 'push_started_at', type: 'timestamptz', nullable: true },
    pushedAt: { name: 'pushed_at', type: 'timestamptz', nullable: true },
    creationDate: { name: 'creation_date', type: 'timestamptz' },
    lastUpdateDate: { name: 'lastupdate_date', type: 'timestamptz' },
  },
});
