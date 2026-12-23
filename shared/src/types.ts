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
  /**
   * Public payloads only: the centre of each project's city, at the same index as `results` (null when the project has
   * coordinates or its city was not found). Looked up by the batch; the rules measure distance from it when the project has no
   * coordinates (M4). Kept out of the project, so a city centre is never shown as the site's position.
   */
  cityCentres?: (CityCentre | null)[];
}

/** The centre of a city (US Census place internal point). */
export interface CityCentre {
  /** The place's name as the Census gives it, e.g. "St. Louis". */
  city: string;
  /** Two-letter state code. */
  state: string;
  latitude: number;
  longitude: number;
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
