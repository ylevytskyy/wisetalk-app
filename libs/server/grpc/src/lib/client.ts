import { Metadata, type requestCallback } from '@grpc/grpc-js';
import { SpanKind } from '@opentelemetry/api';
import { signInternalToken } from './internal-auth';
import { currentTraceparent, inSpan, TRACEPARENT_HEADER } from '@wisetalk/server-observability';

/** Promisifies one grpc-js unary call: `callUnary((cb) => client.method(req, cb))`. */
export function callUnary<Res>(invoke: (cb: requestCallback<Res>) => void): Promise<Res> {
  return new Promise<Res>((resolve, reject) => {
    invoke((err, res) => {
      if (err) reject(err);
      else resolve(res as Res);
    });
  });
}

/**
 * Like `callUnary`, inside a CLIENT span named `method` (e.g. `wisetalk.echo.v1.EchoService/CreateEcho`). Pass the
 * given metadata to the call: it carries the `traceparent` that lets the server span join this trace.
 * With `audience`, the metadata also carries an internal service token for that service (ADR 0008).
 */
export function callTraced<Res>(
  method: string,
  invoke: (metadata: Metadata, cb: requestCallback<Res>) => void,
  options: { audience?: string } = {},
): Promise<Res> {
  return inSpan(method, { kind: SpanKind.CLIENT, attributes: { 'rpc.system': 'grpc', 'rpc.method': method } }, () => {
    const metadata = new Metadata();
    const traceparent = currentTraceparent();
    if (traceparent !== undefined) metadata.set(TRACEPARENT_HEADER, traceparent);
    if (options.audience !== undefined) metadata.set('authorization', `Bearer ${signInternalToken(options.audience)}`);
    return callUnary<Res>((cb) => invoke(metadata, cb));
  });
}
