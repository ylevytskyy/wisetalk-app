import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { inSpan } from '@wisetalk/server-observability';
import { startTelemetry } from './telemetry';

const exporter = new InMemorySpanExporter();
const telemetry = startTelemetry({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
afterAll(async () => telemetry.shutdown());

describe('svc-notifications telemetry', () => {
  it('initialises the tracer: a span started in the service is exported under the service name', async () => {
    await inSpan('telemetry-init-check', {}, async () => undefined);

    // The SDK resolves resource attributes asynchronously, so the span reaches the exporter a tick later.
    await vi.waitFor(() => expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['telemetry-init-check']));
    expect(exporter.getFinishedSpans()[0].resource.attributes['service.name']).toBe('svc-notifications');
  });
});
