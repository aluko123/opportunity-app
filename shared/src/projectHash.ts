import { createHash } from 'node:crypto';

/** Same data, same text: object keys sorted at every level, undefined left out. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}

/**
 * SHA-256 of a project exactly as a source delivered it (key order does not matter). The batch compares it with
 * lead.source_hashes to skip a project that did not change, and processLead stores it with every write.
 */
export const projectHash = (project: unknown): string => createHash('sha256').update(JSON.stringify(canonical(project))).digest('hex');
