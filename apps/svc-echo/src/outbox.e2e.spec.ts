import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GrpcServerHost } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { RedactingLogger } from '@wisetalk/server-observability';
import { eventually, startPostgres, startRedpanda, type TestPostgres, type TestRedpanda } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const edgeMain = new URL('../../../dist/apps/edge/main.mjs', import.meta.url).pathname;
const logsDir = new URL('../../../.logs', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const JSON_HEADERS = { 'content-type': 'application/json' };

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// AC-8 (d) and AC-9: the real edge process, real gRPC, real Postgres, real Redpanda.
describe('POST /v1/echo through edge, outbox and Kafka', () => {
  let pg: TestPostgres;
  let redpanda: TestRedpanda;
  let app: INestApplicationContext;
  let edge: ChildProcess;
  let edgeUrl: string;

  beforeAll(async () => {
    if (!existsSync(edgeMain)) throw new Error(`${edgeMain} is missing: run \`pnpm nx build edge\` first (the nx test target does)`);
    [pg, redpanda] = await Promise.all([startPostgres(), startRedpanda()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_echo', password: ROLE_PASSWORD });
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_echo', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        kafka: { brokers: redpanda.brokers, groupId: 'svc-echo-e2e', relayIntervalMs: 200 },
      }),
      // Logged through the redactor and echoed with edge's output: the AC-11 check greps this run's log.
      { logger: new RedactingLogger('svc-echo') },
    );
    const port = await freePort();
    mkdirSync(logsDir, { recursive: true });
    const edgeStderr = join(logsDir, 'svc-echo-e2e-edge.stderr.log');
    writeFileSync(edgeStderr, '');
    edge = spawn('node', [edgeMain], {
      env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', ECHO_GRPC_ADDRESS: `127.0.0.1:${app.get(GrpcServerHost).boundPort}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Edge's own output goes to the test run's output (what AC-11 greps) and its stderr also to a file.
    edge.stdout?.on('data', (d) => process.stdout.write(d));
    edge.stderr?.on('data', (d) => {
      process.stderr.write(d);
      appendFileSync(edgeStderr, d);
    });
    edgeUrl = `http://127.0.0.1:${port}`;
    await eventually(async () => {
      await fetch(`${edgeUrl}/`); // any HTTP answer means edge is listening
    }, 30_000, 200);
  });

  afterAll(async () => {
    edge?.kill('SIGTERM');
    await app?.close();
    await redpanda?.stop();
    await pg?.stop();
  });

  const createdCount = async () => (await pg.admin.query('select created_count::int as n from echo.echo_stats')).rows[0]?.n ?? 0;
  const post = (text: string) => fetch(`${edgeUrl}/v1/echo`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ text }) });

  it('counts one POST once within 10 s', async () => {
    const before = await createdCount();

    const res = await post('WT-M1-SENTINEL');

    expect(res.status).toBe(201);
    await eventually(async () => expect(await createdCount()).toBe(before + 1), 10_000);
    await new Promise((r) => setTimeout(r, 1500)); // settle: a duplicate delivery would land here
    expect(await createdCount()).toBe(before + 1);
  });

  it('commits while the broker is down, keeps the event pending, and applies it within 30 s of the broker returning', async () => {
    await eventually(async () => expect((await pg.admin.query('select count(*)::int as n from echo.outbox where published_at is null')).rows[0].n).toBe(0));
    const before = await createdCount();

    await redpanda.pause();
    let res: Response;
    let pendingDuringOutage: number;
    let countDuringOutage: number;
    try {
      res = await post('WT-M1-OUTAGE');
      // Longer than the publisher's 5 s send timeout, so at least one relay attempt has failed for real.
      await new Promise((r) => setTimeout(r, 7000));
      pendingDuringOutage = (await pg.admin.query('select count(*)::int as n from echo.outbox where published_at is null')).rows[0].n;
      countDuringOutage = await createdCount();
    } finally {
      await redpanda.unpause();
    }

    expect(res.status).toBe(201);
    expect(pendingDuringOutage).toBe(1);
    expect(countDuringOutage).toBe(before);
    await eventually(async () => expect(await createdCount()).toBe(before + 1), 30_000, 250);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await createdCount()).toBe(before + 1);
    const pendingAfter = await pg.admin.query('select count(*)::int as n from echo.outbox where published_at is null');
    expect(pendingAfter.rows[0].n).toBe(0);
  });

  it('accepts sensitive-looking fields in the body without logging them (AC-11 sentinel)', async () => {
    const res = await fetch(`${edgeUrl}/v1/echo`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ text: 'ac11', phone: 'WT-M1-SENTINEL', otp: 'WT-M1-SENTINEL', ciphertext: 'WT-M1-SENTINEL', keyId: 'WT-M1-SENTINEL' }),
    });

    // The fields are ignored by the contract; the point is that no log line of this run may carry them.
    expect(res.status).toBe(201);
  });
});
