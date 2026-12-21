// Request body for POST /ProjectLeads (ProjectLeadsQueryCriteria in project-intelligence-v2-api.yaml).
// Response types live in @opportunity-app/shared because the lead mapping uses them too.
export type { CcpiProject, ProjectLeadsResponse } from '@opportunity-app/shared';

export interface ProjectLeadsRequest {
  page_number: number;
  page_size: number;
  sortDir: 'asc' | 'desc';
  updatedAfter?: string;
  $expand?: string[];
  /** stateAbbr may be a string or an array of two-letter codes. */
  filters?: Record<string, unknown>;
}
