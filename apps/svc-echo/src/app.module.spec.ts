import * as grpc from '@grpc/grpc-js';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EchoServiceClient } from '@wisetalk/contracts-proto';
import { callUnary, GrpcServerHost } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// AC-6 (service half): the real Nest app, real gRPC transport, real Postgres, no stubs.
describe('svc-echo over gRPC', () => {
  let pg: TestPostgres;
  let app: INestApplicationContext;
  let client: EchoServiceClient;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_echo', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
      }),
      { logger: false },
    );
    const port = app.get(GrpcServerHost).boundPort;
    client = new EchoServiceClient(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
  });

  afterAll(async () => {
    client?.close();
    await app?.close();
    await pg?.stop();
  });

  it('CreateEcho over the wire stores the text in schema echo and returns its id', async () => {
    const { id } = await callUnary((cb) => client.createEcho({ text: 'WT-M1-SENTINEL' }, cb));

    const rows = await pg.admin.query('select text from echo.echo where id = $1', [id]);
    expect(rows.rows).toEqual([{ text: 'WT-M1-SENTINEL' }]);
  });

  it('rejects an empty text with INVALID_ARGUMENT and writes no row', async () => {
    const before = await pg.admin.query('select count(*)::int as n from echo.echo');

    const err = await callUnary((cb) => client.createEcho({ text: '' }, cb)).catch((e: grpc.ServiceError) => e);

    expect(err).toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    const after = await pg.admin.query('select count(*)::int as n from echo.echo');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});
