// Deterministic fake data covering every field of the CcpiProject schema
// (project-intelligence-v2-api.yaml), including the $expand sections.
// Each project follows a rules scenario (SCENARIOS): the ConstructConnect fields are set so that a given
// qualification or scoring rule fires, and mockFactsFor() gives the facts the JSON cannot carry
// (client relationship, AI-extracted facts, ...). local-runner passes those facts to processLead.

export const EXPAND_SECTIONS = [
  'projectTypes',
  'projectBuildingUses',
  'projectStructures',
  'projectBonds',
  'projectRoles',
  'bidsto_ProjectRoles',
  'projectDocuments',
] as const;

export const OWNERSHIP = [
  'Private',
  'Public - State/Provincial',
  'Public - Federal',
  'Public - City',
  'Public - County',
  'Public',
  'Public Private Partnership (P3)',
] as const;

export const CONTRACT_TYPES = [
  'None Specified',
  'CM/CM-at-Risk to GC',
  'CM/CM-at-Risk to Sub',
  'Negotiated GC/CM',
  'Pre-Qual/Invited GC',
  'Pre-Qual/Invited Sub',
  'Bidding as Prime',
  'Open GC Bidding',
  'Open Sub Bidding',
] as const;

// Approximate city-centre coordinates (mock data only).
const PLACE = {
  kansasCity: { city: 'Kansas City', state: 'MO', stateName: 'Missouri', county: 'Jackson', zip: '64105', lat: 39.0997, lon: -94.5786 },
  littleRock: { city: 'Little Rock', state: 'AR', stateName: 'Arkansas', county: 'Pulaski', zip: '72201', lat: 34.7465, lon: -92.2896 },
  fayetteville: { city: 'Fayetteville', state: 'AR', stateName: 'Arkansas', county: 'Washington', zip: '72701', lat: 36.0626, lon: -94.1574 },
  nashville: { city: 'Nashville', state: 'TN', stateName: 'Tennessee', county: 'Davidson', zip: '37201', lat: 36.1627, lon: -86.7816 },
  memphis: { city: 'Memphis', state: 'TN', stateName: 'Tennessee', county: 'Shelby', zip: '38103', lat: 35.1495, lon: -90.049 },
  dallas: { city: 'Dallas', state: 'TX', stateName: 'Texas', county: 'Dallas', zip: '75201', lat: 32.7767, lon: -96.797 },
  atlanta: { city: 'Atlanta', state: 'GA', stateName: 'Georgia', county: 'Fulton', zip: '30303', lat: 33.7537, lon: -84.3863 },
  ledgewood: { city: 'Ledgewood', state: 'NJ', stateName: 'New Jersey', county: 'Morris', zip: '07852', lat: 40.88382, lon: -74.655214 },
};
type Place = (typeof PLACE)[keyof typeof PLACE];
/** States enabled for ConstructConnect in territory_state (db/rules_data.sql). */
const ENABLED_PLACES: Place[] = [PLACE.kansasCity, PLACE.littleRock, PLACE.fayetteville, PLACE.nashville, PLACE.memphis];
const PLACES: Place[] = Object.values(PLACE);

/** A project that passes every screen: enabled state, Tier 1 retail, design stage, negotiated, $25M. */
const QUALIFIED = {
  stage: 'Design',
  contractType: 'Negotiated GC/CM',
  projectValue: 25_000_000,
  ownership: 'Private',
  projectStatus: 'Bidding',
  categories: ['Retail'],
};

export interface Scenario {
  name: string;
  /** The rule this scenario is built to trigger, and the lead status it should end with. */
  expect: { rule: string; status: 'Stop' | 'Early' | 'Research' | 'Send' };
  place?: Place;
  /** Overrides on the ConstructConnect project. `categories` is a list of names. */
  project?: Partial<Record<string, unknown>> & { categories?: string[] };
  /** Facts for engine / ai calculated fields (passed to processLead by local-runner). */
  facts?: Record<string, unknown>;
  sparse?: boolean;
}

