import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockServer } from '../mock/mock-api.js';
import { runLocal } from '../src/index.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = await startMockServer(0);
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/ccpi/v2`;
});
afterAll(() => void server.close());

describe('runLocal (end to end: mock API -> payload -> queue -> processLead -> lead)', () => {
  it('stores every page, publishes every project and creates one lead per project', async () => {
    const r = await runLocal({ APP_PROFILE: 'local', CC_BASE_URL: baseUrl }, 'silent');
    expect(r.exitCode).toBe(0);
    expect(r.job.batch).toMatchObject({ pages: 3, projects: 60 });
    expect(r.job.published.payloads.map((p) => p.status)).toEqual(['Published', 'Published', 'Published']);
    expect(r.delivered).toBe(60);
    expect(r.deadLettered).toBe(0);
    expect(r.leads).toBe(60);
  });

  it('refuses any profile other than local', async () => {
    await expect(runLocal({ APP_PROFILE: 'dev', CC_API_KEY: 'k', DATABASE_URL: 'postgres://x@h/d', SERVICE_BUS_NAMESPACE: 'sbns-oie-dev' }, 'silent')).rejects.toThrow(
      /only runs with APP_PROFILE=local/,
    );
  });
});
