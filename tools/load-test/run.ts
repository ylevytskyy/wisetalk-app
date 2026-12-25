import { spawn, type ChildProcess } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { ValkeyContainer } from '@testcontainers/valkey';
import pg from 'pg';
import { WebSocket } from 'ws';
import { computePercentiles, evaluateGate, parseArgs, planWaves, type LoadTestCliOptions } from './metrics.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ACCESS_TOKEN_TTL_SECONDS = 900;

interface SyntheticDevice {
  accountId: string;
  deviceId: string;
  token: string;
}

interface TargetEndpoints {
  edgeUrl: string;
  realtimeWsUrl: string;
  seedPgUrl?: string;
  sessionPrivateKeyPem: string;
  sessionKid: string;
  cleanup: () => Promise<void>;
}

function b64(o: object): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}

function signAccessToken(privateKeyPem: string, kid: string, accountId: string, deviceId: string): string {
  const key = createPrivateKey(privateKeyPem);
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
  const data = `${b64({ alg: 'EdDSA', typ: 'at+jwt', kid })}.${b64({ iss: 'svc-identity', sub: accountId, did: deviceId, iat, exp })}`;
  return `${data}.${sign(null, Buffer.from(data), key).toString('base64url')}`;
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runOneShot(scriptPath: string, env: NodeJS.ProcessEnv): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (c) => (stderr += String(c)));
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${scriptPath} exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

