import { KafkaJS } from '@confluentinc/kafka-javascript';
import { TRACEPARENT_HEADER } from '@wisetalk/server-observability';

export interface OutgoingMessage {
  topic: string;
  key: string;
  /** Serialized event body. */
  value: string;
  /** Stable id of the event; consumers dedupe on it (never on the Kafka offset). */
  messageId: string;
  /** W3C trace context to carry in the `traceparent` Kafka header, so the consumer joins the trace. */
  traceparent?: string;
}

export interface EventPublisher {
  /** Resolves only after the broker acknowledged the message; rejects otherwise. */
  publish(message: OutgoingMessage): Promise<void>;
}

export interface KafkaPublisher extends EventPublisher {
  disconnect(): Promise<void>;
}

export interface KafkaPublisherOptions {
  brokers: string[];
  clientId: string;
  /** Upper bound for one publish (delivery incl. retries) before it rejects. Default 5000. */
  sendTimeoutMs?: number;
}

export const MESSAGE_ID_HEADER = 'message-id';

function kafkaHeaders(message: OutgoingMessage): Record<string, string> {
  const headers: Record<string, string> = { [MESSAGE_ID_HEADER]: message.messageId };
  if (message.traceparent !== undefined) headers[TRACEPARENT_HEADER] = message.traceparent;
  return headers;
}

export async function createKafkaPublisher(options: KafkaPublisherOptions): Promise<KafkaPublisher> {
  const sendTimeoutMs = options.sendTimeoutMs ?? 5000;
  const kafka = new KafkaJS.Kafka({
    kafkaJS: { brokers: options.brokers, clientId: options.clientId, logLevel: KafkaJS.logLevel.NOTHING },
  });
  const producer = kafka.producer({
    'message.timeout.ms': sendTimeoutMs,
    kafkaJS: { acks: -1 },
  });
  await producer.connect();
  return {
    async publish(message) {
      await producer.send({
        topic: message.topic,
        messages: [{ key: message.key, value: message.value, headers: kafkaHeaders(message) }],
      });
    },
    async disconnect() {
      await producer.disconnect();
    },
  };
}
