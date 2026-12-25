import { KafkaJS } from '@confluentinc/kafka-javascript';
import type pg from 'pg';

/** DDL of the tables the relay and the inbox helper expect, in a fixture schema. */
export async function createFixtureTables(admin: pg.Pool, schema: string): Promise<void> {
  await admin.query(`create schema ${schema}`);
  await admin.query(`
    create table ${schema}.outbox (
      id bigserial primary key,
      message_id uuid not null unique default gen_random_uuid(),
      topic text not null,
      key text not null,
      payload jsonb not null,
      created_at timestamptz not null default now(),
      published_at timestamptz,
      traceparent text
    )`);
  await admin.query(`
    create table ${schema}.inbox (
      message_id uuid primary key,
      received_at timestamptz not null default now()
    )`);
}

export interface Collected {
  topic: string;
  key: string | null;
  messageId: string | undefined;
  value: string;
}

/** Independent wire-level reader (not the library's consumer): collects everything on a topic. */
export async function collectMessages(brokers: string[], topic: string): Promise<{ messages: Collected[]; stop(): Promise<void> }> {
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.NOTHING } });
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({ topics: [{ topic, numPartitions: 1 }] });
  await admin.disconnect();
  const consumer = kafka.consumer({ kafkaJS: { groupId: `collector-${Math.random().toString(36).slice(2)}`, fromBeginning: true } });
  await consumer.connect();
  await consumer.subscribe({ topics: [topic] });
  const messages: Collected[] = [];
  await consumer.run({
    eachMessage: async ({ topic: t, message }) => {
      messages.push({
        topic: t,
        key: message.key?.toString() ?? null,
        messageId: message.headers?.['message-id']?.toString(),
        value: message.value?.toString() ?? '',
      });
    },
  });
  return {
    messages,
    async stop() {
      await consumer.disconnect();
    },
  };
}
