import { PayloadEntity, PublicSourceEntity, createDataSource, type PublicSource } from '@opportunity-app/shared';
import { loadConfig, type Config } from '../../src/config.js';
import { FakeLlmClient } from '../../src/llm/fake.js';
import { PayloadRepository } from '../../src/payloadRepository.js';
import type { AlertSink, Alert } from '../../src/public/alerts.js';
import type { PublicDeps } from '../../src/public/deps.js';
import { buildOutputSchema } from '../../src/public/schema.js';
import { loadSkill } from '../../src/public/skill.js';
import { noopTracer } from '../../src/public/tracer.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { log } from './transport.js';

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

export class RecordingAlertSink implements AlertSink {
  readonly alerts: Alert[] = [];
  async send(a: Alert) {
    this.alerts.push(a);
  }
}

export const config = (env: Record<string, string> = {}): Config =>
  loadConfig({ APP_PROFILE: 'local', LLM_PROVIDER: 'fake', ...env });

/** A permit row as an ArcGIS service returns it. */
export const permit = (n: number, extra: Record<string, unknown> = {}) => ({
  attributes: {
    Permit__: `P${n}`, Purpose: `New warehouse building ${n}`, Const_Cost: 5_000_000 + n, Date_Issued: Date.UTC(2026, 11, 16),
    Permit_Type_Description: 'Building Commercial - New', Permit_Subtype_Description: 'Warehouse', Contact: 'ACME BUILDERS',
    Address: `${n} MAIN ST`, City: 'NASHVILLE', State: 'TN', ZIP: '37209', Lat: 36.1, Lon: -86.8, Parcel: '0800', ...extra,
  },
});

export const PERMITS_URL = 'https://permits.example.org/arcgis/rest/services/Permits/FeatureServer/0/query';

/** An in-memory database with only one enabled public source (an ArcGIS permit feed), so each test controls what runs. */
export async function setupPublic(extra: Partial<PublicSource> = {}, territory: 'cc,public' | 'public' | 'cc' = 'cc,public') {
  const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
  await ds.query('UPDATE public_source SET enabled = false');
  const sources = ds.getRepository(PublicSourceEntity);
  await sources.insert({
    id: 1, name: 'test_permits', sourceType: 'Building permits and plan review', stateCode: 'TN', area: 'Test', kind: 'arcgis', method: 'api', url: PERMITS_URL,
    quality: 'record', enabled: true, disabledReason: null,
    config: { date_field: 'Date_Issued', default_state: 'TN', fields: { id: 'Permit__', title: 'Purpose', value: 'Const_Cost', date: 'Date_Issued', permit_type: ['Permit_Type_Description', 'Permit_Subtype_Description'], owner_or_contractor: 'Contact', address: { street: 'Address', city: 'City', state: 'State', zip: 'ZIP' }, lat: 'Lat', lon: 'Lon', parcel: 'Parcel' } },
    ...extra,
  } as never);
  if (territory !== 'cc,public') await ds.query(`UPDATE territory_state SET source = '${territory}' WHERE enabled`);
  const payloads = new PayloadRepository(ds, log);
  const alertSink = new RecordingAlertSink();
  const llm = new FakeLlmClient();
  const deps = (transport: typeof fetch, over: Partial<PublicDeps> = {}): PublicDeps => ({
    llm, schema: buildOutputSchema(readFileSync(root('config/project-intelligence-v2-api.yaml'), 'utf8')), skill: skillPromise,
    examples: [], alertSink, tracer: noopTracer, transport, sleep: async () => undefined, ...over,
  });
  return { ds, payloads, alertSink, llm, deps, sources, payloadRows: () => ds.getRepository(PayloadEntity).find({ order: { creationDate: 'ASC' } }) };
}

// loaded once: the skill file is read-only
let skillPromise: PublicDeps['skill'];
export const ready = loadSkill(root('skills/public-source-leads/SKILL.md')).then((s) => void (skillPromise = s));
