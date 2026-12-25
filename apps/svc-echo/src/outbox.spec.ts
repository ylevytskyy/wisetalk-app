import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutboxRelay } from '@wisetalk/server-kafka';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { eventually, startPostgres, startRedpanda, type TestPostgres, type TestRedpanda } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { EchoHandler } from './echo.handler';
import { EchoProjector } from './echo.projector';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

// AC-8 (b): the relay may re-send; the consumer applies each message_id once.
describe('echo.created.v1 through the outbox', () => {
  let pg: TestPostgres;
  let redpanda: TestRedpanda;
  let app: INestApplicationContext;

  beforeAll(async () => {
    [pg, redpanda] = await Promise.all([startPostgres(), startRedpanda()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_echo', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        // relayIntervalMs 0: the test drives the relay by hand through sweepOnce().
        kafka: { brokers: redpanda.brokers, groupId: 'svc-echo-outbox-spec', relayIntervalMs: 0 },
      }),
      { logger: false },
    );
  });

  afterAll(async () => {
    await app?.close();
    await redpanda?.stop();
    await pg?.stop();
  });

  async function createdCount(): Promise<number> {
    const r = await pg.admin.query('select created_count::int as n from echo.echo_stats');
    return r.rows[0]?.n ?? 0;
  }

  it('publishing the same outbox row twice leaves one inbox row and created_count up by one', async () => {
    const before = await createdCount();
    await app.get(EchoHandler).createEcho({ text: 'WT-M1-SENTINEL' });
    const relay = app.get(OutboxRelay);

    await relay.sweepOnce();
    await eventually(async () => expect(await createdCount()).toBe(before + 1));

    // Simulate a crash between publish and the "published" mark: the same row goes out again.
    await pg.admin.query('update echo.outbox set published_at = null');
    await relay.sweepOnce();
    await eventually(() => expect(app.get(EchoProjector).delivered).toBe(2));

    const inbox = await pg.admin.query('select count(*)::int as n from echo.inbox');
    expect(inbox.rows[0].n).toBe(1);
    expect(await createdCount()).toBe(before + 1);
  });
});
