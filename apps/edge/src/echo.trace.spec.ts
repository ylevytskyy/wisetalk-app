import { SpanKind } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EchoServiceService } from '@wisetalk/contracts-proto';
import { GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { initTelemetry, type Telemetry } from '@wisetalk/server-observability';
import { createEdge } from './edge.app';

// AC-10 (edge half): real HTTP in, real gRPC transport out, one trace id on all three spans.
describe('POST /v1/echo trace', () => {
  const exporter = new InMemorySpanExporter();
  let telemetry: Telemetry;
  let app: INestApplication | undefined;
  let upstream: GrpcServerHost | undefined;

  beforeAll(() => {
    telemetry = initTelemetry({ serviceName: 'edge-trace-spec', spanProcessors: [new SimpleSpanProcessor(exporter)] });
  });
  afterEach(async () => {
    await app?.close();
    await upstream?.stop();
    app = upstream = undefined;
    exporter.reset();
  });
  afterAll(async () => telemetry.shutdown());

  it('answers with a traceparent whose trace holds the edge HTTP span, the gRPC client span and the gRPC server span, each the parent of the next', async () => {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0' });
    upstream.addService(EchoServiceService, { createEcho: unary(async () => ({ id: '7d1c4f54-0000-4000-8000-000000000001' })) });
    const address = `127.0.0.1:${await upstream.start()}`;
    app = await createEdge({ echoGrpcAddress: address }, { logger: false });
    await app.listen(0, '127.0.0.1');

    const res = await fetch(`${await app.getUrl()}/v1/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"text":"WT-M1-SENTINEL"}',
    });

    expect(res.status).toBe(201);
    const header = res.headers.get('traceparent') ?? '';
    const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/.exec(header);
    expect(match, `traceparent header: ${header}`).not.toBeNull();
    const [, traceId, httpSpanId] = match as RegExpExecArray;
    await vi.waitFor(() => expect(exporter.getFinishedSpans().filter((s) => s.spanContext().traceId === traceId)).toHaveLength(3));
    const spans = exporter.getFinishedSpans().filter((s) => s.spanContext().traceId === traceId);
    const http = spans.find((s) => s.kind === SpanKind.SERVER && s.attributes['http.request.method'] === 'POST');
    const client = spans.find((s) => s.kind === SpanKind.CLIENT && s.attributes['rpc.system'] === 'grpc');
    const server = spans.find((s) => s.kind === SpanKind.SERVER && s.attributes['rpc.system'] === 'grpc');
    expect(http?.spanContext().spanId).toBe(httpSpanId);
    expect(client?.parentSpanContext?.spanId).toBe(http?.spanContext().spanId);
    expect(server?.parentSpanContext?.spanId).toBe(client?.spanContext().spanId);
  });
});
