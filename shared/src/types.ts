// ConstructConnect Project Intelligence V2 response types (project-intelligence-v2-api.yaml).
/** Subset of the CcpiProject schema; other fields pass through untouched. */
export interface CcpiProject {
  projectId?: number | null;
  ccpiProjectId?: number | null;
  title?: string | null;
  [key: string]: unknown;
}

export interface ProjectLeadsResponse {
  totalRowCount: number;
  rowsReturned: number;
  results: CcpiProject[];
  /** Present on payloads from a public source: which one, and how far to trust it (merge rule M6). */
  publicSource?: PublicSourceMeta;
}

/** Stored with every public payload so processLead knows where the projects came from. */
export interface PublicSourceMeta {
  id: number;
  name: string;
  kind: string;
  stateCode: string;
  quality: 'record' | 'news' | 'social';
  /** Days of history the run asked for. */
  windowDays?: number;
}
