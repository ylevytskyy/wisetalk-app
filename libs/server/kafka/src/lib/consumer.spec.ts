import { KafkaJS } from '@confluentinc/kafka-javascript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventually, startRedpanda, type TestRedpanda } from '@wisetalk/server-testing';
import { createKafkaPublisher, KafkaConsumerHost, type IncomingMessage, type KafkaPublisher } from '..';

describe('KafkaConsumerHost', () => {
  let redpanda: TestRedpanda;
  let publisher: KafkaPublisher;

  beforeAll(async () => {
    redpanda = await startRedpanda();
    publisher = await createKafkaPublisher({ brokers: redpanda.brokers, clientId: 'consumer-spec' });
  });

  afterAll(async () => {
    await publisher?.disconnect();
    await redpanda?.stop();
  });

  it('hands each message to the handler with its key, body and message id, including ones sent before it started', async () => {
    await publisher.publish({ topic: 'cs.events', key: 'k1', value: '{"a":1}', messageId: '11111111-1111-4111-8111-111111111111' });
    const got: IncomingMessage[] = [];
    const host = new KafkaConsumerHost({
      brokers: redpanda.brokers,
      groupId: 'consumer-spec',
      topic: 'cs.events',
      handler: async (m) => {
        got.push(m);
      },
    });
    await host.start();

    await publisher.publish({ topic: 'cs.events', key: 'k2', value: '{"a":2}', messageId: '22222222-2222-4222-8222-222222222222' });

    await eventually(() => expect(got).toHaveLength(2));
    expect(got).toEqual([
      { topic: 'cs.events', key: 'k1', value: '{"a":1}', messageId: '11111111-1111-4111-8111-111111111111' },
      { topic: 'cs.events', key: 'k2', value: '{"a":2}', messageId: '22222222-2222-4222-8222-222222222222' },
    ]);
    expect(host.delivered).toBe(2);
    await host.stop();
  });

  it('skips and logs messages with a missing or non-UUID message-id and still applies the valid one behind them', async () => {
    const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: redpanda.brokers, clientId: 'poison-producer', logLevel: KafkaJS.logLevel.NOTHING } });
    const producer = kafka.producer({ kafkaJS: { acks: -1 } });
    await producer.connect();
    await producer.send({
      topic: 'cs.poison',
      messages: [
        { key: 'secret-key-1', value: 'secret-payload-1' },
        { key: 'secret-key-2', value: 'secret-payload-2', headers: { 'message-id': 'not-a-uuid' } },
      ],
    });
    await producer.disconnect();
    await publisher.publish({ topic: 'cs.poison', key: 'k3', value: '{"ok":true}', messageId: '33333333-3333-4333-8333-333333333333' });

    const got: IncomingMessage[] = [];
    const logged: string[] = [];
    const host = new KafkaConsumerHost({
      brokers: redpanda.brokers,
      groupId: 'consumer-spec-poison',
      topic: 'cs.poison',
      handler: async (m) => {
        got.push(m);
      },
      logger: { warn: (m) => logged.push(m), error: (m) => logged.push(m) },
    });
    await host.start();

    await eventually(() => expect(got.map((m) => m.messageId)).toEqual(['33333333-3333-4333-8333-333333333333']), 15_000);
    await eventually(() => expect(logged.length).toBeGreaterThanOrEqual(2));
    expect(logged.some((l) => l.includes('message-id') && l.includes('missing'))).toBe(true);
    expect(logged.some((l) => l.includes('message-id') && l.includes('not a UUID'))).toBe(true);
    expect(logged.join('\n')).not.toMatch(/secret-/);
    expect(logged.join('\n')).not.toContain('not-a-uuid');
    await host.stop();
  });

  it('retries a failing handler with a growing pause instead of a hot loop, then applies the message', async () => {
    await publisher.publish({ topic: 'cs.retry', key: 'k', value: '{"r":1}', messageId: '44444444-4444-4444-8444-444444444444' });
    const attempts: number[] = [];
    let applied = 0;
    const host = new KafkaConsumerHost({
      brokers: redpanda.brokers,
      groupId: 'consumer-spec-retry',
      topic: 'cs.retry',
      retryBackoffMs: 300,
      handler: async () => {
        attempts.push(Date.now());
        if (attempts.length <= 3) throw new Error('db down');
        applied++;
      },
      logger: { warn: () => undefined, error: () => undefined },
    });
    await host.start();

    await eventually(() => expect(applied).toBe(1), 20_000);
    expect(attempts).toHaveLength(4);
    const gaps = attempts.slice(1).map((t, n) => t - attempts[n]);
    // 300, 600, 1200 ms nominal; allow scheduler slack below.
    expect(gaps[0]).toBeGreaterThanOrEqual(250);
    expect(gaps[1]).toBeGreaterThanOrEqual(500);
    expect(gaps[2]).toBeGreaterThanOrEqual(1000);
    await host.stop();
  });
});
