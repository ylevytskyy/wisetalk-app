import { SpanKind } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OutboxRelay } from '@wisetalk/server-kafka';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { initTelemetry, inSpan, type Telemetry } from '@wisetalk/server-observability';
import { startPostgres, startRedpanda, type TestPostgres, type TestRedpanda } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { EchoHandler } from './echo.handler';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// AC-10: one request, one trace through the DB row, the outbox, the relay and the Kafka consumer.
describe('trace of one CreateEcho request through the outbox', () => {
  const exporter = new InMemorySpanExporter();
  let telemetry: Telemetry;
  let pg: TestPostgres;
  let redpanda: TestRedpanda;
  let app: INestApplicationContext;
  let requestTraceId: string;

  beforeAll(async () => {
    telemetry = initTelemetry({ serviceName: 'svc-echo-trace-spec', spanProcessors: [new SimpleSpanProcessor(exporter)] });
    [pg, redpanda] = await Promise.all([startPostgres(), startRedpanda()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_echo', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        kafka: { brokers: redpanda.brokers, groupId: 'svc-echo-trace-spec', relayIntervalMs: 0 },
      }),
      { logger: false },
    );
    // The request span stands in for the gRPC server span that wraps the handler in production.
    requestTraceId = await inSpan('CreateEcho', { kind: SpanKind.SERVER }, async (span) => {
      await app.get(EchoHandler).createEcho({ text: 'WT-M1-SENTINEL' });
      return span.spanContext().traceId;
    });
    // The relay and the projector run outside the request, with no active span.
    await vi.waitFor(async () => {
      await app.get(OutboxRelay).sweepOnce();
      expect(exporter.getFinishedSpans().some((s) => s.kind === SpanKind.CONSUMER)).toBe(true);
    }, { timeout: 30_000, interval: 500 });
  });

  afterAll(async () => {
    await app?.close();
    await redpanda?.stop();
    await pg?.stop();
    await telemetry?.shutdown();
  });

  it('stores the request trace in the outbox row, so the consumer span has the request trace id', () => {
    const consume = exporter.getFinishedSpans().find((s) => s.kind === SpanKind.CONSUMER);
    expect(consume?.spanContext().traceId).toBe(requestTraceId);
  });

  it('records the DB insert as a client span of the request trace, below the request span', () => {
    const request = exporter.getFinishedSpans().find((s) => s.name === 'CreateEcho');
    const insert = exporter.getFinishedSpans().find((s) => s.kind === SpanKind.CLIENT && s.attributes['db.system'] === 'postgresql');
    expect(insert?.spanContext().traceId).toBe(requestTraceId);
    expect(insert?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
    expect(insert?.attributes['db.operation.name']).toBe('INSERT');
  });
});
