import { describe, expect, it } from 'vitest';
import { query } from '../mock/mock-api.js';
import { buildDataset } from '../mock/mock-data.js';

// Every property of the CcpiProject schema in project-intelligence-v2-api.yaml
const SCHEMA_FIELDS = [
  'projectId', 'ccpiProjectId', 'title', 'projectValue', 'projectStatus', 'squareFootage', 'documentCount',
  'addendaCount', 'projectUrl', 'projectUpdates', 'materialDemand', 'ownership', 'contractType', 'listDate',
  'stage', 'singleTradeClassification', 'details', 'categories', 'leedCertificationIntent',
  'documentAcqAvailabilityName', 'documentAcqAvailabilityId', 'csiCodes', 'commenceDate', 'completionDate',
  'floorsAboveGround', 'floorsBelowGround', 'parkingSpaces', 'units', 'address', 'location',
];
const EXPAND = ['projectTypes', 'projectStructures', 'projectBonds', 'projectRoles', 'bidsto_ProjectRoles', 'projectDocuments'];

describe('mock API', () => {
  it('returns every schema field for every project', () => {
    const r = query({ page_size: 100 }) as { results: Record<string, unknown>[]; totalRowCount: number };
    expect(r.totalRowCount).toBe(60);
    for (const p of r.results) for (const f of SCHEMA_FIELDS) expect(p, f).toHaveProperty(f);
  });

  it('omits expandable sections unless requested, includes them when requested', () => {
    const plain = (query({ page_size: 1 }) as { results: Record<string, unknown>[] }).results[0]!;
    for (const e of EXPAND) expect(plain).not.toHaveProperty(e);
    const full = (query({ page_size: 1, $expand: EXPAND }) as { results: Record<string, unknown>[] }).results[0]!;
    for (const e of EXPAND) expect(full).toHaveProperty(e);
    expect((full.projectDocuments as unknown[]).length).toBe(full.documentCount);
  });

  it('applies filters and paging', () => {
    const r = query({ page_size: 100, filters: { stateAbbr: 'MO' } }) as { totalRowCount: number; results: { address: { StateProvince: string }[] }[] };
    const expected = buildDataset(60).filter((x) => x.project.address[0]?.StateProvince === 'MO').length;
    expect(expected).toBeGreaterThan(0);
    expect(r.totalRowCount).toBe(expected);
    expect(r.results.every((p) => p.address[0]?.StateProvince === 'MO')).toBe(true);
    const p2 = query({ page_number: 2, page_size: 25 }) as { rowsReturned: number };
    expect(p2.rowsReturned).toBe(25);
  });

  it('rejects invalid input', () => {
    expect(() => query({ $expand: ['nope'] })).toThrow(/Invalid \$expand/);
    expect(() => query({ filters: { latitude: 1 } })).toThrow(/together/);
    expect(() => query({ sortDir: 'up' })).toThrow(/sortDir/);
  });
});
