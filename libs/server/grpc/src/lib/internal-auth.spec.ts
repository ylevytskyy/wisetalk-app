import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { service as healthService } from 'grpc-health-check';
import { callUnary } from './client';
import { configureInternalAuth, signInternalToken, type InternalAuthConfig } from './internal-auth';
import { GrpcServerHost, unary } from './server';

interface Ping { msg: string }
const json = {
  serialize: (v: unknown) => Buffer.from(JSON.stringify(v)),
  deserialize: (b: Buffer) => JSON.parse(b.toString()),
};
const pingDef = {
  ping: {
    path: '/test.Ping/Ping',
    requestStream: false,
    responseStream: false,
    requestSerialize: json.serialize,
    requestDeserialize: json.deserialize,
    responseSerialize: json.serialize,
    responseDeserialize: json.deserialize,
  },
} satisfies grpc.ServiceDefinition;
const PingClient = grpc.makeGenericClientConstructor(pingDef, 'Ping');
type Pinger = grpc.Client & { ping(req: Ping, md: grpc.Metadata, cb: grpc.requestCallback<Ping>): void };

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

const edgeKey = keyPair();
const edgeConfig: InternalAuthConfig = {
  issuer: 'edge',
  kid: 'edge-1',
  privateKeyPem: edgeKey.privateKeyPem,
  publicKeysPem: { 'edge-1': edgeKey.publicKeyPem },
};

describe('internal service auth on the gRPC server host', () => {
  let host: GrpcServerHost | undefined;
  let client: Pinger | undefined;
  beforeEach(() => configureInternalAuth(edgeConfig));
  afterEach(async () => {
    client?.close();
    await host?.stop();
    host = client = undefined;
  });

  async function start(audience = 'svc-identity'): Promise<Pinger> {
    host = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: audience });
    host.addService(pingDef, { ping: unary(async (req: Ping) => ({ msg: `pong:${req.msg}` })) });
    const port = await host.start();
    client = new PingClient(`127.0.0.1:${port}`, grpc.credentials.createInsecure()) as unknown as Pinger;
    return client;
  }

  function call(c: Pinger, token?: string) {
    const md = new grpc.Metadata();
    if (token !== undefined) md.set('authorization', `Bearer ${token}`);
    return callUnary<Ping>((cb) => c.ping({ msg: 'a' }, md, cb));
  }

  it('answers UNAUTHENTICATED to a call with no token', async () => {
    const c = await start();

    await expect(call(c)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('serves a call whose token has the expected audience', async () => {
    const c = await start('svc-identity');

    await expect(call(c, signInternalToken('svc-identity'))).resolves.toEqual({ msg: 'pong:a' });
  });

  it('answers PERMISSION_DENIED to a valid token minted for another audience', async () => {
    const c = await start('svc-identity');

    await expect(call(c, signInternalToken('svc-keys'))).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('answers UNAUTHENTICATED to a token signed by a key the server does not trust', async () => {
    const c = await start();
    const rogue = keyPair();
    configureInternalAuth({ ...edgeConfig, privateKeyPem: rogue.privateKeyPem });
    const forged = signInternalToken('svc-identity');
    configureInternalAuth(edgeConfig);

    await expect(call(c, forged)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('answers UNAUTHENTICATED to a token whose payload was altered after signing', async () => {
    const c = await start();
    const [h, , s] = signInternalToken('svc-keys').split('.');
    const payload = Buffer.from(JSON.stringify({ iss: 'edge', aud: 'svc-identity', iat: 1, exp: 9999999999 })).toString('base64url');

    await expect(call(c, `${h}.${payload}.${s}`)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('answers UNAUTHENTICATED to an unsigned alg=none token', async () => {
    const c = await start();
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${enc({ alg: 'none', typ: 'JWT', kid: 'edge-1' })}.${enc({ iss: 'edge', aud: 'svc-identity', exp: 9999999999 })}.`;

    await expect(call(c, token)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('answers UNAUTHENTICATED to an expired token', async () => {
    const c = await start();
    const realNow = Date.now;
    Date.now = () => realNow() - 10 * 60_000;
    const old = signInternalToken('svc-identity');
    Date.now = realNow;

    await expect(call(c, old)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('keeps the standard health check open without a token', async () => {
    const c = await start();
    const HealthClient = grpc.makeGenericClientConstructor(healthService, 'Health');
    const health = new HealthClient(c.getChannel().getTarget(), grpc.credentials.createInsecure());

    const res = await callUnary<{ status: string }>((cb) =>
      (health as unknown as { check(r: { service: string }, cb: grpc.requestCallback<{ status: string }>): void }).check({ service: '' }, cb),
    );

    expect(res.status).toBe('SERVING');
    health.close();
  });

  it('answers UNAUTHENTICATED when typ is not JWT or token TTL exceeds 60s', async () => {
    const { createPrivateKey, sign } = await import('node:crypto');
    const c = await start('svc-identity');
    const priv = createPrivateKey(edgeKey.privateKeyPem);
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forge = (head: object, claims: object) => {
      const data = `${enc(head)}.${enc(claims)}`;
      return `${data}.${sign(null, Buffer.from(data), priv).toString('base64url')}`;
    };
    const now = Math.floor(Date.now() / 1000);

    const wrongTyp = forge({ alg: 'EdDSA', typ: 'at+jwt', kid: 'edge-1' }, { iss: 'edge', aud: 'svc-identity', iat: now, exp: now + 60 });
    const tooLong = forge({ alg: 'EdDSA', typ: 'JWT', kid: 'edge-1' }, { iss: 'edge', aud: 'svc-identity', iat: now, exp: now + 120 });
    const futureIat = forge({ alg: 'EdDSA', typ: 'JWT', kid: 'edge-1' }, { iss: 'edge', aud: 'svc-identity', iat: now + 60, exp: now + 120 });

    await expect(call(c, wrongTyp)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(call(c, tooLong)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(call(c, futureIat)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });
});
