import {
  InMemoryQueue,
  LeadEntity,
  createDataSource,
  createLogger,
  type CcpiProject,
  type OutgoingMessage,
  type Publisher,
} from '@opportunity-app/shared';
import { describe, expect, it } from 'vitest';
import { PayloadRepository, publishPayloads, publishStatus } from '../src/index.js';

const log = createLogger('test', 'silent');
const cfg = { publishStaleMinutes: 30 };

const project = (i: number): CcpiProject => ({ projectId: 7_000_000 + i, ccpiProjectId: 333_000 + i, title: `Project ${i}` });
const page = (projects: CcpiProject[]) => ({ totalRowCount: projects.length, rowsReturned: projects.length, results: projects });

/** Records what was sent; fails every send after `failAfter` messages. */
class RecordingPublisher implements Publisher {
  readonly kind = 'memory' as const;
  readonly sent: OutgoingMessage[] = [];
  constructor(private readonly failAfter = Infinity) {}
  async send(m: OutgoingMessage): Promise<void> {
    if (this.sent.length >= this.failAfter) throw new Error('broker down');
    this.sent.push(m);
  }
  async close(): Promise<void> {}
}

async function setup() {
  const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
  const payloads = new PayloadRepository(ds, log);
  const leads = ds.getRepository(LeadEntity);
  /** Inserts a lead row directly, as processLead would. */
  const addLead = (ccpiProjectId: number) =>
    leads.insert({ id: ccpiProjectId, ccpiProjectId, status: 'New', creationDate: new Date(), lastUpdateDate: new Date() });
  return { ds, payloads, addLead };
}

describe('publishStatus', () => {
  it('derives the status from sent and failed counts', () => {
    expect(publishStatus(10, 0)).toBe('Published');
    expect(publishStatus(0, 0)).toBe('Published');
    expect(publishStatus(0, 3)).toBe('Failed');
    expect(publishStatus(2, 3)).toBe('PartiallyFailed');
  });
});

describe('publishPayloads', () => {
  it('sends one message per project with a deterministic MessageId and marks the payload Published', async () => {
    const { ds, payloads } = await setup();
    const id = await payloads.insert(page([0, 1, 2, 3].map(project)), 'cc', new Date());
    const pub = new RecordingPublisher();
    const r = await publishPayloads(cfg, ds, payloads, pub, log, 'tx-1');
    expect(r.payloads).toEqual([{ payloadId: id, status: 'Published', sent: 4, skippedExisting: 0, skippedNoId: 0, failed: 0 }]);
    expect(pub.sent.map((m) => m.messageId)).toEqual([0, 1, 2, 3].map((i) => `${id}-${333_000 + i}`));
    expect(pub.sent[0]!.body).toEqual({ payloadId: id, project: project(0), transmissionId: 'tx-1' });
    const [row] = await payloads.findAll();
    expect(row!.status).toBe('Published');
    expect(row!.lastUpdateDate.getTime()).toBeGreaterThanOrEqual(row!.creationDate.getTime());
  });

  it('skips existing leads and projects without ccpiProjectId; all-skipped is Published', async () => {
    const { ds, payloads, addLead } = await setup();
    await addLead(333_000);
    await addLead(333_001);
    const noId = { ...project(5), ccpiProjectId: null };
    await payloads.insert(page([project(0), project(1), noId]), 'cc', new Date());
    const pub = new RecordingPublisher();
    const r = await publishPayloads(cfg, ds, payloads, pub, log);
    expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 0, skippedExisting: 2, skippedNoId: 1, failed: 0 });
    expect(pub.sent).toHaveLength(0);
  });

  it('marks an empty page Published', async () => {
    const { ds, payloads } = await setup();
    await payloads.insert(page([]), 'cc', new Date());
    const r = await publishPayloads(cfg, ds, payloads, new RecordingPublisher(), log);
    expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 0 });
  });

  it('marks Failed when nothing is sent and PartiallyFailed when some are sent', async () => {
    const a = await setup();
    await a.payloads.insert(page([0, 1, 2].map(project)), 'cc', new Date());
    let r = await publishPayloads(cfg, a.ds, a.payloads, new RecordingPublisher(0), log);
    expect(r.payloads[0]).toMatchObject({ status: 'Failed', sent: 0, failed: 3 });

    const b = await setup();
    await b.payloads.insert(page([0, 1, 2].map(project)), 'cc', new Date());
    r = await publishPayloads(cfg, b.ds, b.payloads, new RecordingPublisher(2), log);
    expect(r.payloads[0]).toMatchObject({ status: 'PartiallyFailed', sent: 2, failed: 1 });
    expect((await b.payloads.findAll())[0]!.status).toBe('PartiallyFailed');
  });

  it('does not touch rows that are already Published, Failed or PartiallyFailed', async () => {
    const { ds, payloads } = await setup();
    for (const status of ['Published', 'Failed', 'PartiallyFailed'] as const) {
      const id = await payloads.insert(page([project(0)]), 'cc', new Date());
      await payloads.setStatus(id, status);
    }
    const r = await publishPayloads(cfg, ds, payloads, new RecordingPublisher(), log);
    expect(r.claimed).toBe(0);
  });

  it('works with the in-memory queue as publisher', async () => {
    const { ds, payloads } = await setup();
    const received: unknown[] = [];
    const queue = new InMemoryQueue('local', async (body) => received.push(body), log);
    await payloads.insert(page([0, 1].map(project)), 'cc', new Date());
    await publishPayloads(cfg, ds, payloads, queue, log);
    await queue.drain();
    expect(received).toHaveLength(2);
  });
});

describe('claim', () => {
  it('lets only one caller claim a row', async () => {
    const { payloads } = await setup();
    const id = await payloads.insert(page([]), 'cc', new Date());
    const staleBefore = new Date(Date.now() - 30 * 60_000);
    expect(await payloads.claim(id, staleBefore)).not.toBeNull();
    expect(await payloads.claim(id, staleBefore)).toBeNull();
  });

  it('reclaims a row stuck in Publishing past the stale time', async () => {
    const { payloads } = await setup();
    const id = await payloads.insert(page([]), 'cc', new Date());
    await payloads.claim(id, new Date(0));
    // A stale cutoff after the claim time makes the row count as stuck.
    const later = new Date(Date.now() + 60_000);
    expect(await payloads.findPublishableIds(later)).toEqual([id]);
    expect(await payloads.claim(id, later)).not.toBeNull();
  });
});
