// Azure Function `processLead` in Function App func-oie-process-lead-<env>.
// Trigger: Service Bus queue SERVICE_BUS_QUEUE (sbq-project-leads) in namespace sbns-oie-<env>.
// Throwing makes Service Bus redeliver the message; after the queue's max delivery count (default 10)
// it is moved to the dead-letter queue.
import { app, type InvocationContext } from '@azure/functions';
import { createDataSource, createLogger, loadDbConfig, methodLogger, parseLeadMessage } from '@opportunity-app/shared';
import type { DataSource } from 'typeorm';
import { processLead } from '../lead/processLead.js';

const rootLog = createLogger('process-lead-function');

// One DataSource per Function instance, created on the first message and reused.
let dataSource: Promise<DataSource> | undefined;
function getDataSource(): Promise<DataSource> {
  dataSource ??= (async () => {
    const cfg = loadDbConfig();
    if (cfg.profile === 'local') {
      throw new Error('APP_PROFILE=local runs processLead through local-runner; the Function needs APP_PROFILE=dev or prod');
    }
    return createDataSource(cfg, rootLog);
  })().catch((err: unknown) => {
    dataSource = undefined; // retry the connection on the next message
    throw err;
  });
  return dataSource;
}

export async function processLeadHandler(message: unknown, context: InvocationContext): Promise<void> {
  const meta = context.triggerMetadata ?? {};
  const baseLog = rootLog.child({ invocationId: context.invocationId, messageId: meta.messageId, deliveryCount: meta.deliveryCount });
  const log = methodLogger(baseLog, 'ProcessLeadFunction', 'handler');
  let body;
  try {
    body = parseLeadMessage(message);
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'Message rejected: body is not a lead message');
    throw err;
  }
  const msgLog = body.transmissionId ? baseLog.child({ transmissionId: body.transmissionId }) : baseLog;
  log.debug({ payloadId: body.payloadId, ccpiProjectId: body.project.ccpiProjectId ?? null, source: body.publicSource ? 'public' : 'cc' }, 'Message received: processing lead');
  try {
    const result = await processLead(await getDataSource(), body, msgLog, { ruleCacheMs: Number(process.env.RULES_CACHE_SECONDS ?? 300) * 1000 });
    log.info(
      { payloadId: body.payloadId, ccpiProjectId: body.project.ccpiProjectId ?? null, outcome: result.outcome, leadId: result.leadId, status: 'status' in result ? result.status : undefined },
      'Message completed',
    );
  } catch (err) {
    log.error(
      { payloadId: body.payloadId, ccpiProjectId: body.project.ccpiProjectId ?? null, err: err instanceof Error ? err.message : String(err) },
      'Message failed: Service Bus will redeliver it, then dead-letter after the max delivery count',
    );
    throw err;
  }
}

app.serviceBusQueue('processLead', {
  connection: 'ServiceBusConnection',
  queueName: '%SERVICE_BUS_QUEUE%',
  handler: processLeadHandler,
});