/** One scenario per project, in order (project i uses SCENARIOS[i % length]). */
export const SCENARIOS: Scenario[] = [
  { name: 'qualified_active_client', expect: { rule: 'p1_push', status: 'Send' }, project: QUALIFIED, facts: { client_relationship: 'active' } },
  { name: 'outside_territory_tx', expect: { rule: 'f3_state_not_enabled', status: 'Stop' }, place: PLACE.dallas, project: QUALIFIED },
  { name: 'excluded_work_type', expect: { rule: 'f3_excluded_work_type', status: 'Stop' }, project: { ...QUALIFIED, categories: ['Single-family homes'] } },
  { name: 'canceled', expect: { rule: 'f3_inactive_status', status: 'Stop' }, project: { ...QUALIFIED, projectStatus: 'Canceled' } },
  { name: 'suppliers_only', expect: { rule: 'f3_suppliers_or_vendors_only', status: 'Stop' }, project: QUALIFIED, facts: { seeks_suppliers_only: true } },
  { name: 'below_min_value', expect: { rule: 'f3_below_min_construction_value', status: 'Stop' }, project: { ...QUALIFIED, projectValue: 1_500_000 } },
  { name: 'below_min_value_active_client', expect: { rule: 'p1_push', status: 'Send' }, project: { ...QUALIFIED, projectValue: 1_500_000 }, facts: { client_relationship: 'active' } },
  { name: 'general_market_news', expect: { rule: 'f5_no_named_project', status: 'Stop' }, project: QUALIFIED, facts: { is_general_market_news: true } },
  { name: 'value_unknown', expect: { rule: 'p1_lead_score_below_min', status: 'Stop' }, project: { ...QUALIFIED, projectValue: null } },
  { name: 'early_stage_zoning_case', expect: { rule: 'p1_push', status: 'Send' }, project: QUALIFIED, facts: { item_type: 'zoning case', names_specific_site: true, client_relationship: 'past' } },
  { name: 'gc_selected', expect: { rule: 's1_gc_selected', status: 'Stop' }, project: QUALIFIED, facts: { gc_selected: true } },
  { name: 'direct_federal', expect: { rule: 's1_direct_federal', status: 'Stop' }, project: { ...QUALIFIED, ownership: 'Public - Federal' } },
  { name: 'anchor_data_center', expect: { rule: 's1_anchor_only', status: 'Stop' }, project: { ...QUALIFIED, categories: ['Data Center'], projectValue: 1_200_000_000 } },
  { name: 'no_build_intent', expect: { rule: 's1_no_build_intent', status: 'Stop' }, project: QUALIFIED, facts: { item_type: 'land sale', build_intent: false } },
  { name: 'needs_recheck', expect: { rule: 's1_needs_recheck', status: 'Stop' }, project: QUALIFIED, facts: { days_since_confirmed: 45 } },
  { name: 'low_confidence', expect: { rule: 'p1_confidence_below_min', status: 'Research' }, project: QUALIFIED,
    facts: { client_relationship: 'active', independent_sources_agreeing: 0, conflict_level: 'major', days_since_update: 120 } },
  { name: 'low_lead_score', expect: { rule: 'p1_lead_score_below_min', status: 'Stop' }, project: { ...QUALIFIED, categories: ['Healthcare'], contractType: 'Open GC Bidding', stage: 'Bidding', projectValue: 60_000_000 } },
  { name: 'multifamily_past_client', expect: { rule: 'p1_push', status: 'Send' }, project: { ...QUALIFIED, categories: ['Multi-Family'], projectValue: 50_000_000 }, facts: { client_relationship: 'past' } },
  { name: 'sparse_no_address', expect: { rule: 'f3_state_not_enabled', status: 'Stop' }, sparse: true },
  { name: 'random', expect: { rule: '(varies)', status: 'Stop' } },
];

