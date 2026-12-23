import {
  InMemoryQueue,
  projectHash,
  LeadEntity,
  createDataSource,
  createLogger,
  leadKey,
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
  const addLead = (ccpiProjectId: number, status = 'New') =>
    leads.insert({ id: ccpiProjectId, ccpiProjectId, source: 'cc', status, creationDate: new Date(), lastUpdateDate: new Date() } as never);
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
    expect(r.payloads).toEqual([{ payloadId: id, status: 'Published', sent: 4, skippedFinal: 0, skippedUnchanged: 0, skippedNoId: 0, failed: 0 }]);
    expect(pub.sent.map((m) => m.messageId)).toEqual([0, 1, 2, 3].map((i) => `${id}-${333_000 + i}`));
    expect(pub.sent[0]!.body).toEqual({ payloadId: id, project: project(0), transmissionId: 'tx-1' });
    const [row] = await payloads.findAll();
    expect(row!.status).toBe('Published');
    expect(row!.lastUpdateDate.getTime()).toBeGreaterThanOrEqual(row!.creationDate.getTime());
  });

  it('sends an existing lead too (processLead updates it); skips a lead in a final status and a project without ccpiProjectId', async () => {
    const { ds, payloads, addLead } = await setup();
    await addLead(333_000); // existing, still open: updated by processLead
    await addLead(333_001, 'Won'); // final: never updated, so nothing is sent
    await addLead(333_002, 'Ignored');
    const noId = { ...project(5), ccpiProjectId: null };
    await payloads.insert(page([project(0), project(1), project(2), noId]), 'cc', new Date());
    const pub = new RecordingPublisher();
    const r = await publishPayloads(cfg, ds, payloads, pub, log);
    expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 1, skippedFinal: 2, skippedNoId: 1, failed: 0 });
    expect(pub.sent.map((m) => m.body.project.ccpiProjectId)).toEqual([333_000]);
  });

  it('a payload where every project is skipped is Published', async () => {
    const { ds, payloads, addLead } = await setup();
    await addLead(333_000, 'Lost');
    await payloads.insert(page([project(0), { ...project(1), ccpiProjectId: null }]), 'cc', new Date());
    const r = await publishPayloads(cfg, ds, payloads, new RecordingPublisher(), log);
    expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 0, skippedFinal: 1, skippedNoId: 1 });
  });

  describe('public payloads', () => {
    const META = { id: 7, name: 'nashville_building_permits_issued', kind: 'arcgis', stateCode: 'TN', quality: 'record' as const };
    const permit = (n: number, extra: Partial<CcpiProject> = {}): CcpiProject => ({
      ccpiProjectId: null, title: `New warehouse ${n}`, address: [{ AddressLine1: `${n} Main St`, City: 'Nashville', StateProvince: 'TN' }], ...extra,
    });
    const keyOf = (n: number) => leadKey({ street: `${n} Main St`, city: 'Nashville', state: 'TN', title: `New warehouse ${n}` })!;

    it('identifies a project by its address and title: message id <payloadId>-<publicLeadId>, with the source it came from', async () => {
      const { ds, payloads } = await setup();
      const id = await payloads.insert({ ...page([permit(1), permit(2)]), publicSource: META }, 'public', new Date());
      const pub = new RecordingPublisher();
      const r = await publishPayloads(cfg, ds, payloads, pub, log, 'tx-9');
      expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 2, skippedFinal: 0, skippedNoId: 0 });
      expect(pub.sent.map((m) => m.messageId)).toEqual([`${id}-${keyOf(1).publicLeadId}`, `${id}-${keyOf(2).publicLeadId}`]);
      expect(pub.sent[0]!.body).toMatchObject({ payloadId: id, transmissionId: 'tx-9', publicSource: META });
    });

    it('sends the city centre stored for a project with it, and none for a project without one', async () => {
      const { ds, payloads } = await setup();
      const centre = { city: 'Nashville', state: 'TN', latitude: 36.17, longitude: -86.78 };
      await payloads.insert({ ...page([permit(1), permit(2)]), publicSource: META, cityCentres: [centre, null] }, 'public', new Date());
      const pub = new RecordingPublisher();
      await publishPayloads(cfg, ds, payloads, pub, log);
      expect(pub.sent[0]!.body.cityCentre).toEqual(centre);
      expect(pub.sent[1]!.body).not.toHaveProperty('cityCentre');
    });

    it('a public project with no ccpiProjectId is not "missing an id"; one with no title is skipped', async () => {
      const { ds, payloads } = await setup();
      await payloads.insert({ ...page([permit(1), { ccpiProjectId: null, title: '', address: [] }]), publicSource: META }, 'public', new Date());
      const pub = new RecordingPublisher();
      const r = await publishPayloads(cfg, ds, payloads, pub, log);
      expect(r.payloads[0]).toMatchObject({ sent: 1, skippedNoId: 1 });
    });

    it('skips a public lead in a final status, finding it by its key', async () => {
      const { ds, payloads } = await setup();
      const key = keyOf(1);
      await ds.getRepository(LeadEntity).insert({
        id: 5, source: 'public', ccpiProjectId: null, dedupeKey: key.dedupeKey, publicLeadId: key.publicLeadId, status: 'Rejected', creationDate: new Date(), lastUpdateDate: new Date(),
      } as never);
      await payloads.insert({ ...page([permit(1), permit(2)]), publicSource: META }, 'public', new Date());
      const pub = new RecordingPublisher();
      const r = await publishPayloads(cfg, ds, payloads, pub, log);
      expect(r.payloads[0]).toMatchObject({ sent: 1, skippedFinal: 1 });
    });
  });

  it('skips a CC project whose stored hash matches, sends a changed one and one with no stored hash', async () => {
    const { ds, payloads, addLead } = await setup();
    await addLead(333_000);
    await addLead(333_001);
    await addLead(333_002);
    const leads = ds.getRepository(LeadEntity);
    await leads.update({ id: 333_000 }, { sourceHashes: { cc: projectHash(project(0)) } } as never);
    await leads.update({ id: 333_001 }, { sourceHashes: { cc: projectHash({ ...project(1), title: 'old' }) } } as never);
    await payloads.insert(page([0, 1, 2].map(project)), 'cc', new Date());
    const pub = new RecordingPublisher();
    const r = await publishPayloads(cfg, ds, payloads, pub, log);
    expect(r.payloads[0]).toMatchObject({ status: 'Published', sent: 2, skippedUnchanged: 1 });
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
