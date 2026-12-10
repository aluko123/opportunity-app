import type { ServiceBusClient, ServiceBusSender } from '@azure/service-bus';
import { methodLogger, type Logger, type OutgoingMessage, type Publisher } from '@opportunity-app/shared';

/**
 * Sends lead messages to an Azure Service Bus queue (dev / prod).
 * Auth: DefaultAzureCredential = `az login` on your machine, managed identity in Azure. No connection string.
 */
export class ServiceBusPublisher implements Publisher {
  readonly kind = 'servicebus' as const;

  private constructor(
    private readonly client: ServiceBusClient,
    private readonly sender: ServiceBusSender,
    private readonly baseLog: Logger,
  ) {}

  static async create(namespace: string, queue: string, baseLog: Logger): Promise<ServiceBusPublisher> {
    const log = methodLogger(baseLog, 'ServiceBusPublisher', 'create');
    const [{ ServiceBusClient }, { DefaultAzureCredential }] = await Promise.all([
      import('@azure/service-bus'),
      import('@azure/identity'),
    ]);
    const host = namespace.includes('.') ? namespace : `${namespace}.servicebus.windows.net`;
    log.info({ namespace: host, queue }, 'Using Azure Service Bus: authenticating with DefaultAzureCredential');
    const client = new ServiceBusClient(host, new DefaultAzureCredential());
    return new ServiceBusPublisher(client, client.createSender(queue), baseLog);
  }

  async send(message: OutgoingMessage): Promise<void> {
    await this.sender.sendMessages({
      messageId: message.messageId,
      body: message.body,
      contentType: 'application/json',
      subject: 'project-lead',
      applicationProperties: {
        payloadId: message.body.payloadId,
        ccpiProjectId: Number(message.body.project.ccpiProjectId),
        ...(message.body.transmissionId && { transmissionId: message.body.transmissionId }),
      },
    });
    methodLogger(this.baseLog, 'ServiceBusPublisher', 'send').debug({ messageId: message.messageId }, 'Message sent to Service Bus');
  }

  async close(): Promise<void> {
    await this.sender.close();
    await this.client.close();
  }
}