export const scenarioFor = (index: number): Scenario => SCENARIOS[index % SCENARIOS.length]!;
/** Facts for a mock project, by ccpiProjectId (local-runner passes these to processLead). */
export function mockFactsFor(ccpiProjectId: unknown): Record<string, unknown> | undefined {
  const i = Number(ccpiProjectId) - 333_000;
  return Number.isInteger(i) && i >= 0 ? scenarioFor(i).facts : undefined;
}
const STATUSES = ['Planning', 'Bidding', 'Post-Bid', 'Under Construction', 'Awarded'];
const STAGES = ['Concept', 'Design', 'Bidding', 'Post-Bid', 'Construction'];
const TRADES = ['General Building', 'Electrical', 'Mechanical', 'Civil', 'Roofing'];
const USES = ['Educational', 'Healthcare', 'Office', 'Retail', 'Multi-Family', 'Industrial', 'Site Work'];
const LEED = ['Certified', 'Silver', 'Gold', 'Platinum'];
const AVAIL = [
  { id: 1, name: 'Not Available' },
  { id: 2, name: 'Available' },
  { id: 3, name: 'Available Online' },
];
const CSI = [
  '000000 Assemblies', '010000 General Requirements', '030000 Concrete', '040000 Masonry',
  '050000 Metals', '070000 Thermal and Moisture Protection', '090000 Finishes', '220000 Plumbing',
  '230000 HVAC', '260000 Electrical', '310000 Earthwork',
];
const ROLES = [
  { name: 'Architect', group: 'Design' },
  { name: 'Owner', group: 'Owner' },
  { name: 'General Contractor', group: 'Contractor' },
  { name: 'Engineer', group: 'Design' },
];
const BASE_URL = 'https://api.io.constructconnect.com';

export interface MockProject extends Record<string, unknown> {
  projectId: number | null;
  ccpiProjectId: number | null;
  projectValue: number | null;
  squareFootage: number | null;
  ownership: string | null;
  contractType: string | null;
  documentCount: number;
  floorsAboveGround: number | null;
  units: number | null;
  csiCodes: string | null;
  address: { AddressLine1: string | null; City: string | null; StateProvince: string | null; PostalCode: string | null }[];
  location: { latitude: number | null; longitude: number | null };
  categories: { Name: string; Rank: number }[];
}

export interface MockRecord {
  index: number;
  updatedAt: Date;
  stateName: string;
  countyName: string;
  statusName: string;
  project: MockProject;
  expanded: Record<(typeof EXPAND_SECTIONS)[number], Record<string, unknown>[]>;
}

