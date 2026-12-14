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

describe('runLocal (end to end: mock API -> payload -> queue -> processLead -> rules -> lead + audit)', () => {
  it('stores every page, publishes every project and creates one lead per project', async () => {
    const r = await runLocal({ APP_PROFILE: 'local', CC_BASE_URL: baseUrl }, 'silent');
    expect(r.exitCode).toBe(0);
    expect(r.job.batch).toMatchObject({ pages: 3, projects: 60 });
    expect(r.job.published.payloads.map((p) => p.status)).toEqual(['Published', 'Published', 'Published']);
    expect(r.delivered).toBe(60);
    expect(r.deadLettered).toBe(0);
    expect(r.leads).toBe(60);
    // Every project gets a lead with the status of its deciding rule, and one audited evaluation.
    expect(r.leadStatuses).toEqual({ Send: 12, Stop: 45, Research: 3 });
    expect(r.evaluations).toBe(60);
    expect(r.evaluationDetails).toBeGreaterThan(60 * 76); // 33 calculated fields + 43 scoring rules + the qualification rules run
  });

  it('refuses any profile other than local', async () => {
    await expect(runLocal({ APP_PROFILE: 'dev', CC_API_KEY: 'k', DATABASE_URL: 'postgres://x@h/d', SERVICE_BUS_NAMESPACE: 'sbns-oie-dev' }, 'silent')).rejects.toThrow(
      /only runs with APP_PROFILE=local/,
    );
  });
});
