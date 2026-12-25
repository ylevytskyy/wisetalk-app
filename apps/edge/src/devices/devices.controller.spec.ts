import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { status } from '@grpc/grpc-js';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DeviceRole, LinkSessionStatus } from '@wisetalk/contracts-proto';
import { createAccessTokenSigner, type Valkey } from '@wisetalk/server-kernel';
import { AuthGuard } from '../auth/auth.guard';
import type { IdentityClient } from '../identity/identity.client';
import type { MediaClient } from '../media/media.client';
import { TransfersController } from '../media/transfers.controller';
import { DevicesController } from './devices.controller';

const kp = generateKeyPairSync('ed25519');
const PUB_PEM = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const sign = createAccessTokenSigner({
  kid: 'edge-test-1',
  privateKeyPem: kp.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});

function makeContext(token: string): ExecutionContext {
  const req = { headers: { authorization: `Bearer ${token}` } };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('AuthGuard revocation check & DevicesController / TransfersController (M9 S2)', () => {
  it('AuthGuard returns 401 DEVICE_REVOKED immediately when revoked:device:<id> is set in Valkey', async () => {
    const accountId = randomUUID();
    const deviceId = randomUUID();
    const token = sign({ accountId, deviceId, nowMs: Date.now() }).token;
    const valkey = { exists: vi.fn(async () => 1) } as unknown as Valkey;

    const guard = new AuthGuard({ echoGrpcAddress: '127.0.0.1:1', sessionPublicKeys: { 'edge-test-1': PUB_PEM } }, valkey);
    await expect(guard.canActivate(makeContext(token))).rejects.toMatchObject({
      status: 401,
      response: { statusCode: 401, code: 'DEVICE_REVOKED' },
    });
  });

  it('DevicesController sets HttpOnly refresh cookie on web complete and maps domain refusals (never 502)', async () => {
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => (headers[k] = v) };
    const sessionId = randomUUID();
    const accountId = randomUUID();
    const deviceId = randomUUID();
    const pubKey = randomBytes(32);

    const identity = {
      completeLinkSession: vi.fn(async () => ({
        status: LinkSessionStatus.LINK_SESSION_STATUS_APPROVED,
        accountId,
        deviceId,
        slot: 1,
        primaryDeviceId: randomUUID(),
        session: {
          accountId,
          deviceId,
          accessToken: 'jwt-abc',
          accessExpiresAt: 2000,
          refreshToken: 'ref-xyz',
          refreshExpiresAt: 9000,
        },
      })),
      revokeDevice: vi.fn(async () => {
        const err = new Error('CANNOT_REVOKE_PRIMARY') as Error & { code: number; details: string };
        err.code = status.FAILED_PRECONDITION;
        err.details = 'CANNOT_REVOKE_PRIMARY';
        throw err;
      }),
      listMyDevices: vi.fn(async () => ({
        devices: [
          { deviceId, slot: 0, role: DeviceRole.DEVICE_ROLE_PRIMARY, name: 'Phone', identityPublicKey: pubKey, createdAt: 1000 },
        ],
      })),
    } as unknown as IdentityClient;

    const controller = new DevicesController(identity);
    const completed = await controller.completeLinkSession(sessionId, { pollSecret: 'secret' }, 'web', res);
    expect(completed.status).toBe('approved');
    if (completed.status === 'approved') {
      expect(completed.session.refreshToken).toBeUndefined();
    }
    expect(headers['Set-Cookie']).toContain('HttpOnly');

    await expect(
      controller.revokeDevice(deviceId, { headers: {}, auth: { accountId, deviceId } }, res),
    ).rejects.toMatchObject({ status: 403, response: { code: 'CANNOT_REVOKE_PRIMARY' } });

    const listed = await controller.listDevices({ headers: {}, auth: { accountId, deviceId } }, res);
    expect(listed.devices[0].isCurrent).toBe(true);
    expect(listed.devices[0].identityPublicKey).toBe(pubKey.toString('base64'));
  });

  it('TransfersController forwards init, download-url, and ack with domain refusal mapping', async () => {
    const res = { setHeader: vi.fn() };
    const accountId = randomUUID();
    const deviceId = randomUUID();
    const targetId = randomUUID();
    const transferId = randomUUID();

    const media = {
      initTransferUpload: vi.fn(async () => ({ transferId, uploadUrl: 'https://s3/put', expiresAtMs: 5000 })),
      getTransferDownloadUrl: vi.fn(async () => {
        const err = new Error('FORBIDDEN') as Error & { code: number; details: string };
        err.code = status.PERMISSION_DENIED;
        err.details = 'FORBIDDEN';
        throw err;
      }),
      ackTransferBlob: vi.fn(async () => ({})),
    } as unknown as MediaClient;

    const controller = new TransfersController(media);
    const init = await controller.initUpload(
      { targetDeviceId: targetId, ciphertextSizeBytes: 512 },
      { headers: {}, auth: { accountId, deviceId } },
      res,
    );
    expect(init.transferId).toBe(transferId);

    await expect(
      controller.getDownloadUrl(transferId, { headers: {}, auth: { accountId, deviceId } }, res),
    ).rejects.toMatchObject({ status: 403, response: { code: 'FORBIDDEN' } });

    expect(await controller.ack(transferId, { headers: {}, auth: { accountId, deviceId: targetId } }, res)).toEqual({
      deleted: true,
    });
  });
});
