import { optionalEnv, type Env } from '@wisetalk/server-kernel';
import { initTelemetry, type Telemetry } from '@wisetalk/server-observability';
import type { SpanProcessor } from '@opentelemetry/sdk-trace-base';

export const SERVICE_NAME = 'svc-notifications';

/** Starts the OTel SDK for this service: OTLP/HTTP to OTEL_EXPORTER_OTLP_ENDPOINT (default: otel-lgtm), or `spanProcessors` in tests. */
export function startTelemetry(options: { env?: Env; spanProcessors?: SpanProcessor[] } = {}): Telemetry {
  const env = options.env ?? process.env;
  return initTelemetry({
    serviceName: SERVICE_NAME,
    otlpEndpoint: optionalEnv(env, 'OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:4106'),
    spanProcessors: options.spanProcessors,
  });
}
