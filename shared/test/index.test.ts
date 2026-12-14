import { describe, expect, it } from 'vitest';
import {
  InMemoryQueue,
  LeadEntity,
  PayloadEntity,
  createDataSource,
  createLogger,
  leadMessageId,
  loadDbConfig,
  parseLeadMessage,
  parseProfile,
  redactUrl,
  type OutgoingMessage,
} from '../src/index.js';

const log = createLogger('test', 'silent');
const msg = (n: number): OutgoingMessage => ({ messageId: leadMessageId(1, n), body: { payloadId: 1, project: { ccpiProjectId: n } } });

describe('profile and DB config', () => {
  it('requires a valid APP_PROFILE', () => {
    expect(() => parseProfile(undefined)).toThrow(/APP_PROFILE is required/);
    expect(() => parseProfile('test')).toThrow(/must be one of/);
  });

  it('local uses the in-memory DB and ignores DATABASE_URL', () => {
    expect(loadDbConfig({ APP_PROFILE: 'local', DATABASE_URL: 'postgres://x' })).toEqual({ profile: 'local', dbMode: 'memory', databaseUrl: undefined, dbSsl: false });
  });

  it('local with LOCAL_DB=postgres uses LOCAL_DATABASE_URL, localhost only, no TLS', () => {
    const env = { APP_PROFILE: 'local', LOCAL_DB: 'postgres' };
    expect(() => loadDbConfig(env)).toThrow(/LOCAL_DATABASE_URL is required/);
    expect(() => loadDbConfig({ ...env, LOCAL_DATABASE_URL: 'postgres://u:p@db.example.com/x' })).toThrow(/localhost/);
    expect(() => loadDbConfig({ APP_PROFILE: 'local', LOCAL_DB: 'x' })).toThrow(/LOCAL_DB must be/);
    expect(loadDbConfig({ ...env, LOCAL_DATABASE_URL: 'postgres://u:p@localhost:5432/x', DATABASE_URL: 'postgres://remote/y' })).toEqual({
      profile: 'local', dbMode: 'postgres', databaseUrl: 'postgres://u:p@localhost:5432/x', dbSsl: false,
    });
  });
  it.each(['dev', 'prod'])('%s requires DATABASE_URL and defaults to TLS', (APP_PROFILE) => {
    expect(() => loadDbConfig({ APP_PROFILE })).toThrow(/DATABASE_URL/);
    expect(loadDbConfig({ APP_PROFILE, DATABASE_URL: 'postgres://u:p@h/db' })).toMatchObject({ dbMode: 'postgres', dbSsl: true });
    expect(loadDbConfig({ APP_PROFILE, DATABASE_URL: 'postgres://u:p@h/db', DB_SSL: 'false' }).dbSsl).toBe(false);
  });

  it('masks credentials in database URLs', () => {
    expect(redactUrl('postgres://user:secret@host:5432/db')).toBe('postgres://***@host:5432/db');
  });
});

describe('createDataSource', () => {
  it('applies db/schema.sql to the in-memory database (payload and lead tables)', async () => {
    const ds = await createDataSource({ profile: 'local', dbMode: 'memory', dbSsl: false }, log);
    expect(await ds.getRepository(PayloadEntity).count()).toBe(0);
    expect(await ds.getRepository(LeadEntity).count()).toBe(0);
    await ds.destroy();
  });

  it('refuses the in-memory database outside local', async () => {
    await expect(createDataSource({ profile: 'prod', dbMode: 'memory', dbSsl: false }, log)).rejects.toThrow(/only allowed/);
  });
});

describe('InMemoryQueue', () => {
  it('delivers every message to the handler as a JSON copy', async () => {
    const got: unknown[] = [];
    const q = new InMemoryQueue('local', async (b) => got.push(b), log);
    const m = msg(1);
    await q.send(m);
    await q.send(msg(2));
    await q.drain();
    expect(got).toEqual([m.body, msg(2).body]);
    expect(got[0]).not.toBe(m.body);
    expect(q.delivered).toBe(2);
  });

  it('retries a failing message and dead-letters it after maxDeliveryCount', async () => {
    let calls = 0;
    const q = new InMemoryQueue('local', async () => {
      calls++;
      throw new Error('db down');
    }, log, 3);
    await q.send(msg(1));
    await q.drain();
    expect(calls).toBe(3);
    expect(q.deadLetters).toEqual([{ messageId: '1-1', body: msg(1).body, deliveryCount: 3, reason: 'db down' }]);
  });

  it('succeeds on redelivery without dead-lettering', async () => {
    let calls = 0;
    const q = new InMemoryQueue('local', async () => {
      if (++calls < 3) throw new Error('transient');
    }, log);
    await q.send(msg(1));
    await q.drain();
    expect(q.deadLetters).toHaveLength(0);
    expect(q.delivered).toBe(1);
  });

  it('is refused outside the local profile', () => {
    expect(() => new InMemoryQueue('dev', async () => undefined, log)).toThrow(/only allowed/);
  });
});

describe('parseLeadMessage', () => {
  it('accepts objects and JSON strings', () => {
    expect(parseLeadMessage({ payloadId: 1, project: {} })).toEqual({ payloadId: 1, project: {} });
    expect(parseLeadMessage('{"payloadId":1,"project":{},"transmissionId":"t"}')).toMatchObject({ transmissionId: 't' });
  });

  it('rejects bodies that are not lead messages', () => {
    expect(() => parseLeadMessage(null)).toThrow(/not an object/);
    expect(() => parseLeadMessage({ project: {} })).toThrow(/payloadId/);
    expect(() => parseLeadMessage({ payloadId: 1 })).toThrow(/project/);
    expect(() => parseLeadMessage('not json')).toThrow();
  });
});
