import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, type WriteStream } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import type { Duplex } from 'node:stream';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedpandaContainer, type StartedRedpandaContainer } from '@testcontainers/redpanda';
import { ValkeyContainer, type StartedValkeyContainer } from '@testcontainers/valkey';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

// Full M6 calls stack: built web export + edge + realtime + svc-identity + svc-keys + svc-contacts
// + svc-messaging + svc-media + svc-calls + svc-notifications (PUSH_PROVIDER=capture)
// backed by 5 Testcontainers: Postgres, Valkey, Redpanda, SeaweedFS S3, and LiveKit.
const POSTGRES_IMAGE = 'postgres:18.6';
const REDPANDA_IMAGE = 'redpandadata/redpanda:v26.2.3';
const VALKEY_IMAGE = 'valkey/valkey:9.0.6';
const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.48';
const LIVEKIT_IMAGE = 'livekit/livekit-server:v1.13.7';

const ROOT = resolve(__dirname, '../../..');
const DIST_WEB = join(ROOT, 'dist/apps/mobile');
export const GROUP_CALLS_ARTIFACTS = join(ROOT, '.workspace/logs/group-calls-e2e');

const S3_ACCESS_KEY = 'e2e-s3-access';
const S3_SECRET_KEY = 'e2e-s3-secret';
const S3_BUCKET = 'wisetalk-media';

const LIVEKIT_API_KEY = 'devkey-e2e-calls';
const LIVEKIT_API_SECRET = 'secret-e2e-calls-0123456789abcdef0123456789abcdef';
const INTERNAL_KID = 'e2e-internal';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

export interface GroupCallsStack {
  /** Origin of the web app; `/v1/ws` upgrades proxy to realtime and other `/v1/*` proxy to edge. */
  baseUrl: string;
  /** Superuser connection string of the Postgres container, for DB assertions and leak checks. */
  postgresUrl: string;
  /** Valkey connection URL. */
  valkeyUrl: string;
  /** Public WebSocket URL of the LiveKit container (`ws://127.0.0.1:<port>`). */
  livekitUrl: string;
  /** HTTP API URL of the LiveKit container (`http://127.0.0.1:<port>`). */
  livekitApiUrl: string;
  /** LiveKit API key for direct RoomServiceClient / test token minting. */
  livekitApiKey: string;
  /** LiveKit API secret for direct RoomServiceClient / test token minting. */
  livekitApiSecret: string;
  /** gRPC address of `svc-notifications` (`127.0.0.1:<port>`) for `ListCapturedPushes`. */
  notificationsGrpcAddress: string;
  /** Internal auth Ed25519 PKCS8 PEM private key for signing test gRPC calls to `svc-notifications`. */
  internalSigningKeyPem: string;
  /** Internal auth key id. */
  internalKid: string;
  /** Directory containing service logs. */
  artifactsDir: string;
  /** Absolute paths to all 9 service logs. */
  serviceLogPaths: readonly string[];
  stop(): Promise<void>;
}

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function spawnNode(script: string, env: Record<string, string>, log: WriteStream): ChildProcess {
  const child = spawn(process.execPath, [script], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  return child;
}

async function waitFor(what: string, probe: () => Promise<boolean>, seconds = 60): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`calls stack: ${what} not ready after ${seconds}s (see ${CALLS_ARTIFACTS})`);
}

function provisionSchema(service: string, script: string, env: Record<string, string>): void {
  const result = spawnSync(process.execPath, [script], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`calls stack: provisioning ${service} failed: ${result.stderr || result.stdout}`);
  }
}

