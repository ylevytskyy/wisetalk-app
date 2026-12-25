import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { HealthImplementation } from 'grpc-health-check';
import * as grpc from '@grpc/grpc-js';
import { SpanKind } from '@opentelemetry/api';
import { internalAuthInterceptor } from './internal-auth';
import { inSpan, TRACEPARENT_HEADER } from '@wisetalk/server-observability';

export interface GrpcServerOptions {
  address: string;
  /** When set, every unary method added with `addService` requires an internal token whose `aud` is this value. The health service stays open. */
  internalAuthAudience?: string;
}

export const GRPC_SERVER_OPTIONS = Symbol('GRPC_SERVER_OPTIONS');

@Injectable()
export class GrpcServerHost implements OnApplicationBootstrap, OnApplicationShutdown {
  private port: number | undefined;
  private readonly server = new grpc.Server();
  private readonly health = new HealthImplementation({ '': 'NOT_SERVING' });

  constructor(@Inject(GRPC_SERVER_OPTIONS) private readonly options: GrpcServerOptions) {
    this.health.addToServer(this.server as never);
  }

  addService(def: grpc.ServiceDefinition, impl: grpc.UntypedServiceImplementation): void {
    const aud = this.options.internalAuthAudience;
    this.server.addService(def, aud === undefined ? impl : withInternalAuth(impl, internalAuthInterceptor(aud)));
  }

  /** Binds and starts serving; resolves to the bound port. */
  async start(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      this.server.bindAsync(this.options.address, grpc.ServerCredentials.createInsecure(), (err, port) => {
        if (err) reject(err);
        else {
          this.health.setStatus('', 'SERVING');
          this.port = port;
          resolve(port);
        }
      });
    });
  }

  /** Port actually bound (differs from the configured one when that is 0). */
  get boundPort(): number | undefined {
    return this.port;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.port === undefined) await this.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  async stop(): Promise<void> {
    this.health.setStatus('', 'NOT_SERVING');
    await new Promise<void>((resolve) => {
      this.server.tryShutdown(() => resolve());
    });
  }
}

/** Throw from a handler to return a specific gRPC status to the caller. */
export class GrpcError extends Error {
  constructor(
    readonly code: grpc.status,
    message: string,
  ) {
    super(message);
  }
}

const log = new Logger('grpc');

// Unexpected errors never reach the caller verbatim (messages can carry connection strings or PII).
// Only the error class is logged until the redactor lands (S4c).
function toStatus(err: unknown): { code: grpc.status; details: string } {
  if (err instanceof GrpcError) return { code: err.code, details: err.message };
  log.error(`unhandled handler error: ${err instanceof Error ? err.name : typeof err}`);
  return { code: grpc.status.INTERNAL, details: 'Internal error' };
}

/** Adapts an async handler to grpc-js's callback style. */
export function unary<Req, Res>(fn: (req: Req) => Promise<Res>): grpc.handleUnaryCall<Req, Res> {
  return (call, callback) => {
    // SERVER span, joined to the caller's trace through the `traceparent` metadata entry.
    const carried = call.metadata.get(TRACEPARENT_HEADER)[0];
    const method = call.getPath().replace(/^\//, '');
    inSpan(
      method,
      { kind: SpanKind.SERVER, parentTraceparent: typeof carried === 'string' ? carried : null, attributes: { 'rpc.system': 'grpc', 'rpc.method': method } },
      () => fn(call.request),
    ).then(
      (res) => callback(null, res),
      (err) => callback(toStatus(err)),
    );
  };
}

/** Runs `check` on the call metadata before each unary handler; a thrown GrpcError becomes the call's status. */
function withInternalAuth(impl: grpc.UntypedServiceImplementation, check: (metadata: grpc.Metadata) => void): grpc.UntypedServiceImplementation {
  const wrapped: grpc.UntypedServiceImplementation = {};
  for (const [name, handler] of Object.entries(impl)) {
    wrapped[name] = ((call: grpc.ServerUnaryCall<unknown, unknown>, callback: grpc.sendUnaryData<unknown>) => {
      try {
        check(call.metadata);
      } catch (err) {
        callback(toStatus(err));
        return;
      }
      (handler as grpc.handleUnaryCall<unknown, unknown>)(call, callback);
    }) as grpc.UntypedHandleCall;
  }
  return wrapped;
}
