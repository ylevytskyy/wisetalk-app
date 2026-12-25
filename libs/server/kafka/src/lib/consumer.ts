import { Logger } from '@nestjs/common';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { SpanKind } from '@opentelemetry/api';
import { inSpan, TRACEPARENT_HEADER } from '@wisetalk/server-observability';
import { MESSAGE_ID_HEADER } from './publisher';

export interface IncomingMessage {
  topic: string;
  key: string | null;
  value: string;
  /** From the `message-id` header set by the publisher; dedupe on this. */
  messageId: string;
}

export interface KafkaConsumerOptions {
  brokers: string[];
  groupId: string;
  topic: string;
  /**
   * Resolve = processed (offset may commit); reject = transient failure, redelivered after a backoff.
   * A message that can never succeed (no or malformed `message-id`) is skipped before the handler is called.
   */
  handler: (message: IncomingMessage) => Promise<void>;
  /** Default 10000. */
  sessionTimeoutMs?: number;
  /** Where skipped messages are reported (name and reason only, never key or payload). Default: Nest Logger. */
  /** First pause after a handler failure; doubles per consecutive failure. Default 500. */
  retryBackoffMs?: number;
  /** Cap for the pause. Default 10000 (keep well under the session timeout). */
  retryBackoffMaxMs?: number;
  logger?: Pick<Console, 'warn' | 'error'>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * At-least-once consumer for one topic: the offset moves only after `handler` resolved, so a crash
 * or a rejection means redelivery. Pair the handler with `applyOnce` to make the effect exactly-once.
 */
export class KafkaConsumerHost {
  private consumer: ReturnType<KafkaJS.Kafka['consumer']> | undefined;
  private count = 0;
  private failures = 0;

  constructor(private readonly options: KafkaConsumerOptions) {}

  /** Messages the handler has finished (duplicates included). */
  get delivered(): number {
    return this.count;
  }

  async start(): Promise<void> {
    const { brokers, groupId, topic, handler, sessionTimeoutMs } = this.options;
    const baseMs = this.options.retryBackoffMs ?? 500;
    const maxMs = this.options.retryBackoffMaxMs ?? 10_000;
    const log = this.options.logger ?? new Logger('kafka-consumer');
    const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers, clientId: groupId, logLevel: KafkaJS.logLevel.ERROR } });
    // Create the topic up front: a group that subscribes to a missing topic can sit idle for minutes.
    const admin = kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({ topics: [{ topic, numPartitions: 1 }] });
    } finally {
      await admin.disconnect();
    }
    const consumer = kafka.consumer({
      kafkaJS: { groupId, fromBeginning: true, autoCommit: true, sessionTimeout: sessionTimeoutMs ?? 10_000 },
    });
    await consumer.connect();
    await consumer.subscribe({ topics: [topic] });
    await consumer.run({
      eachMessage: async ({ topic: t, partition, message }) => {
        const messageId = message.headers?.[MESSAGE_ID_HEADER]?.toString();
        // Permanent failure: redelivery cannot fix it, and throwing would make the client refetch the same
        // message forever and stall the partition. Log (no key/payload) and skip so the offset moves on.
        const problem = messageId === undefined ? 'missing' : UUID.test(messageId) ? undefined : 'not a UUID';
        if (problem !== undefined || messageId === undefined) {
          log.error(`skipping message ${t}[${partition}]@${message.offset}: ${MESSAGE_ID_HEADER} header ${problem}`);
          return;
        }
        try {
          // The consume span joins the producer's trace through the `traceparent` header.
          await inSpan(
            `${t} process`,
            {
              kind: SpanKind.CONSUMER,
              parentTraceparent: message.headers?.[TRACEPARENT_HEADER]?.toString() ?? null,
              attributes: { 'messaging.system': 'kafka', 'messaging.destination.name': t },
            },
            () => handler({ topic: t, key: message.key?.toString() ?? null, value: message.value?.toString() ?? '', messageId }),
          );
        } catch (err) {
          // Transient failure: throwing makes the client redeliver. Pause first (exponential, capped) so a
          // down database or broker is not hammered by an immediate refetch of the same message.
          const pause = Math.min(baseMs * 2 ** Math.min(this.failures, 20), maxMs);
          this.failures++;
          log.warn(`handler failed for ${t}[${partition}]@${message.offset} (${err instanceof Error ? err.name : typeof err}), retrying in ${pause} ms`);
          await new Promise((r) => setTimeout(r, pause));
          throw err;
        }
        this.failures = 0;
        this.count++;
      },
    });
    this.consumer = consumer;
  }

  async stop(): Promise<void> {
    await this.consumer?.disconnect();
    this.consumer = undefined;
  }
}
