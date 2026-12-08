// Deterministic fake data covering every field of the CcpiProject schema
// (project-intelligence-v2-api.yaml), including the $expand sections.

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

const PLACES = [
  { city: 'Ledgewood', state: 'NJ', stateName: 'New Jersey', county: 'Morris', zip: '07852', lat: 40.88382, lon: -74.655214 },
  { city: 'Chicago', state: 'IL', stateName: 'Illinois', county: 'Cook', zip: '60601', lat: 41.8827, lon: -87.6233 },
  { city: 'Denver', state: 'CO', stateName: 'Colorado', county: 'Denver', zip: '80202', lat: 39.7525, lon: -104.9995 },
  { city: 'Austin', state: 'TX', stateName: 'Texas', county: 'Travis', zip: '78701', lat: 30.2711, lon: -97.7437 },
  { city: 'Seattle', state: 'WA', stateName: 'Washington', county: 'King', zip: '98101', lat: 47.6097, lon: -122.3331 },
  { city: 'Atlanta', state: 'GA', stateName: 'Georgia', county: 'Fulton', zip: '30303', lat: 33.7537, lon: -84.3863 },
];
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
  const place = PLACES[i % PLACES.length]!;
  // Every 10th project is "sparse": nullable fields are null and arrays are empty.
  const sparse = i % 10 === 9;

  const projectId = 7_000_000 + i;
  const ccpiProjectId = 333_000 + i;
  const updatedAt = addDays(new Date('2025-01-01T00:00:00Z'), i);
  const listDate = addDays(new Date('2024-06-01T00:00:00Z'), i);
  const commence = addDays(updatedAt, 30 + Math.floor(r() * 60));
  const completion = addDays(commence, 200 + Math.floor(r() * 400));
  const documentCount = sparse ? 0 : 5 + Math.floor(r() * 60);
  const addendaCount = documentCount === 0 ? 0 : Math.floor(r() * Math.min(5, documentCount));
  const uses = sparse ? [] : [pick(USES), ...(r() > 0.5 ? [pick(USES)] : [])].filter((u, k, a) => a.indexOf(u) === k);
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