function rng(seed: number): () => number {
  let a = seed + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

export function buildRecord(i: number): MockRecord {
  const r = rng(i);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(r() * arr.length)] as T;
  const scenario = scenarioFor(i);
  const place = scenario.place ?? (scenario.name === 'random' ? PLACES[i % PLACES.length]! : ENABLED_PLACES[i % ENABLED_PLACES.length]!);
  // "sparse": nullable fields are null and arrays are empty.
  const sparse = scenario.sparse === true;

  const projectId = 7_000_000 + i;
  const ccpiProjectId = 333_000 + i;
  const updatedAt = addDays(new Date('2025-01-01T00:00:00Z'), i);
  const listDate = addDays(new Date('2024-06-01T00:00:00Z'), i);
  const commence = addDays(updatedAt, 30 + Math.floor(r() * 60));
  const completion = addDays(commence, 200 + Math.floor(r() * 400));
  const documentCount = sparse ? 0 : 5 + Math.floor(r() * 60);
  const addendaCount = documentCount === 0 ? 0 : Math.floor(r() * Math.min(5, documentCount));
  const randomUses = [pick(USES), ...(r() > 0.5 ? [pick(USES)] : [])].filter((u, k, a) => a.indexOf(u) === k);
  const uses = sparse ? [] : (scenario.project?.categories ?? randomUses);
  const avail = pick(AVAIL);
  const csi = [...new Set([pick(CSI), pick(CSI), pick(CSI)])];
  const statusName = pick(STATUSES);

  const project: MockProject = {
    projectId,
    ccpiProjectId,
    title: `Mock ${pick(uses.length ? uses : USES)} Project ${i + 1}`,
    projectValue: sparse ? null : Math.round((500_000 + r() * 60_000_000) / 1000) * 1000,
    projectStatus: statusName,
    squareFootage: sparse ? null : Math.round(2000 + r() * 150_000),
    documentCount,
    addendaCount,
    projectUrl: `https://app.constructconnect.com/project/${ccpiProjectId}/p?sourceType=3`,
    projectUpdates: `${BASE_URL}/ccpi/v2/cj/projects/${ccpiProjectId}/updates`,
    materialDemand: `${BASE_URL}/v2/materialDemand?crmProjectId=${ccpiProjectId}`,
    ownership: pick(OWNERSHIP),
    contractType: pick(CONTRACT_TYPES),
    listDate: `${dateOnly(listDate)}T00:00:00Z`,
    stage: pick(STAGES),
    singleTradeClassification: sparse ? null : pick(TRADES),
    details: sparse
      ? []
      : [
          { Type: 'Scope', Details: `New construction of a ${uses[0]?.toLowerCase() ?? 'mixed-use'} facility with site work.` },
          { Type: 'Notes', Details: `Mock note for project ${i + 1}.` },
        ],
    categories: uses.map((Name, k) => ({ Name, Rank: k + 1 })),
    leedCertificationIntent: sparse ? null : pick(LEED),
    documentAcqAvailabilityName: avail.name,
    documentAcqAvailabilityId: avail.id,
    csiCodes: sparse ? null : csi.join(', '),
    commenceDate: sparse ? null : dateOnly(commence),
    completionDate: sparse ? null : dateOnly(completion),
    floorsAboveGround: sparse ? null : 1 + Math.floor(r() * 12),
    floorsBelowGround: sparse ? null : Math.floor(r() * 3),
    parkingSpaces: sparse ? null : Math.floor(r() * 400),
    units: sparse ? null : i % 3 === 0 ? Math.floor(r() * 250) : 0,
    address: sparse
      ? []
      : [{ AddressLine1: `${10 + i} Main St`, City: place.city, StateProvince: place.state, PostalCode: place.zip }],
    location: { latitude: sparse ? null : place.lat, longitude: sparse ? null : place.lon },
  };
  if (scenario.project) {
    const { categories: _names, ...fields } = scenario.project;
    void _names; // already used for `uses`
    Object.assign(project, fields);
  }

  const roleItems = (n: number) =>
    ROLES.slice(0, n).map((role, k) => ({
      roleId: k + 1,
      roleName: role.name,
      roleGroup: role.group,
      companyId: 9000 + ((i + k) % 50),
      companyName: `Mock ${role.name} Co ${(i + k) % 50}`,
      phone: `555-01${String(k).padStart(2, '0')}`,
      email: `contact${k}@example.com`,
    }));

  const expanded: MockRecord['expanded'] = {
    projectTypes: [{ typeId: 1 + (i % 4), typeName: pick(['New Construction', 'Renovation', 'Addition', 'Demolition']), isPrimary: true }],
    projectBuildingUses: uses.map((name, k) => ({ buildingUseName: name, isPrimary: k === 0 })),
    projectStructures: [{ structureType: pick(['Steel Frame', 'Concrete', 'Wood Frame', 'Masonry']), stories: project.floorsAboveGround }],
    projectBonds: sparse ? [] : [{ bondType: 'Performance', required: r() > 0.5, percent: 100 }],
    projectRoles: sparse ? [] : roleItems(4),
    bidsto_ProjectRoles: sparse ? [] : roleItems(2).map((x) => ({ ...x, bidsTo: true })),
    projectDocuments: Array.from({ length: documentCount }, (_, k) => ({
      documentId: ccpiProjectId * 1000 + k,
      name: k < documentCount - addendaCount ? `Plans-${k + 1}.pdf` : `Addendum-${k + 1}.pdf`,
      isAddendum: k >= documentCount - addendaCount,
      pages: 1 + Math.floor(r() * 80),
      postedDate: `${dateOnly(addDays(listDate, k))}T00:00:00Z`,
    })),
  };

  return { index: i, updatedAt, stateName: place.stateName, countyName: place.county, statusName, project, expanded };
}

export function buildDataset(total: number): MockRecord[] {
  return Array.from({ length: total }, (_, i) => buildRecord(i));
}
