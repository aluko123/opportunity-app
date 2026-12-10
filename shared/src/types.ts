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
}
