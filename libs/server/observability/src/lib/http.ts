import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REDACTED } from './redact';
import { TRACEPARENT_HEADER, traceparentOf } from './tracing';

const INVITE_TOKEN_PATH = /^(\/v1\/groups\/invites\/)[^/]+(\/.*)?$/;

/** Strips opaque invite tokens from trace span names and `url.path` attributes to avoid leaking secrets into telemetry. */
export function sanitizeTracePath(rawUrl: string | undefined): string {
  const path = (rawUrl ?? '/').split('?')[0] ?? '/';
  return path.replace(INVITE_TOKEN_PATH, `$1${REDACTED}$2`);
}

/**
 * Express/Connect middleware: opens a SERVER span per request, answers with its `traceparent` header and runs the
 * rest of the chain inside it (also across body-parser callbacks, which would otherwise lose the async context).
 * A trace id sent by the caller is not trusted: every request starts its own trace.
 */
export function httpTraceMiddleware(): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const tracer = trace.getTracer('wisetalk');
  return (req, res, next) => {
    const method = req.method ?? 'GET';
    const path = sanitizeTracePath(req.url);
    const span = tracer.startSpan(`${method} ${path}`, {
      kind: SpanKind.SERVER,
      attributes: { 'http.request.method': method, 'url.path': path },
    });
    const ctx = trace.setSpan(context.active(), span);
    const traceparent = traceparentOf(ctx);
    if (traceparent !== undefined) res.setHeader(TRACEPARENT_HEADER, traceparent);
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      span.setAttribute('http.response.status_code', res.statusCode);
      if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    };
    res.on('finish', end);
    res.on('close', end);
    context.bind(ctx, req);
    context.with(ctx, next);
  };
}
