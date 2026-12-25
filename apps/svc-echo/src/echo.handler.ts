import { status } from '@grpc/grpc-js';
import { Inject, Injectable } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { CreateEchoRequest, CreateEchoResponse } from '@wisetalk/contracts-proto';
import { GrpcError } from '@wisetalk/server-grpc';
import { currentTraceparent, inSpan } from '@wisetalk/server-observability';
import { SpanKind } from '@opentelemetry/api';
import { echo, outbox } from './schema';

export const ECHO_CREATED_TOPIC = 'echo.created.v1';

const MAX_TEXT = 1000;

export const ECHO_DB = Symbol('ECHO_DB');

@Injectable()
export class EchoHandler {
  constructor(@Inject(ECHO_DB) private readonly db: NodePgDatabase) {}

  async createEcho(req: CreateEchoRequest): Promise<CreateEchoResponse> {
    if (req.text.length === 0 || req.text.length > MAX_TEXT) {
      throw new GrpcError(status.INVALID_ARGUMENT, `text must be 1-${MAX_TEXT} characters`);
    }
    // Postgres text cannot hold NUL; reject it here rather than surface a driver error as INTERNAL.
    if (req.text.includes('\u0000')) {
      throw new GrpcError(status.INVALID_ARGUMENT, 'text must not contain NUL characters');
    }
    // Business row and its event commit together; the relay publishes the event afterwards.
    return await inSpan(
      'echo.insert',
      { kind: SpanKind.CLIENT, attributes: { 'db.system': 'postgresql', 'db.namespace': 'echo', 'db.operation.name': 'INSERT', 'db.collection.name': 'echo' } },
      () =>
        this.db.transaction(async (tx) => {
          const [row] = await tx.insert(echo).values({ text: req.text }).returning({ id: echo.id, createdAt: echo.createdAt });
          await tx.insert(outbox).values({
            topic: ECHO_CREATED_TOPIC,
            key: row.id,
            payload: { echoId: row.id, createdAt: row.createdAt.toISOString() },
            // The relay and the consumer continue this request's trace from here.
            traceparent: currentTraceparent(),
          });
          return { id: row.id };
        }),
    );
  }
}
