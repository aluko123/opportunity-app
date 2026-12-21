import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource, createLogger } from '@opportunity-app/shared';
import { ConstructConnectClient, PayloadRepository, loadConfig, runBatch } from '../src/index.js';

const log = createLogger('test', 'silent');
const TOTAL = 7;
let server: Server;
let baseUrl: string;
let flaky = 0;
let lastUrl = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      lastUrl = req.url ?? '';
      if (flaky > 0) {
        flaky--;
        res.writeHead(503).end('busy');
        return;
      }
      const b = JSON.parse(raw);
      const start = (b.page_number - 1) * b.page_size;
      const results = Array.from({ length: Math.max(0, Math.min(b.page_size, TOTAL - start)) }, (_, i) => ({ projectId: start + i }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ totalRowCount: TOTAL, rowsReturned: results.length, results }));
    });
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const setup = async () => {
  const cfg = loadConfig({ APP_PROFILE: 'local', CC_API_KEY: 'k', CC_BASE_URL: baseUrl, CC_PAGE_SIZE: '3' });
  const ds = await createDataSource(cfg, log);
  const repo = new PayloadRepository(ds, log);
  return { cfg, repo, client: new ConstructConnectClient(cfg, log, 1) };
};

describe('batch', () => {
  it('pages through all results and stores one row per page', async () => {
    const { cfg, repo, client } = await setup();
    const r = await runBatch(cfg, client, repo, log);
    expect(r.pages).toBe(3);
    expect(r.projects).toBe(TOTAL);
    const rows = await repo.findAll();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.status).toBe('Created');
      expect(row.source).toBe('cc');
      expect(row.batchEndTime).not.toBeNull();
      expect(row.id).toBeGreaterThan(0);
    }
    expect(rows.flatMap((x) => x.payload.results)).toHaveLength(TOTAL);
    expect(rows[0]!.creationDate).toBeInstanceOf(Date);
    expect(rows[0]!.batchStartTime.getTime()).toBe(r.batchStart.getTime());
    expect(lastUrl).toContain('x-api-key=k');
  });

  it('retries on 503 then succeeds', async () => {
    const { cfg, repo, client } = await setup();
    flaky = 2;
    const r = await runBatch(cfg, client, repo, log);
    expect(r.projects).toBe(TOTAL);
  });

  it('fails after retries are exhausted and leaves batch_end_time null', async () => {
    const { cfg, repo, client } = await setup();
    flaky = 100;
    await expect(runBatch(cfg, client, repo, log)).rejects.toThrow(/503/);
    flaky = 0;
    expect(await repo.findAll()).toHaveLength(0);
  });
});

describe('config profiles', () => {
  const real = { CC_API_KEY: 'k', DATABASE_URL: 'postgres://u:p@db.example.com:5432/app', SERVICE_BUS_NAMESPACE: 'sbns-oie-dev' };

  it('requires a valid APP_PROFILE', () => {
    expect(() => loadConfig({})).toThrow(/APP_PROFILE is required/);
    expect(() => loadConfig({ APP_PROFILE: 'test' })).toThrow(/must be one of/);
  });

  it('local uses the mock API and in-memory DB with no secrets', () => {
    const c = loadConfig({ APP_PROFILE: 'local', DATABASE_URL: real.DATABASE_URL });
    expect(c.dbMode).toBe('memory');
    expect(c.databaseUrl).toBeUndefined();
    expect(c.baseUrl).toBe('http://localhost:4010/ccpi/v2');
  });

  it('local uses the in-memory queue and refuses Service Bus', () => {
    expect(loadConfig({ APP_PROFILE: 'local' })).toMatchObject({ queueMode: 'memory', serviceBusQueue: 'sbq-project-leads', publishStaleMinutes: 30 });
    expect(() => loadConfig({ APP_PROFILE: 'local', SERVICE_BUS_NAMESPACE: 'sbns-oie-dev' })).toThrow(/never connects to Azure/);
  });

  it.each(['dev', 'prod'])('%s uses Service Bus', (APP_PROFILE) => {
    expect(loadConfig({ APP_PROFILE, ...real })).toMatchObject({ queueMode: 'servicebus', serviceBusNamespace: 'sbns-oie-dev', serviceBusQueue: 'sbq-project-leads' });
  });

  it('public sites: in-memory uses the fixture files, local PostgreSQL reads the real sites', () => {
    const pg = { APP_PROFILE: 'local', LOCAL_DB: 'postgres', LOCAL_DATABASE_URL: 'postgres://u@localhost:5432/app' };
    expect(loadConfig({ APP_PROFILE: 'local' }).publicSources.mode).toBe('fixture');
    expect(() => loadConfig({ APP_PROFILE: 'local', PUBLIC_SOURCES_MODE: 'live' })).toThrow(/in-memory database uses the fixture files/);
    expect(loadConfig(pg).publicSources.mode).toBe('live');
    expect(loadConfig({ ...pg, PUBLIC_SOURCES_MODE: 'fixture' }).publicSources.mode).toBe('fixture');
    expect(loadConfig({ APP_PROFILE: 'dev', ...real }).publicSources.mode).toBe('live');
  });
  it('local refuses the real API', () => {
    expect(() => loadConfig({ APP_PROFILE: 'local', CC_BASE_URL: 'https://api.io.constructconnect.com/ccpi/v2' })).toThrow(/not localhost/);
  });

  it.each(['dev', 'prod'])('%s uses the real API and PostgreSQL', (APP_PROFILE) => {
    const c = loadConfig({ APP_PROFILE, ...real });
    expect(c.dbMode).toBe('postgres');
    expect(c.baseUrl).toBe('https://api.io.constructconnect.com/ccpi/v2');
    expect(c.dbSsl).toBe(true);
    expect(loadConfig({ APP_PROFILE, ...real, DB_SSL: 'false' }).dbSsl).toBe(false);
  });

  it.each(['dev', 'prod'])('%s refuses the mock and missing secrets', (APP_PROFILE) => {
    expect(() => loadConfig({ APP_PROFILE, ...real, CC_BASE_URL: 'http://localhost:4010/ccpi/v2' })).toThrow(/localhost/);
    expect(() => loadConfig({ APP_PROFILE, DATABASE_URL: real.DATABASE_URL })).toThrow(/CC_API_KEY/);
    expect(() => loadConfig({ APP_PROFILE, CC_API_KEY: 'k' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ APP_PROFILE, CC_API_KEY: 'k', DATABASE_URL: real.DATABASE_URL })).toThrow(/SERVICE_BUS_NAMESPACE/);
  });
});
