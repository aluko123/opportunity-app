import type { CcpiProject, Lead } from '@opportunity-app/shared';

/** Set by the weekly push job; the database defaults apply on insert. */
type PushColumns = 'pipedriveLeadId' | 'pushStatus' | 'pushAttempts' | 'pushError' | 'pushStartedAt' | 'pushedAt';
type Raw = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
const arr = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);

/** Returns a Date for a parseable string, otherwise null. */
function timestamp(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Returns YYYY-MM-DD for a parseable date string, otherwise null. */
function dateOnly(v: unknown): string | null {
  const d = timestamp(v);
  return d ? d.toISOString().slice(0, 10) : null;
}

export interface LeadMapping {
  /** Identity columns (source, dedupeKey, publicLeadId) and merge provenance (fieldSources) are set by processLead. */
  lead: Omit<Lead, 'id' | 'creationDate' | 'lastUpdateDate' | PushColumns | 'nearestOffice' | 'source' | 'dedupeKey' | 'publicLeadId' | 'fieldSources' | 'sourceHashes'>;
  /** Fields that were present but could not be converted (logged by the caller). */
  invalidFields: string[];
}

/**
 * Converts one CcpiProject into lead columns. ccpiProjectId is null for a project that only has public sources.
 */
export function mapLead(project: CcpiProject, payloadId: number): LeadMapping {
  const p = project as Raw;
  const ccpiProjectId = num(p.ccpiProjectId);

  const address = (arr(p.address)?.[0] ?? {}) as Raw;
  const location = (p.location ?? {}) as Raw;
  const invalidFields: string[] = [];
  const checked = <T>(field: string, value: unknown, converted: T | null): T | null => {
    if (value !== null && value !== undefined && converted === null) invalidFields.push(field);
    return converted;
  };
  const projectValue = num(p.projectValue);

  return {
    invalidFields,
    lead: {
      projectId: checked('projectId', p.projectId, int(p.projectId)),
      ccpiProjectId,
      title: str(p.title),
      projectValue: projectValue === null ? checked('projectValue', p.projectValue, null) : projectValue.toFixed(2),
      projectStatus: str(p.projectStatus),
      squareFootage: checked('squareFootage', p.squareFootage, int(p.squareFootage)),
      documentCount: int(p.documentCount),
      addendaCount: int(p.addendaCount),
      projectUrl: str(p.projectUrl),
      materialDemand: str(p.materialDemand),
      projectUpdates: str(p.projectUpdates),
      ownership: str(p.ownership),
      contractType: str(p.contractType),
      listDate: checked('listDate', p.listDate, timestamp(p.listDate)),
      stage: str(p.stage),
      singleTradeClassification: str(p.singleTradeClassification),
      details: arr(p.details),
      categories: arr(p.categories),
      leedCertificationIntent: str(p.leedCertificationIntent),
      documentAcqAvailabilityName: str(p.documentAcqAvailabilityName),
      documentAcqAvailabilityId: int(p.documentAcqAvailabilityId),
      csiCodes: str(p.csiCodes),
      commenceDate: checked('commenceDate', p.commenceDate, dateOnly(p.commenceDate)),
      completionDate: checked('completionDate', p.completionDate, dateOnly(p.completionDate)),
      floorsAboveGround: int(p.floorsAboveGround),
      floorsBelowGround: int(p.floorsBelowGround),
      parkingSpaces: int(p.parkingSpaces),
      units: int(p.units),
      addressLine1: str(address.AddressLine1),
      city: str(address.City),
      stateProvince: str(address.StateProvince),
      postalCode: str(address.PostalCode),
      latitude: num(location.latitude),
      longitude: num(location.longitude),
      status: 'New',
      ruleDecisionId: null,
      payloadId,
      priority: null,
      projectDesc: null,
    },
  };
}
