import { SpanKind } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { currentTraceparent, initTelemetry, inSpan, type Telemetry } from '@wisetalk/server-observability';
import { eventually, startPostgres, startRedpanda, type TestPostgres, type TestRedpanda } from '@wisetalk/server-testing';
import { createKafkaPublisher, KafkaConsumerHost, OutboxRelay, type KafkaPublisher } from '..';
import { createFixtureTables } from '../test-support';

// AC-10 seam: the trace must survive the outbox hop (request -> outbox row -> relay -> Kafka -> consumer).
describe('trace across the outbox hop', () => {
  const exporter = new InMemorySpanExporter();
  let telemetry: Telemetry;
  let pg: TestPostgres;
  let redpanda: TestRedpanda;
  let publisher: KafkaPublisher;

  beforeAll(async () => {
    telemetry = initTelemetry({ serviceName: 'trace-hop-spec', spanProcessors: [new SimpleSpanProcessor(exporter)] });
    [pg, redpanda] = await Promise.all([startPostgres(), startRedpanda()]);
    await createFixtureTables(pg.admin, 'fx');
    publisher = await createKafkaPublisher({ brokers: redpanda.brokers, clientId: 'trace-hop-spec' });
  });

  afterAll(async () => {
    await publisher?.disconnect();
    await redpanda?.stop();
    await pg?.stop();
    await telemetry?.shutdown();
  });

  const spansOf = async (kind: SpanKind): Promise<ReadableSpan[]> => {
    await vi.waitFor(() => expect(exporter.getFinishedSpans().some((s) => s.kind === kind)).toBe(true), { timeout: 10_000 });
    return exporter.getFinishedSpans().filter((s) => s.kind === kind);
  };

  it('gives the consumer span the trace id of the request that wrote the outbox row, as a child of the relay publish span', async () => {
    // The request: writes the row while its span is active, as the gRPC handler does.
    const requestTraceId = await inSpan('POST /v1/echo', { kind: SpanKind.SERVER }, async (span) => {
      await pg.admin.query(`insert into fx.outbox (topic, key, payload, traceparent) values ('fx.trace', 'k', '{"n":1}', $1)`, [currentTraceparent()]);
      return span.spanContext().traceId;
    });
    // Later and elsewhere: the relay sweeps with no active span, the consumer runs in its own loop.
    await new OutboxRelay({ pool: pg.admin, schema: 'fx', publisher }).sweepOnce();
    let handled = 0;
    const host = new KafkaConsumerHost({
      brokers: redpanda.brokers,
      groupId: 'trace-hop-spec',
      topic: 'fx.trace',
      handler: async () => {
        handled++;
      },
    });
    await host.start();
    await eventually(() => expect(handled).toBe(1), 20_000);
    await host.stop();

    const [produce] = await spansOf(SpanKind.PRODUCER);
    const [consume] = await spansOf(SpanKind.CONSUMER);
    expect(consume.spanContext().traceId).toBe(requestTraceId);
    expect(produce.spanContext().traceId).toBe(requestTraceId);
    expect(consume.parentSpanContext?.spanId).toBe(produce.spanContext().spanId);
  });
});
