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

export interface ProjectLeadsRequest {
  page_number: number;
  page_size: number;
  sortDir: 'asc' | 'desc';
  updatedAfter?: string;
  $expand?: string[];
  filters?: Record<string, unknown>;
}
