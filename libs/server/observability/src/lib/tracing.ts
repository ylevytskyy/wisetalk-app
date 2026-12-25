import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type Context, type Span } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor, type SpanProcessor } from '@opentelemetry/sdk-trace-base';

export const TRACEPARENT_HEADER = 'traceparent';

export interface TelemetryOptions {
  serviceName: string;
  /** OTLP/HTTP base URL, e.g. http://127.0.0.1:4106 (the otel-lgtm port). Ignored when `spanProcessors` is given. */
  otlpEndpoint?: string;
  /** Replaces the OTLP exporter (tests pass an in-memory exporter here). */
  spanProcessors?: SpanProcessor[];
}

export interface Telemetry {
  /** Flushes pending spans and stops the SDK. */
  shutdown(): Promise<void>;
}

/** Starts the OTel SDK once per process: registers the global tracer provider, context manager and W3C propagator. */
export function initTelemetry(options: TelemetryOptions): Telemetry {
  const spanProcessors =
    options.spanProcessors ??
    (options.otlpEndpoint === undefined
      ? []
      : [new BatchSpanProcessor(new OTLPTraceExporter({ url: `${options.otlpEndpoint.replace(/\/$/, '')}/v1/traces` }), { scheduledDelayMillis: 1000 })]);
  const sdk = new NodeSDK({ serviceName: options.serviceName, spanProcessors, instrumentations: [] });
  sdk.start();
  return { shutdown: () => sdk.shutdown() };
}

/** W3C `traceparent` of the active span, or undefined outside any span. */
export function currentTraceparent(): string | undefined {
  return traceparentOf(context.active());
}

/** W3C `traceparent` of the span held by `ctx`, or undefined when it holds none. */
export function traceparentOf(ctx: Context): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(ctx, carrier);
  return carrier[TRACEPARENT_HEADER];
}

/** Context whose active span is the remote span named by `traceparent`; the root context when absent or malformed. */
export function contextFromTraceparent(traceparent: string | undefined | null): Context {
  if (traceparent === undefined || traceparent === null || traceparent === '') return ROOT_CONTEXT;
  return propagation.extract(ROOT_CONTEXT, { [TRACEPARENT_HEADER]: traceparent });
}

export interface SpanOptions {
  kind?: SpanKind;
  attributes?: Attributes;
  /** Parent from a carried `traceparent` (outbox row, Kafka header); default: the active context. */
  parentTraceparent?: string | null;
}

/** Runs `fn` inside a new span; records an exception and ERROR status when it rejects, always ends the span. */
export async function inSpan<T>(name: string, options: SpanOptions, fn: (span: Span) => Promise<T>): Promise<T> {
  const parent = options.parentTraceparent === undefined ? context.active() : contextFromTraceparent(options.parentTraceparent);
  const tracer = trace.getTracer('wisetalk');
  const span = tracer.startSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, attributes: options.attributes }, parent);
  try {
    return await context.with(trace.setSpan(parent, span), () => fn(span));
  } catch (err) {
    span.recordException(err instanceof Error ? { name: err.name, message: err.name } : { name: 'Error' });
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw err;
  } finally {
    span.end();
  }
}
