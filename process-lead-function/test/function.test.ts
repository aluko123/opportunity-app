import type { InvocationContext } from '@azure/functions';
import { describe, expect, it } from 'vitest';
import { processLeadHandler } from '../src/functions/processLead.js';

const context = { invocationId: 'test', triggerMetadata: { messageId: 'm1', deliveryCount: 1 } } as unknown as InvocationContext;

describe('processLead Azure Function handler', () => {
  it('rejects a body that is not a lead message (so it is retried, then dead-lettered)', async () => {
    await expect(processLeadHandler({ hello: 'world' }, context)).rejects.toThrow(/payloadId/);
  });

  it('refuses to run with APP_PROFILE=local', async () => {
    const before = process.env.APP_PROFILE;
    process.env.APP_PROFILE = 'local';
    try {
      await expect(processLeadHandler({ payloadId: 1, project: { ccpiProjectId: 1 } }, context)).rejects.toThrow(/local-runner/);
    } finally {
      process.env.APP_PROFILE = before;
    }
  });
});
