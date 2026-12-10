import { methodLogger, type Logger } from '../logger.js';
import type { LeadMessage, OutgoingMessage, Publisher } from './publisher.js';

export interface DeadLetter {
  messageId: string;
  body: LeadMessage;
  deliveryCount: number;
  reason: string;
}

/**
 * Local stand-in for the sbq-project-leads queue plus the processLead Function trigger.
 * Messages are delivered to the handler in the same process, retried up to maxDeliveryCount
 * (Service Bus default: 10), then kept in an in-memory dead-letter list.
 * Only allowed with APP_PROFILE=local.
 */
export class InMemoryQueue implements Publisher {
  readonly kind = 'memory' as const;
  readonly deadLetters: DeadLetter[] = [];
  delivered = 0;
  private readonly pending: OutgoingMessage[] = [];
  private worker?: Promise<void>;

  constructor(
    profile: string,
    private readonly handler: (body: LeadMessage) => Promise<unknown>,
    private readonly baseLog: Logger,
    private readonly maxDeliveryCount = 10,
  ) {
    if (profile !== 'local') throw new Error(`In-memory queue is only allowed with APP_PROFILE=local (got ${profile})`);
  }

  async send(message: OutgoingMessage): Promise<void> {
    // Serialize like a real broker would, so non-JSON values fail here and not only in Azure.
    const copy = JSON.parse(JSON.stringify(message)) as OutgoingMessage;
    this.pending.push(copy);
    methodLogger(this.baseLog, 'InMemoryQueue', 'send').debug({ messageId: message.messageId, queued: this.pending.length }, 'Message enqueued: will be delivered to processLead in this process');
    this.worker ??= this.run().finally(() => {
      this.worker = undefined;
    });
  }

  /** Resolves once every queued message has been delivered or dead-lettered. */
  async drain(): Promise<void> {
    while (this.worker) await this.worker;
  }

  async close(): Promise<void> {
    await this.drain();
  }

  private async run(): Promise<void> {
    const log = methodLogger(this.baseLog, 'InMemoryQueue', 'deliver');
    // Yield once so the sender continues before delivery starts, as with a real queue.
    await Promise.resolve();
    for (let msg = this.pending.shift(); msg; msg = this.pending.shift()) {
      for (let delivery = 1; ; delivery++) {
        try {
          await this.handler(msg.body);
          this.delivered++;
          log.debug({ messageId: msg.messageId, delivery }, 'Message completed: processLead succeeded');
          break;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          if (delivery >= this.maxDeliveryCount) {
            this.deadLetters.push({ messageId: msg.messageId, body: msg.body, deliveryCount: delivery, reason });
            log.error({ messageId: msg.messageId, delivery, reason }, 'Message dead-lettered: max delivery count reached');
            break;
          }
          log.warn({ messageId: msg.messageId, delivery, maxDeliveryCount: this.maxDeliveryCount, reason }, 'Delivery failed: processLead threw, redelivering');
        }
      }
    }
  }
}