function waitForGrpcHealth(service: string, port: number): void {
  const health = spawnSync(process.execPath, [join(ROOT, 'tools/scripts/grpc-health.mjs'), `127.0.0.1:${port}`, '60'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (health.status !== 0) {
    throw new Error(`calls stack: ${service} is not SERVING: ${health.stderr || health.stdout}`);
  }
}

function proxyWsUpgrade(realtimePort: number, req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const upstream = netConnect(realtimePort, '127.0.0.1', () => {
    const rawHeaders: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      rawHeaders.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    const requestHead = `${req.method ?? 'GET'} ${req.url ?? '/v1/ws'} HTTP/${req.httpVersion}\r\n${rawHeaders.join('\r\n')}\r\n\r\n`;
    upstream.write(requestHead);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

function staticAndProxy(edgePort: number, realtimePort: number): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/v1/')) {
      const upstream = httpRequest(
        { host: '127.0.0.1', port: edgePort, method: req.method, path: url.pathname + url.search, headers: req.headers },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
      return;
    }
    const wanted = normalize(join(DIST_WEB, decodeURIComponent(url.pathname)));
    const file = wanted.startsWith(DIST_WEB) && existsSync(wanted) && extname(wanted) !== '' ? wanted : join(DIST_WEB, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/v1/ws') {
      proxyWsUpgrade(realtimePort, req, socket, head);
      return;
    }
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  });

  return server;
}

export async function startGroupCallsStack(): Promise<GroupCallsStack> {
  const requiredFiles = [
    join(DIST_WEB, 'index.html'),
    join(DIST_WEB, 'livekit-client.e2ee.worker.mjs'),
    join(ROOT, 'dist/apps/edge/main.mjs'),
    join(ROOT, 'dist/apps/realtime/main.mjs'),
    join(ROOT, 'dist/apps/svc-identity/main.mjs'),
    join(ROOT, 'dist/apps/svc-identity/provision.mjs'),
    join(ROOT, 'dist/apps/svc-keys/main.mjs'),
    join(ROOT, 'dist/apps/svc-keys/provision.mjs'),
    join(ROOT, 'dist/apps/svc-contacts/main.mjs'),
    join(ROOT, 'dist/apps/svc-contacts/provision.mjs'),
    join(ROOT, 'dist/apps/svc-messaging/main.mjs'),
    join(ROOT, 'dist/apps/svc-messaging/provision.mjs'),
    join(ROOT, 'dist/apps/svc-media/main.mjs'),
    join(ROOT, 'dist/apps/svc-media/provision.mjs'),
    join(ROOT, 'dist/apps/svc-calls/main.mjs'),
    join(ROOT, 'dist/apps/svc-calls/provision.mjs'),
    join(ROOT, 'dist/apps/svc-notifications/main.mjs'),
    join(ROOT, 'dist/apps/svc-notifications/provision.mjs'),
    join(ROOT, 'dist/apps/svc-groups/main.mjs'),
    join(ROOT, 'dist/apps/svc-groups/provision.mjs'),
  ];
  for (const file of requiredFiles) {
    if (!existsSync(file)) {
      throw new Error(
        `group-calls stack: ${file} is missing; run "pnpm nx run mobile:group-calls-e2e", which builds all services first`,
      );
    }
  }

  mkdirSync(GROUP_CALLS_ARTIFACTS, { recursive: true });
  const children: ChildProcess[] = [];
  const logs: WriteStream[] = [];
  const serviceLogPaths: string[] = [];
  let postgres: StartedPostgreSqlContainer | undefined;
  let valkey: StartedValkeyContainer | undefined;
  let redpanda: StartedRedpandaContainer | undefined;
  let seaweedfs: StartedTestContainer | undefined;
  let livekit: StartedTestContainer | undefined;
  let web: Server | undefined;

  const stop = async () => {
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((done) => {
            if (child.exitCode !== null || child.signalCode !== null) return done();
            const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
            child.once('exit', () => {
              clearTimeout(timer);
              done();
            });
            child.kill('SIGTERM');
          }),
      ),
    );
    await new Promise((done) => (web ? web.close(done) : done(undefined)));
    await Promise.all([postgres?.stop(), valkey?.stop(), redpanda?.stop(), seaweedfs?.stop(), livekit?.stop()]);
    logs.forEach((log) => log.end());
  };

  try {
    const livekitRtcTcpPort = await freePort();
    const livekitConfig = [
      'port: 7880',
      'bind_addresses:',
      '  - "0.0.0.0"',
      'rtc:',
      `  tcp_port: ${livekitRtcTcpPort}`,
      '  use_external_ip: false',
      '  force_tcp: true',
      'keys:',
      `  ${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}`,
    ].join('\n');

    [postgres, valkey, redpanda, seaweedfs, livekit] = await Promise.all([
      new PostgreSqlContainer(POSTGRES_IMAGE).start(),
      new ValkeyContainer(VALKEY_IMAGE).withPassword('e2e-only-valkey-password').start(),
      new RedpandaContainer(REDPANDA_IMAGE).start(),
      new GenericContainer(SEAWEEDFS_IMAGE)
        .withCommand(['server', '-dir=/data', '-ip.bind=0.0.0.0', '-s3', '-s3.port=8333', '-master.volumeSizeLimitMB=256'])
        .withEnvironment({
          AWS_ACCESS_KEY_ID: S3_ACCESS_KEY,
          AWS_SECRET_ACCESS_KEY: S3_SECRET_KEY,
        })
        .withExposedPorts(8333)
        .withWaitStrategy(Wait.forListeningPorts())
        .withStartupTimeout(120_000)
        .start(),
      new GenericContainer(LIVEKIT_IMAGE)
        .withCommand(['--bind', '0.0.0.0', '--node-ip', '127.0.0.1'])
        .withEnvironment({
          LIVEKIT_CONFIG: livekitConfig,
        })
        .withExposedPorts(7880, { container: livekitRtcTcpPort, host: livekitRtcTcpPort })
        .withWaitStrategy(Wait.forListeningPorts())
        .withStartupTimeout(120_000)
        .start(),
    ]);

    const s3Endpoint = `http://${seaweedfs.getHost()}:${seaweedfs.getMappedPort(8333)}`;
    const livekitHttpPort = livekit.getMappedPort(7880);
    const livekitUrl = `ws://127.0.0.1:${livekitHttpPort}`;
    const livekitApiUrl = `http://127.0.0.1:${livekitHttpPort}`;

    await Promise.all([
      waitFor('seaweedfs-s3', async () => {
        const res = await fetch(`${s3Endpoint}/status`, { signal: AbortSignal.timeout(2000) });
        return res.status > 0;
      }),
      waitFor('livekit', async () => {
        const res = await fetch(`${livekitApiUrl}/`, { signal: AbortSignal.timeout(2000) });
        return res.status > 0;
      }),
    ]);

    const openLog = (name: string) => {
      const logPath = join(GROUP_CALLS_ARTIFACTS, `${name}.log`);
      serviceLogPaths.push(logPath);
      const stream = createWriteStream(logPath);
      logs.push(stream);
      return stream;
    };

    const internal = keyPair();
    const session = keyPair();
    const internalKeys = JSON.stringify({ [INTERNAL_KID]: internal.publicPem });
    const sessionPublicKeys = JSON.stringify({ 'e2e-session': session.publicPem });
    const oprfServerKey = randomBytes(32).toString('hex');

    const [
      identityPort,
      keysPort,
      contactsPort,
      messagingPort,
      mediaPort,
      notificationsPort,
      callsPort,
      groupsPort,
      realtimePort,
      edgePort,
    ] = await Promise.all([
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
      freePort(),
    ]);

    const pgHost = postgres.getHost();
    const pgPort = postgres.getPort();
    const pgDb = postgres.getDatabase();
    const adminUrl = postgres.getConnectionUri();
    const valkeyUrl = valkey.getConnectionUrl();
    const kafkaBrokers = redpanda.getBootstrapServers();

    const identityDbPassword = 'e2e-only-svc-identity-password';
    const keysDbPassword = 'e2e-only-svc-keys-password';
    const contactsDbPassword = 'e2e-only-svc-contacts-password';
    const messagingDbPassword = 'e2e-only-svc-messaging-password';
    const mediaDbPassword = 'e2e-only-svc-media-password';
    const notificationsDbPassword = 'e2e-only-svc-notifications-password';
    const callsDbPassword = 'e2e-only-svc-calls-password';
    const groupsDbPassword = 'e2e-only-svc-groups-password';

    provisionSchema('svc-identity', join(ROOT, 'dist/apps/svc-identity/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_IDENTITY_DB_PASSWORD: identityDbPassword,
    });
    provisionSchema('svc-keys', join(ROOT, 'dist/apps/svc-keys/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_KEYS_DB_PASSWORD: keysDbPassword,
    });
    provisionSchema('svc-contacts', join(ROOT, 'dist/apps/svc-contacts/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_CONTACTS_DB_PASSWORD: contactsDbPassword,
    });
    provisionSchema('svc-messaging', join(ROOT, 'dist/apps/svc-messaging/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_MESSAGING_DB_PASSWORD: messagingDbPassword,
    });
    provisionSchema('svc-media', join(ROOT, 'dist/apps/svc-media/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_MEDIA_DB_PASSWORD: mediaDbPassword,
    });
    provisionSchema('svc-notifications', join(ROOT, 'dist/apps/svc-notifications/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_NOTIFICATIONS_DB_PASSWORD: notificationsDbPassword,
    });
    provisionSchema('svc-calls', join(ROOT, 'dist/apps/svc-calls/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_CALLS_DB_PASSWORD: callsDbPassword,
    });
    provisionSchema('svc-groups', join(ROOT, 'dist/apps/svc-groups/provision.mjs'), {
      ADMIN_DATABASE_URL: adminUrl,
      SVC_GROUPS_DB_PASSWORD: groupsDbPassword,
    });

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-contacts/main.mjs'),
        {
          SVC_CONTACTS_DATABASE_URL: `postgres://svc_contacts:${contactsDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          OPRF_SERVER_KEY: oprfServerKey,
          IDENTITY_GRPC_ADDRESS: `127.0.0.1:${identityPort}`,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          GRPC_ADDRESS: `127.0.0.1:${contactsPort}`,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-contacts'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-identity/main.mjs'),
        {
          SVC_IDENTITY_DATABASE_URL: `postgres://svc_identity:${identityDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          OTP_HMAC_KEY: 'e2e-only-otp-hmac-key-0123456789abcdef',
          SESSION_SIGNING_KEY: session.privatePem,
          SESSION_KID: 'e2e-session',
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          CONTACTS_GRPC_ADDRESS: `127.0.0.1:${contactsPort}`,
          DEV_OTP_SINK: '1',
          GRPC_ADDRESS: `127.0.0.1:${identityPort}`,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-identity'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-keys/main.mjs'),
        {
          SVC_KEYS_DATABASE_URL: `postgres://svc_keys:${keysDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          GRPC_ADDRESS: `127.0.0.1:${keysPort}`,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-keys'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-messaging/main.mjs'),
        {
          SVC_MESSAGING_DATABASE_URL: `postgres://svc_messaging:${messagingDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-messaging'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-notifications/main.mjs'),
        {
          SVC_NOTIFICATIONS_DATABASE_URL: `postgres://svc_notifications:${notificationsDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          PUSH_PROVIDER: 'capture',
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          GRPC_ADDRESS: `127.0.0.1:${notificationsPort}`,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-notifications'),
      ),
    );

    waitForGrpcHealth('svc-contacts', contactsPort);
    waitForGrpcHealth('svc-identity', identityPort);
    waitForGrpcHealth('svc-keys', keysPort);
    waitForGrpcHealth('svc-messaging', messagingPort);
    waitForGrpcHealth('svc-notifications', notificationsPort);

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-media/main.mjs'),
        {
          SVC_MEDIA_DATABASE_URL: `postgres://svc_media:${mediaDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          GRPC_ADDRESS: `127.0.0.1:${mediaPort}`,
          MESSAGING_GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          S3_ENDPOINT: s3Endpoint,
          S3_REGION: 'us-east-1',
          S3_ACCESS_KEY,
          S3_SECRET_KEY,
          S3_MEDIA_BUCKET: S3_BUCKET,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-media'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-calls/main.mjs'),
        {
          SVC_CALLS_DATABASE_URL: `postgres://svc_calls:${callsDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          VALKEY_URL: valkeyUrl,
          GRPC_ADDRESS: `127.0.0.1:${callsPort}`,
          MESSAGING_GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          NOTIFICATIONS_GRPC_ADDRESS: `127.0.0.1:${notificationsPort}`,
          LIVEKIT_URL: livekitUrl,
          LIVEKIT_API_URL: livekitApiUrl,
          LIVEKIT_API_KEY,
          LIVEKIT_API_SECRET,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-calls'),
      ),
    );

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/svc-groups/main.mjs'),
        {
          SVC_GROUPS_DATABASE_URL: `postgres://svc_groups:${groupsDbPassword}@${pgHost}:${pgPort}/${pgDb}`,
          GRPC_ADDRESS: `127.0.0.1:${groupsPort}`,
          MESSAGING_GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          IDENTITY_GRPC_ADDRESS: `127.0.0.1:${identityPort}`,
          CALLS_GRPC_ADDRESS: `127.0.0.1:${callsPort}`,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          KAFKA_BROKERS: kafkaBrokers,
        },
        openLog('svc-groups'),
      ),
    );

    waitForGrpcHealth('svc-media', mediaPort);
    waitForGrpcHealth('svc-calls', callsPort);
    waitForGrpcHealth('svc-groups', groupsPort);

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/realtime/main.mjs'),
        {
          PORT: String(realtimePort),
          HOST: '127.0.0.1',
          VALKEY_URL: valkeyUrl,
          MESSAGING_GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          SESSION_PUBLIC_KEYS: sessionPublicKeys,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
        },
        openLog('realtime'),
      ),
    );
    await waitFor('realtime', async () => (await fetch(`http://127.0.0.1:${realtimePort}/health`)).status === 200);

    children.push(
      spawnNode(
        join(ROOT, 'dist/apps/edge/main.mjs'),
        {
          PORT: String(edgePort),
          HOST: '127.0.0.1',
          IDENTITY_GRPC_ADDRESS: `127.0.0.1:${identityPort}`,
          KEYS_GRPC_ADDRESS: `127.0.0.1:${keysPort}`,
          CONTACTS_GRPC_ADDRESS: `127.0.0.1:${contactsPort}`,
          MESSAGING_GRPC_ADDRESS: `127.0.0.1:${messagingPort}`,
          MEDIA_GRPC_ADDRESS: `127.0.0.1:${mediaPort}`,
          CALLS_GRPC_ADDRESS: `127.0.0.1:${callsPort}`,
          GROUPS_GRPC_ADDRESS: `127.0.0.1:${groupsPort}`,
          NOTIFICATIONS_GRPC_ADDRESS: `127.0.0.1:${notificationsPort}`,
          REALTIME_URL: `http://127.0.0.1:${realtimePort}`,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: INTERNAL_KID,
          SESSION_PUBLIC_KEYS: sessionPublicKeys,
          DEV_OTP_SINK: '1',
        },
        openLog('edge'),
      ),
    );
    await waitFor(
      'edge',
      async () =>
        (
          await fetch(`http://127.0.0.1:${edgePort}/v1/auth/code`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).status < 500,
    );

    web = staticAndProxy(edgePort, realtimePort);
    await new Promise<void>((done) => web!.listen(0, '127.0.0.1', done));
    const baseUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

    return {
      baseUrl,
      postgresUrl: adminUrl,
      valkeyUrl,
      livekitUrl,
      livekitApiUrl,
      livekitApiKey: LIVEKIT_API_KEY,
      livekitApiSecret: LIVEKIT_API_SECRET,
      notificationsGrpcAddress: `127.0.0.1:${notificationsPort}`,
      internalSigningKeyPem: internal.privatePem,
      internalKid: INTERNAL_KID,
      artifactsDir: GROUP_CALLS_ARTIFACTS,
      serviceLogPaths,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
