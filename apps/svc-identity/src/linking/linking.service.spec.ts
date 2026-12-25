import 'reflect-metadata';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeviceRole, LinkSessionStatus } from '@wisetalk/contracts-proto';
import { createAccessTokenSigner, createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { AccountsService } from '../accounts/accounts.service';
import { LockService } from '../lock/lock.service';
import { PinRateLimiter } from '../lock/pin-rate-limit';
import { DevOtpSink } from '../otp/dev-sink';
import { DevOtpProvider } from '../otp/dev.provider';
import { OtpService } from '../otp/otp.service';
import { OtpRateLimiter } from '../otp/rate-limit';
import { VerifyRateLimiter } from '../otp/verify-rate-limit';
import { SCHEMA } from '../schema';
import { SessionError, SessionService } from '../session/session.service';
import { LinkingError, LinkingService } from './linking.service';

const migrationsFolder = new URL('../../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';
const HMAC_KEY = randomBytes(32);

describe('LinkingService & authorized RevokeDevice (M9 S2)', () => {
  let pg: TestPostgres;
  let tv: TestValkey;
  let service: ServiceDb;
  let valkey: Valkey;
  let sessions: SessionService;
  let accounts: AccountsService;
  let linking: LinkingService;
  let sink: DevOtpSink;

  beforeAll(async () => {
    [pg, tv] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_identity', password: ROLE_PASSWORD });
    service = createServiceDb(pg.urlFor('svc_identity', ROLE_PASSWORD));
    await runMigrations(service.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(tv.url);

    const kp = generateKeyPairSync('ed25519');
    const signAccess = createAccessTokenSigner({
      kid: 'k1',
      privateKeyPem: kp.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    sessions = new SessionService({ db: service.db, signAccess, valkey });
    sink = new DevOtpSink();
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    const locks = new LockService({ db: service.db, hmacKey: HMAC_KEY, limiter: new PinRateLimiter(valkey) });
    accounts = new AccountsService({ db: service.db, otp, sessions, locks, verifyLimiter: new VerifyRateLimiter(valkey) });
    linking = new LinkingService({ db: service.db, valkey, sessions });
  }, 60_000);

  afterAll(async () => {
    await valkey?.quit();
    await service?.pool.end();
    await Promise.all([pg?.stop(), tv?.stop()]);
  });

  async function registerPrimary(phone: string) {
    const otp = new OtpService({ provider: new DevOtpProvider(sink), db: service.db, limiter: new OtpRateLimiter(valkey), hmacKey: HMAC_KEY });
    await otp.requestCode({ phone, clientIp: '127.0.0.1', fingerprint: 'fp-1234567890abcdef' });
    const code = sink.peek(phone)!;
    const pubKey = randomBytes(32);
    const reg = await accounts.verifyCode({ phone, code, deviceName: 'Primary Phone', identityPublicKey: pubKey, clientIp: '127.0.0.1' });
    return { ...reg, pubKey };
  }

  it('completes QR linking, enforces key match, atomic complete, max 4 linked devices, and revocation rules', async () => {
    const primary = await registerPrimary('+380501112233');

    const linkedKey1 = randomBytes(32);
    const created = await linking.createSession({ deviceName: 'Chrome Web', identityPublicKey: linkedKey1 });

    // Polling before approval returns PENDING without consuming the session.
    const pending = await linking.completeSession({ sessionId: created.sessionId, pollSecret: created.pollSecret });
    expect(pending.status).toBe(LinkSessionStatus.LINK_SESSION_STATUS_PENDING);

    // Wrong pollSecret fails.
    await expect(linking.completeSession({ sessionId: created.sessionId, pollSecret: 'wrong' })).rejects.toMatchObject({
      code: 'LINK_SESSION_NOT_FOUND',
    });

    // Mismatched expectedIdentityPublicKey fails (MITM guard).
    await expect(
      linking.approveSession({
        sessionId: created.sessionId,
        approverAccountId: primary.accountId,
        approverDeviceId: primary.deviceId,
        expectedIdentityPublicKey: randomBytes(32),
      }),
    ).rejects.toMatchObject({ code: 'LINK_KEY_MISMATCH' });

    // Approve with matching key allocates slot 1.
    const approved = await linking.approveSession({
      sessionId: created.sessionId,
      approverAccountId: primary.accountId,
      approverDeviceId: primary.deviceId,
      expectedIdentityPublicKey: linkedKey1,
    });
    expect(approved.slot).toBe(1);
    expect(approved.role).toBe(DeviceRole.DEVICE_ROLE_LINKED);
    expect(Buffer.from(approved.identityPublicKey)).toEqual(linkedKey1);

    // Complete consumes session atomically; second call fails.
    const completed = await linking.completeSession({ sessionId: created.sessionId, pollSecret: created.pollSecret });
    expect(completed.status).toBe(LinkSessionStatus.LINK_SESSION_STATUS_APPROVED);
    if (completed.status === LinkSessionStatus.LINK_SESSION_STATUS_APPROVED) {
      expect(completed.deviceId).toBe(approved.deviceId);
      expect(completed.slot).toBe(1);
      expect(completed.session.accessToken.length).toBeGreaterThan(20);
    }
    await expect(linking.completeSession({ sessionId: created.sessionId, pollSecret: created.pollSecret })).rejects.toMatchObject({
      code: 'LINK_SESSION_NOT_FOUND',
    });

    // ListMyDevices returns Primary + Linked with identityPublicKey.
    const list = await accounts.listMyDevices(primary.accountId);
    expect(list).toHaveLength(2);
    expect(list[0].slot).toBe(0);
    expect(list[0].role).toBe(DeviceRole.DEVICE_ROLE_PRIMARY);
    expect(list[1].slot).toBe(1);
    expect(list[1].deviceId).toBe(approved.deviceId);

    // Linked Device cannot approve another link (PRIMARY_DEVICE_REQUIRED).
    const s2 = await linking.createSession({ deviceName: 'iPad', identityPublicKey: randomBytes(32) });
    await expect(
      linking.approveSession({
        sessionId: s2.sessionId,
        approverAccountId: primary.accountId,
        approverDeviceId: approved.deviceId,
        expectedIdentityPublicKey: randomBytes(32),
      }),
    ).rejects.toBeInstanceOf(LinkingError);

    // PublishHistoryReady & GetHistoryReady round-trip (scoped to targetDeviceId).
    const manifest = Buffer.from('opaque-aead-ciphertext');
    await linking.publishHistoryReady({
      sessionId: created.sessionId,
      accountId: primary.accountId,
      primaryDeviceId: primary.deviceId,
      targetDeviceId: approved.deviceId,
      sealedManifest: manifest,
    });
    const fetched = await linking.getHistoryReady({
      sessionId: created.sessionId,
      accountId: primary.accountId,
      requesterDeviceId: approved.deviceId,
    });
    expect(fetched.ready).toBe(true);
    expect(Buffer.from(fetched.sealedManifest)).toEqual(manifest);
    const wrongRequester = await linking.getHistoryReady({
      sessionId: created.sessionId,
      accountId: primary.accountId,
      requesterDeviceId: randomUUID(),
    });
    expect(wrongRequester.ready).toBe(false);

    // Fill slots 2, 3, 4; 5th Linked Device hits MAX_DEVICES_REACHED.
    const linkedIds = [approved.deviceId];
    for (const slot of [2, 3, 4]) {
      const k = randomBytes(32);
      const s = await linking.createSession({ deviceName: `Dev ${slot}`, identityPublicKey: k });
      const d = await linking.approveSession({
        sessionId: s.sessionId,
        approverAccountId: primary.accountId,
        approverDeviceId: primary.deviceId,
        expectedIdentityPublicKey: k,
      });
      expect(d.slot).toBe(slot);
      linkedIds.push(d.deviceId);
    }
    const k5 = randomBytes(32);
    const s5 = await linking.createSession({ deviceName: 'Dev 5', identityPublicKey: k5 });
    await expect(
      linking.approveSession({
        sessionId: s5.sessionId,
        approverAccountId: primary.accountId,
        approverDeviceId: primary.deviceId,
        expectedIdentityPublicKey: k5,
      }),
    ).rejects.toMatchObject({ code: 'MAX_DEVICES_REACHED' });

    // Revocation authorization: cannot revoke Primary; Linked Device cannot revoke another Linked Device.
    await expect(
      sessions.revokeDevice(primary.deviceId, { accountId: primary.accountId, deviceId: primary.deviceId }),
    ).rejects.toMatchObject({ code: 'CANNOT_REVOKE_PRIMARY' });
    await expect(
      sessions.revokeDevice(linkedIds[1], { accountId: primary.accountId, deviceId: linkedIds[0] }),
    ).rejects.toBeInstanceOf(SessionError);

    // Linked Device can revoke itself, setting Valkey revocation marker.
    await sessions.revokeDevice(linkedIds[0], { accountId: primary.accountId, deviceId: linkedIds[0] });
    expect(await valkey.exists(`revoked:device:${linkedIds[0]}`)).toBe(1);

    // Primary can revoke another Linked Device.
    await sessions.revokeDevice(linkedIds[1], { accountId: primary.accountId, deviceId: primary.deviceId });
    expect(await valkey.exists(`revoked:device:${linkedIds[1]}`)).toBe(1);
    expect(await accounts.listMyDevices(primary.accountId)).toHaveLength(3);
  });
});