function spawnService(name: string, scriptPath: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, [scriptPath], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr?.on('data', (chunk) => {
    if (process.env['LOAD_DEBUG'] === '1') process.stderr.write(`[${name}] ${String(chunk)}`);
  });
  return child;
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function startLocalStack(opts: LoadTestCliOptions): Promise<TargetEndpoints> {
  const [pgContainer, valkeyContainer] = await Promise.all([
    new PostgreSqlContainer('postgres:18.6').withDatabase('wisetalk').withUsername('wisetalk').withPassword('wisetalk').start(),
    new ValkeyContainer('valkey/valkey:9.0.6').start(),
  ]);

  const adminUrl = pgContainer.getConnectionUri();
  const valkeyUrl = valkeyContainer.getConnectionUrl();
  const msgPass = 'load-msg-pass';
  const msgDbUrl = `postgresql://svc_messaging:${msgPass}@${pgContainer.getHost()}:${pgContainer.getMappedPort(5432)}/wisetalk`;

  await runOneShot(path.join(ROOT, 'dist/apps/svc-messaging/provision.mjs'), {
    ...process.env,
    ADMIN_DATABASE_URL: adminUrl,
    SVC_MESSAGING_DB_PASSWORD: msgPass,
  });

  const sessionPair = generateKeyPairSync('ed25519');
  const sessionPrivateKeyPem = sessionPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const sessionPublicKeyPem = sessionPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const internalPair = generateKeyPairSync('ed25519');
  const internalPrivatePem = internalPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const internalPublicPem = internalPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const internalPublicKeys = JSON.stringify({ 'load-int': internalPublicPem });
  const sessionPublicKeys = JSON.stringify({ 'load-sess': sessionPublicKeyPem });

  const [msgPort, rtPort, edgePort] = await Promise.all([freePort(), freePort(), freePort()]);

  const svcMessaging = spawnService('svc-messaging', path.join(ROOT, 'dist/apps/svc-messaging/main.mjs'), {
    ...process.env,
    NODE_ENV: 'test',
    SVC_MESSAGING_DATABASE_URL: msgDbUrl,
    VALKEY_URL: valkeyUrl,
    GRPC_ADDRESS: `127.0.0.1:${msgPort}`,
    KAFKA_BROKERS: 'none',
    DB_POOL_MAX: '30',
    INTERNAL_AUTH_PUBLIC_KEYS: internalPublicKeys,
    INTERNAL_AUTH_KID: 'load-int',
    MIGRATIONS_DIR: path.join(ROOT, 'dist/apps/svc-messaging/migrations'),
  });

  const realtime = spawnService('realtime', path.join(ROOT, 'dist/apps/realtime/main.mjs'), {
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(rtPort),
    VALKEY_URL: valkeyUrl,
    MESSAGING_GRPC_ADDRESS: `127.0.0.1:${msgPort}`,
    SESSION_PUBLIC_KEYS: sessionPublicKeys,
    INTERNAL_AUTH_PUBLIC_KEYS: internalPublicKeys,
    INTERNAL_AUTH_SIGNING_KEY: internalPrivatePem,
    INTERNAL_AUTH_KID: 'load-int',
    WS_MAX_CONNECTIONS: String(Math.max(2_000, opts.devices + 200)),
    WS_MAX_CONNECTIONS_PER_IP: String(Math.max(2_000, opts.devices + 200)),
    WS_HEARTBEAT_INTERVAL_MS: '0',
  });

  const edge = spawnService('edge', path.join(ROOT, 'dist/apps/edge/main.mjs'), {
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(edgePort),
    VALKEY_URL: valkeyUrl,
    MESSAGING_GRPC_ADDRESS: `127.0.0.1:${msgPort}`,
    REALTIME_URL: `http://127.0.0.1:${rtPort}`,
    SESSION_PUBLIC_KEYS: sessionPublicKeys,
    INTERNAL_AUTH_PUBLIC_KEYS: internalPublicKeys,
    INTERNAL_AUTH_SIGNING_KEY: internalPrivatePem,
    INTERNAL_AUTH_KID: 'load-int',
    TRUST_PROXY_HOPS: '0',
    EDGE_RATE_LIMIT_ENABLED: '0',
  });

  await Promise.all([
    waitForHttpReady(`http://127.0.0.1:${rtPort}/ready`),
    waitForHttpReady(`http://127.0.0.1:${edgePort}/ready`),
  ]);

  return {
    edgeUrl: `http://127.0.0.1:${edgePort}`,
    realtimeWsUrl: `ws://127.0.0.1:${rtPort}/v1/ws`,
    seedPgUrl: msgDbUrl,
    sessionPrivateKeyPem,
    sessionKid: 'load-sess',
    cleanup: async () => {
      await Promise.all([stopChild(edge), stopChild(realtime), stopChild(svcMessaging)]);
      await Promise.all([valkeyContainer.stop(), pgContainer.stop()]);
    },
  };
}

function remoteEndpoints(): TargetEndpoints {
  const edgeUrl = process.env['LOAD_EDGE_URL'];
  const realtimeWsUrl = process.env['LOAD_REALTIME_URL'];
  const sessionPrivateKeyPem = process.env['LOAD_SESSION_PRIVATE_KEY'];
  const sessionKid = process.env['LOAD_SESSION_KID'] ?? 'load-sess';
  if (!edgeUrl || !realtimeWsUrl || !sessionPrivateKeyPem) {
    throw new Error(
      'scale-10k profile requires LOAD_EDGE_URL, LOAD_REALTIME_URL, and LOAD_SESSION_PRIVATE_KEY env vars (see ADR 0016)',
    );
  }
  return {
    edgeUrl: edgeUrl.replace(/\/$/, ''),
    realtimeWsUrl,
    seedPgUrl: process.env['LOAD_SEED_PG_URL'],
    sessionPrivateKeyPem,
    sessionKid,
    cleanup: async () => undefined,
  };
}

async function seedConversations(
  devices: readonly SyntheticDevice[],
  pairCount: number,
  target: TargetEndpoints,
): Promise<Array<{ conversationId: string; sender: SyntheticDevice; recipient: SyntheticDevice }>> {
  const pairs: Array<{ conversationId: string; sender: SyntheticDevice; recipient: SyntheticDevice }> = [];
  for (let i = 0; i < pairCount; i += 1) {
    pairs.push({
      conversationId: `load-conv-${randomUUID()}`,
      sender: devices[i * 2]!,
      recipient: devices[i * 2 + 1]!,
    });
  }

  if (target.seedPgUrl) {
    const pool = new pg.Pool({ connectionString: target.seedPgUrl });
    try {
      const convIds = pairs.map((p) => p.conversationId);
      await pool.query(
        `INSERT INTO messaging.conversations (conversation_id, kind)
         SELECT unnest($1::text[]), 'dm'
         ON CONFLICT DO NOTHING`,
        [convIds],
      );
      const memberConvIds: string[] = [];
      const memberDeviceIds: string[] = [];
      const memberAccountIds: string[] = [];
      for (const p of pairs) {
        memberConvIds.push(p.conversationId, p.conversationId);
        memberDeviceIds.push(p.sender.deviceId, p.recipient.deviceId);
        memberAccountIds.push(p.sender.accountId, p.recipient.accountId);
      }
      await pool.query(
        `INSERT INTO messaging.conversation_members (conversation_id, device_id, account_id)
         SELECT unnest($1::text[]), unnest($2::text[]), unnest($3::text[])
         ON CONFLICT DO NOTHING`,
        [memberConvIds, memberDeviceIds, memberAccountIds],
      );
    } finally {
      await pool.end();
    }
    return pairs;
  }

  for (const p of pairs) {
    const res = await fetch(`${target.edgeUrl}/v1/conversations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${p.sender.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        conversationId: p.conversationId,
        members: [
          { deviceId: p.sender.deviceId, accountId: p.sender.accountId },
          { deviceId: p.recipient.deviceId, accountId: p.recipient.accountId },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Failed to seed conversation ${p.conversationId}: HTTP ${res.status}`);
  }
  return pairs;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const target = opts.profile === 'local' ? await startLocalStack(opts) : remoteEndpoints();
  const sockets: WebSocket[] = [];
  const pending = new Map<string, { sentAt: number; resolve: (latencyMs: number) => void }>();

  try {
    const devices: SyntheticDevice[] = Array.from({ length: opts.devices }, () => {
      const accountId = randomUUID();
      const deviceId = randomUUID();
      return {
        accountId,
        deviceId,
        token: signAccessToken(target.sessionPrivateKeyPem, target.sessionKid, accountId, deviceId),
      };
    });

    const connectStart = performance.now();
    let devicesConnected = 0;
    let errors = 0;

    for (const wave of planWaves(opts.devices, opts.waveSize)) {
      await Promise.all(
        devices.slice(wave.start, wave.end).map(
          (dev) =>
            new Promise<void>((resolve) => {
              const ws = new WebSocket(target.realtimeWsUrl, {
                headers: { Authorization: `Bearer ${dev.token}` },
              });
              sockets.push(ws);
              let authed = false;
              const timer = setTimeout(() => {
                if (!authed) {
                  errors += 1;
                  resolve();
                }
              }, 10_000);

              ws.on('message', (raw) => {
                const text = raw.toString();
                if (!authed && text.includes('"auth.ok"')) {
                  authed = true;
                  devicesConnected += 1;
                  clearTimeout(timer);
                  resolve();
                  return;
                }
                if (text.includes('"envelope.deliver"')) {
                  try {
                    const frame = JSON.parse(text) as { envelopeId?: string };
                    if (frame.envelopeId !== undefined) {
                      const entry = pending.get(frame.envelopeId);
                      if (entry !== undefined) {
                        pending.delete(frame.envelopeId);
                        entry.resolve(performance.now() - entry.sentAt);
                      }
                      ws.send(JSON.stringify({ type: 'envelope.ack', envelopeIds: [frame.envelopeId] }));
                    }
                  } catch {
                    errors += 1;
                  }
                }
              });
              ws.on('error', () => {
                if (!authed) {
                  errors += 1;
                  clearTimeout(timer);
                  resolve();
                }
              });
            }),
        ),
      );
    }
    const connectRampMs = Math.round(performance.now() - connectStart);

    const activePairs = Math.min(Math.floor(opts.devices / 2), opts.messages);
    const pairs = await seedConversations(devices, activePairs, target);
    const payloadB64 = Buffer.from('opaque-mls-load-test-ciphertext-payload-64-bytes-0123456789abcde').toString('base64');
    const latencies: number[] = [];

    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const idx = cursor;
        cursor += 1;
        if (idx >= opts.messages) return;
        const pair = pairs[idx % pairs.length]!;
        const envelopeId = randomUUID();
        const delivered = new Promise<number>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(envelopeId);
            reject(new Error(`delivery timeout for ${envelopeId}`));
          }, 5_000);
          pending.set(envelopeId, {
            sentAt: performance.now(),
            resolve: (ms) => {
              clearTimeout(timer);
              resolve(ms);
            },
          });
        });

        try {
          const res = await fetch(`${target.edgeUrl}/v1/conversations/${pair.conversationId}/messages`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${pair.sender.token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ envelopeId, kind: 'application', payload: payloadB64 }),
          });
          if (!res.ok) {
            pending.delete(envelopeId);
            errors += 1;
            continue;
          }
          const latencyMs = await delivered;
          latencies.push(latencyMs);
        } catch {
          errors += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(opts.concurrency, opts.messages) }, () => worker()));

    const stats = computePercentiles(latencies);
    const verdict = evaluateGate({
      devicesConnected,
      expectedDevices: opts.devices,
      messagesDelivered: latencies.length,
      expectedMessages: opts.messages,
      errors,
      stats,
      maxP95Ms: opts.maxP95Ms,
    });

    const summary = {
      profile: opts.profile,
      devicesConnected,
      expectedDevices: opts.devices,
      connectRampMs,
      messagesDelivered: latencies.length,
      expectedMessages: opts.messages,
      errors,
      ...stats,
      maxP95Ms: opts.maxP95Ms,
      gateOk: verdict.ok,
      reasons: verdict.reasons,
    };
    console.log(JSON.stringify(summary, null, 2));

    if (!verdict.ok) {
      process.exitCode = 1;
    }
  } finally {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    await target.cleanup();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
