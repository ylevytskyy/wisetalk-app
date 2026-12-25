import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClosingPool, logIdleClientError, provisionServiceSchema } from '@wisetalk/server-kernel';
import { SCHEMA } from './schema';

// AC-10: the real edge and svc-echo processes against the local stack (Postgres 4101, Redpanda 4103, otel-lgtm 4106/4107).
// Start the stack first: `pnpm stack:up`. The trace is read back from Tempo through Grafana.
const root = resolve(import.meta.dirname, '../../..');
process.loadEnvFile(resolve(root, 'infra/.env'));
const { POSTGRES_PASSWORD = '', GRAFANA_ADMIN_PASSWORD = '' } = process.env;
const SVC_PASSWORD = 'dev-only-svc-echo-trace-e2e';
const GRAFANA = 'http://127.0.0.1:4107';
const grafanaAuth = `Basic ${Buffer.from(`admin:${GRAFANA_ADMIN_PASSWORD}`).toString('base64')}`;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

interface FlatSpan { service: string; name: string; kind: string; traceId: string }

/** Flattens Tempo's trace JSON (`batches` or `resourceSpans`) into service, name, kind rows. */
function flatten(body: unknown): FlatSpan[] {
  const out: FlatSpan[] = [];
  const doc = body as { batches?: unknown[]; resourceSpans?: unknown[]; trace?: { resourceSpans?: unknown[] } };
  const resources = (doc.batches ?? doc.resourceSpans ?? doc.trace?.resourceSpans ?? []) as {
    resource?: { attributes?: { key: string; value?: { stringValue?: string } }[] };
    scopeSpans?: { spans?: { name: string; kind: string | number; traceId: string }[] }[];
    instrumentationLibrarySpans?: { spans?: { name: string; kind: string | number; traceId: string }[] }[];
  }[];
  for (const r of resources) {
    const service = r.resource?.attributes?.find((a) => a.key === 'service.name')?.value?.stringValue ?? '';
    for (const scope of r.scopeSpans ?? r.instrumentationLibrarySpans ?? []) {
      for (const s of scope.spans ?? []) out.push({ service, name: s.name, kind: String(s.kind), traceId: s.traceId });
    }
  }
  return out;
}

describe('one POST /v1/echo on the local stack', () => {
  const children: ChildProcess[] = [];
  let admin: pg.Pool;

  const start = (script: string, env: Record<string, string>): void => {
    const child = spawn('node', [resolve(root, script)], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout?.on('data', (d) => console.log(String(d).trimEnd()));
    child.stderr?.on('data', (d) => console.error(String(d).trimEnd()));
    children.push(child);
  };

  let edgeUrl: string;

  beforeAll(async () => {
    admin = new ClosingPool({ connectionString: `postgres://wisetalk:${POSTGRES_PASSWORD}@127.0.0.1:4101/wisetalk` });
    admin.on('error', logIdleClientError);
    await provisionServiceSchema(admin, { schema: SCHEMA, role: 'svc_echo', password: SVC_PASSWORD });
    const grpcPort = await freePort();
    const edgePort = await freePort();
    start('dist/apps/svc-echo/main.mjs', {
      SVC_ECHO_DATABASE_URL: `postgres://svc_echo:${SVC_PASSWORD}@127.0.0.1:4101/wisetalk`,
      GRPC_ADDRESS: `127.0.0.1:${grpcPort}`,
      KAFKA_BROKERS: '127.0.0.1:4103',
      KAFKA_GROUP_ID: `svc-echo-trace-e2e-${Date.now()}`,
      RELAY_INTERVAL_MS: '200',
    });
    start('dist/apps/edge/main.mjs', { PORT: String(edgePort), HOST: '127.0.0.1', ECHO_GRPC_ADDRESS: `127.0.0.1:${grpcPort}` });
    edgeUrl = `http://127.0.0.1:${edgePort}`;
    await vi.waitFor(async () => {
      const res = await fetch(`${edgeUrl}/v1/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"warmup"}' });
      expect(res.status).toBe(201);
    }, { timeout: 60_000, interval: 500 });
  });

  afterAll(async () => {
    for (const c of children) c.kill('SIGTERM');
    await admin?.end();
  });

  it('answers with a traceparent, and Tempo holds one trace with the edge, gRPC, DB, relay and consumer spans', async () => {
    const res = await fetch(`${edgeUrl}/v1/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Sensitive-style fields the edge must ignore and never log (AC-11 sentinel).
      body: JSON.stringify({ text: 'trace-e2e', phone: 'WT-M1-SENTINEL', otp: 'WT-M1-SENTINEL', ciphertext: 'WT-M1-SENTINEL', keyId: 'WT-M1-SENTINEL' }),
    });
    expect(res.status).toBe(201);
    const traceparent = res.headers.get('traceparent') ?? '';
    const match = /^00-([0-9a-f]{32})-[0-9a-f]{16}-01$/.exec(traceparent);
    expect(match, `traceparent header: ${traceparent}`).not.toBeNull();
    const traceId = (match as RegExpExecArray)[1];

    let spans: FlatSpan[] = [];
    await vi.waitFor(async () => {
      const r = await fetch(`${GRAFANA}/api/datasources/proxy/uid/tempo/api/traces/${traceId}`, { headers: { authorization: grafanaAuth } });
      expect(r.status, 'Tempo answer for the trace id').toBe(200);
      spans = flatten(await r.json());
      const has = (service: string, name: RegExp, kind: RegExp) => spans.some((s) => s.service === service && name.test(s.name) && kind.test(s.kind));
      expect(has('edge', /^POST \/v1\/echo$/, /SERVER|2/), 'edge HTTP span').toBe(true);
      expect(has('edge', /EchoService\/CreateEcho$/, /CLIENT|3/), 'gRPC client span').toBe(true);
      expect(has('svc-echo', /EchoService\/CreateEcho$/, /SERVER|2/), 'gRPC server span').toBe(true);
      expect(has('svc-echo', /^echo\.insert$/, /CLIENT|3/), 'DB insert span').toBe(true);
      expect(has('svc-echo', /^echo\.created\.v1 publish$/, /PRODUCER|4/), 'relay publish span').toBe(true);
      expect(has('svc-echo', /^echo\.created\.v1 process$/, /CONSUMER|5/), 'Kafka consume span').toBe(true);
    }, { timeout: 60_000, interval: 1000 });
    expect(new Set(spans.map((s) => s.traceId.replace(/^0+/, ''))).size).toBe(1);
  });
});
