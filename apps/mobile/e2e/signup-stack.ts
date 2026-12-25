import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, type WriteStream } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedpandaContainer, type StartedRedpandaContainer } from '@testcontainers/redpanda';
import { ValkeyContainer, type StartedValkeyContainer } from '@testcontainers/valkey';

// The stack the signup run needs: the built web export, `edge`, `svc-identity` and `svc-keys` (their `build` output, as shipped),
// Postgres and Valkey and Redpanda in Testcontainers (svc-identity and svc-keys connect to Kafka at start-up, though signup consumes
// no event; svc-keys receives the signup's KeyPackages through edge). Same images as infra/docker-compose.yml.
const POSTGRES_IMAGE = 'postgres:18.6';
const REDPANDA_IMAGE = 'redpandadata/redpanda:v26.2.3';
const VALKEY_IMAGE = 'valkey/valkey:9.0.6';
const ROOT = resolve(__dirname, '../../..');
const DIST_WEB = join(ROOT, 'dist/apps/mobile');
export const ARTIFACTS = join(ROOT, '.workspace/logs/signup-e2e');

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
};

export interface Stack {
  /** Origin of the web app; `/v1/*` on it is proxied to edge, so the page and the API share one origin. */
  baseUrl: string;
  /** Superuser connection string of the Postgres container, for assertions on what the services wrote. */
  adminDatabaseUrl: string;
  /** Valkey connection URL (it holds the request counters). */
  valkeyUrl: string;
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
  return { privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

function node(script: string, env: Record<string, string>, log: WriteStream): ChildProcess {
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
  throw new Error(`signup stack: ${what} not ready after ${seconds}s (see ${ARTIFACTS})`);
}

function staticAndProxy(edgePort: number): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/v1/')) {
      const upstream = httpRequest({ host: '127.0.0.1', port: edgePort, method: req.method, path: url.pathname + url.search, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', () => res.writeHead(502).end());
      req.pipe(upstream);
      return;
    }
    const wanted = normalize(join(DIST_WEB, decodeURIComponent(url.pathname)));
    // Unknown paths are client routes of the single-page export: answer index.html.
    const file = wanted.startsWith(DIST_WEB) && existsSync(wanted) && extname(wanted) !== '' ? wanted : join(DIST_WEB, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
}

export interface StackOptions {
  /** Fixed edge port (native runs: the app reaches edge on 3105). Default: a free port. */
  edgePort?: number;
  /** Serve the web export and proxy `/v1/*` to edge (default). False: only the services; `baseUrl` is then edge's own origin. */
  web?: boolean;
}

export async function startStack({ edgePort: fixedEdgePort, web: withWeb = true }: StackOptions = {}): Promise<Stack> {
  for (const file of [...(withWeb ? [join(DIST_WEB, 'index.html')] : []), join(ROOT, 'dist/apps/edge/main.mjs'), join(ROOT, 'dist/apps/svc-identity/main.mjs'), join(ROOT, 'dist/apps/svc-keys/main.mjs')]) {
    if (!existsSync(file)) throw new Error(`signup stack: ${file} is missing; run "pnpm nx run mobile:signup-e2e", which builds it first`);
  }
  mkdirSync(ARTIFACTS, { recursive: true });
  const children: ChildProcess[] = [];
  const logs: WriteStream[] = [];
  let postgres: StartedPostgreSqlContainer | undefined;
  let valkey: StartedValkeyContainer | undefined;
  let redpanda: StartedRedpandaContainer | undefined;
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
    await Promise.all([postgres?.stop(), valkey?.stop(), redpanda?.stop()]);
    logs.forEach((log) => log.end());
  };

  try {
    [postgres, valkey, redpanda] = await Promise.all([
      new PostgreSqlContainer(POSTGRES_IMAGE).start(),
      new ValkeyContainer(VALKEY_IMAGE).withPassword('e2e-only-valkey-password').start(),
      new RedpandaContainer(REDPANDA_IMAGE).start(),
    ]);
    const open = (name: string) => {
      const log = createWriteStream(join(ARTIFACTS, `${name}.log`));
      logs.push(log);
      return log;
    };

    const internal = keyPair();
    const session = keyPair();
    const [grpcPort, keysGrpcPort, freeEdgePort] = await Promise.all([freePort(), freePort(), freePort()]);
    const edgePort = fixedEdgePort ?? freeEdgePort;
    const dbPassword = 'e2e-only-svc-identity-password';
    const databaseUrl = `postgres://svc_identity:${dbPassword}@${postgres.getHost()}:${postgres.getPort()}/${postgres.getDatabase()}`;
    const internalKeys = JSON.stringify({ 'e2e-edge': internal.publicPem });
    const keysDbPassword = 'e2e-only-svc-keys-password';
    const keysDatabaseUrl = `postgres://svc_keys:${keysDbPassword}@${postgres.getHost()}:${postgres.getPort()}/${postgres.getDatabase()}`;

    const provision = spawnSync(process.execPath, [join(ROOT, 'dist/apps/svc-identity/provision.mjs')], {
      cwd: ROOT,
      env: { ...process.env, ADMIN_DATABASE_URL: postgres.getConnectionUri(), SVC_IDENTITY_DB_PASSWORD: dbPassword },
      encoding: 'utf8',
    });
    if (provision.status !== 0) throw new Error(`signup stack: provisioning svc-identity failed: ${provision.stderr}`);

    children.push(
      node(
        join(ROOT, 'dist/apps/svc-identity/main.mjs'),
        {
          SVC_IDENTITY_DATABASE_URL: databaseUrl,
          VALKEY_URL: valkey.getConnectionUrl(),
          OTP_HMAC_KEY: 'e2e-only-otp-hmac-key-0123456789abcdef',
          SESSION_SIGNING_KEY: session.privatePem,
          SESSION_KID: 'e2e-session',
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          DEV_OTP_SINK: '1',
          GRPC_ADDRESS: `127.0.0.1:${grpcPort}`,
          KAFKA_BROKERS: redpanda.getBootstrapServers(),
        },
        open('svc-identity'),
      ),
    );
    const health = spawnSync(process.execPath, [join(ROOT, 'tools/scripts/grpc-health.mjs'), `127.0.0.1:${grpcPort}`, '60'], { cwd: ROOT, encoding: 'utf8' });
    if (health.status !== 0) throw new Error(`signup stack: svc-identity is not SERVING: ${health.stderr}`);

    const provisionKeys = spawnSync(process.execPath, [join(ROOT, 'dist/apps/svc-keys/provision.mjs')], {
      cwd: ROOT,
      env: { ...process.env, ADMIN_DATABASE_URL: postgres.getConnectionUri(), SVC_KEYS_DB_PASSWORD: keysDbPassword },
      encoding: 'utf8',
    });
    if (provisionKeys.status !== 0) throw new Error(`signup stack: provisioning svc-keys failed: ${provisionKeys.stderr}`);
    children.push(
      node(
        join(ROOT, 'dist/apps/svc-keys/main.mjs'),
        {
          SVC_KEYS_DATABASE_URL: keysDatabaseUrl,
          VALKEY_URL: valkey.getConnectionUrl(),
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          GRPC_ADDRESS: `127.0.0.1:${keysGrpcPort}`,
          KAFKA_BROKERS: redpanda.getBootstrapServers(),
        },
        open('svc-keys'),
      ),
    );
    const keysHealth = spawnSync(process.execPath, [join(ROOT, 'tools/scripts/grpc-health.mjs'), `127.0.0.1:${keysGrpcPort}`, '60'], { cwd: ROOT, encoding: 'utf8' });
    if (keysHealth.status !== 0) throw new Error(`signup stack: svc-keys is not SERVING: ${keysHealth.stderr}`);

    children.push(
      node(
        join(ROOT, 'dist/apps/edge/main.mjs'),
        {
          PORT: String(edgePort),
          HOST: '127.0.0.1',
          IDENTITY_GRPC_ADDRESS: `127.0.0.1:${grpcPort}`,
          KEYS_GRPC_ADDRESS: `127.0.0.1:${keysGrpcPort}`,
          INTERNAL_AUTH_PUBLIC_KEYS: internalKeys,
          INTERNAL_AUTH_SIGNING_KEY: internal.privatePem,
          INTERNAL_AUTH_KID: 'e2e-edge',
          SESSION_PUBLIC_KEYS: JSON.stringify({ 'e2e-session': session.publicPem }),
          DEV_OTP_SINK: '1',
        },
        open('edge'),
      ),
    );
    await waitFor('edge', async () => (await fetch(`http://127.0.0.1:${edgePort}/v1/auth/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status < 500);

    let baseUrl = `http://127.0.0.1:${edgePort}`;
    if (withWeb) {
      web = staticAndProxy(edgePort);
      await new Promise<void>((done) => web!.listen(0, '127.0.0.1', done));
      baseUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
    }

    return { baseUrl, adminDatabaseUrl: postgres.getConnectionUri(), valkeyUrl: valkey.getConnectionUrl(), stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
