import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdentityServiceService } from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createEdge } from '../edge.app';
import { IdentityClient } from './identity.client';

// Real edge wiring, real gRPC transport, real server-side token check. The upstream stands in for svc-identity only at the far end.
describe('edge -> svc-identity internal auth', () => {
  let app: INestApplication | undefined;
  let upstream: GrpcServerHost | undefined;

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
  });
  afterEach(async () => {
    await app?.close();
    await upstream?.stop();
    app = upstream = undefined;
  });

  async function startEdgeAgainst(audience: string, requestCodeDelayMs = 0): Promise<IdentityClient> {
    upstream = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: audience });
    upstream.addService(IdentityServiceService, {
      requestCode: unary(async () => {
        if (requestCodeDelayMs > 0) await new Promise((r) => setTimeout(r, requestCodeDelayMs));
        return {};
      }),
    });
    const identityGrpcAddress = `127.0.0.1:${await upstream.start()}`;
    app = await createEdge({ echoGrpcAddress: '127.0.0.1:1', identityGrpcAddress }, { logger: false });
    return app.get(IdentityClient);
  }

  it('succeeds when edge calls svc-identity: the token it signs carries aud svc-identity', async () => {
    const identity = await startEdgeAgainst('svc-identity');

    await expect(identity.requestCode({ phone: '+380501234567', clientIp: '127.0.0.1', fingerprint: 'install-0123456789abcdef' })).resolves.toEqual({});
  });

  it('is refused with PERMISSION_DENIED by a service whose audience is another name', async () => {
    const identity = await startEdgeAgainst('svc-keys');

    await expect(identity.requestCode({ phone: '+380501234567', clientIp: '127.0.0.1', fingerprint: 'install-0123456789abcdef' })).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  // R-02: svc-identity's provider chain may spend up to 3 x 5 s; a slow first provider (3.3 s here) followed by a working
  // fallback must still answer the user instead of the default 3 s edge deadline.
  it('lets RequestCode outlast the default 3 s deadline when the first provider is slow and the fallback works', async () => {
    const identity = await startEdgeAgainst('svc-identity', 3300);

    await expect(identity.requestCode({ phone: '+380501234567', clientIp: '127.0.0.1', fingerprint: 'install-0123456789abcdef' })).resolves.toEqual({});
  }, 15_000);
});
