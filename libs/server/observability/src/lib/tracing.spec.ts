import { SpanKind, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { contextFromTraceparent, currentTraceparent, initTelemetry, inSpan, type Telemetry } from './tracing';

const exporter = new InMemorySpanExporter();
let telemetry: Telemetry;

beforeAll(() => {
  telemetry = initTelemetry({ serviceName: 'tracing-spec', spanProcessors: [new SimpleSpanProcessor(exporter)] });
});
afterEach(() => exporter.reset());

// The SDK resource detects async attributes first, so a finished span reaches the exporter a tick later.
const finished = async (name: string, count = 1) => {
  const named = () => exporter.getFinishedSpans().filter((s) => s.name === name);
  await vi.waitFor(() => expect(named()).toHaveLength(count));
  return named();
};
afterAll(async () => telemetry.shutdown());

// Independent literal: the W3C example from https://www.w3.org/TR/trace-context/
const W3C = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

describe('traceparent propagation', () => {
  it('has no traceparent outside a span', () => {
    expect(currentTraceparent()).toBeUndefined();
  });

  it('reports the active span as a W3C traceparent', async () => {
    await inSpan('request', {}, async (span) => {
      const { traceId, spanId } = span.spanContext();
      expect(currentTraceparent()).toBe(`00-${traceId}-${spanId}-01`);
    });
  });

  it('makes a span started from a carried traceparent a child in the same trace', async () => {
    await inSpan('consume-w3c', { kind: SpanKind.CONSUMER, parentTraceparent: W3C }, async (span) => {
      expect(span.spanContext().traceId).toBe('0af7651916cd43dd8448eb211c80319c');
    });
    const [span] = await finished('consume-w3c');
    expect(span.parentSpanContext?.spanId).toBe('b7ad6b7169203331');
    expect(span.kind).toBe(SpanKind.CONSUMER);
  });

  it('starts a new trace when the carried traceparent is absent or malformed', async () => {
    for (const bad of [undefined, null, '', 'garbage', '00-short-short-01']) {
      expect(trace.getSpanContext(contextFromTraceparent(bad))).toBeUndefined();
      await inSpan('consume-bad', { parentTraceparent: bad }, async (span) => {
        expect(span.spanContext().traceId).not.toBe('0af7651916cd43dd8448eb211c80319c');
      });
    }
    expect((await finished('consume-bad', 5)).every((s) => s.parentSpanContext === undefined)).toBe(true);
  });

  it('marks a span as errored and rethrows when the work fails', async () => {
    await expect(inSpan('boom', {}, async () => Promise.reject(new Error('secret +380501234567')))).rejects.toThrow();
    const [span] = await finished('boom');
    expect(span.status.code).toBe(2);
    expect(JSON.stringify(span.events)).not.toContain('380501234567');
  });
});
