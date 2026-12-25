import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DeviceRole, LinkSessionStatus, type DeviceInfo } from '@wisetalk/contracts-proto';
import type { Valkey } from '@wisetalk/server-kernel';
import { devices } from '../schema';
import type { Session, SessionService } from '../session/session.service';

export const LINK_SESSION_TTL_SECONDS = 120;
export const HISTORY_READY_TTL_SECONDS = 15 * 60;
const MAX_DEVICE_NAME = 64;
const MAX_SEALED_MANIFEST_BYTES = 16 * 1024;
const LINKED_SLOTS = [1, 2, 3, 4] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const linkSessionKey = (sessionId: string): string => `link:session:${sessionId}`;
const historyReadyKey = (sessionId: string): string => `link:history:${sessionId}`;
const deviceChannel = (deviceId: string): string => `device:${deviceId}`;

const CONSUME_IF_EQUAL_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

export type LinkingErrorCode =
  | 'INVALID_DEVICE'
  | 'INVALID_REQUEST'
  | 'LINK_SESSION_NOT_FOUND'
  | 'LINK_SESSION_EXPIRED'
  | 'LINK_KEY_MISMATCH'
  | 'PRIMARY_DEVICE_REQUIRED'
  | 'MAX_DEVICES_REACHED'
  | 'DEVICE_NOT_FOUND';

export class LinkingError extends Error {
  constructor(readonly code: LinkingErrorCode) {
    super(code);
  }
}

interface StoredLinkSession {
  status: 'pending' | 'approved';
  deviceName: string;
  identityPublicKeyB64: string;
  pollSecretHashHex: string;
  expiresAtMs: number;
  accountId?: string;
  deviceId?: string;
  slot?: number;
  primaryDeviceId?: string;
}

interface StoredHistoryReady {
  accountId: string;
  primaryDeviceId: string;
  targetDeviceId: string;
  sealedManifestB64: string;
  expiresAtMs: number;
}

export interface LinkingServiceDeps {
  db: NodePgDatabase;
  valkey: Valkey;
  sessions: SessionService;
  now?: () => number;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class LinkingService {
  private readonly now: () => number;

  constructor(private readonly deps: LinkingServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  async createSession(input: {
    deviceName: string;
    identityPublicKey: Uint8Array;
  }): Promise<{ sessionId: string; pollSecret: string; expiresAtMs: number }> {
    const name = typeof input.deviceName === 'string' ? input.deviceName.trim() : '';
    if (name.length === 0 || name.length > MAX_DEVICE_NAME || input.identityPublicKey.length !== 32) {
      throw new LinkingError('INVALID_DEVICE');
    }

    const sessionId = randomUUID();
    const pollSecret = randomBytes(32).toString('base64url');
    const expiresAtMs = this.now() + LINK_SESSION_TTL_SECONDS * 1000;
    const record: StoredLinkSession = {
      status: 'pending',
      deviceName: name,
      identityPublicKeyB64: Buffer.from(input.identityPublicKey).toString('base64'),
      pollSecretHashHex: sha256Hex(pollSecret),
      expiresAtMs,
    };

    await this.deps.valkey.set(linkSessionKey(sessionId), JSON.stringify(record), 'EX', LINK_SESSION_TTL_SECONDS);
    return { sessionId, pollSecret, expiresAtMs };
  }

  async approveSession(input: {
    sessionId: string;
    approverAccountId: string;
    approverDeviceId: string;
    expectedIdentityPublicKey: Uint8Array;
    deviceName?: string;
  }): Promise<DeviceInfo> {
    if (
      !UUID.test(input.sessionId) ||
      !UUID.test(input.approverAccountId) ||
      !UUID.test(input.approverDeviceId) ||
      input.expectedIdentityPublicKey.length !== 32
    ) {
      throw new LinkingError('INVALID_REQUEST');
    }

    const key = linkSessionKey(input.sessionId);
    const raw = await this.deps.valkey.get(key);
    if (raw === null) throw new LinkingError('LINK_SESSION_NOT_FOUND');

    const stored = JSON.parse(raw) as StoredLinkSession;
    if (stored.expiresAtMs <= this.now()) {
      await this.deps.valkey.del(key);
      throw new LinkingError('LINK_SESSION_EXPIRED');
    }
    if (stored.status !== 'pending') {
      throw new LinkingError('LINK_SESSION_NOT_FOUND');
    }

    const sessionPubKey = Buffer.from(stored.identityPublicKeyB64, 'base64');
    const expectedPubKey = Buffer.from(input.expectedIdentityPublicKey);
    if (sessionPubKey.length !== expectedPubKey.length || !timingSafeEqual(sessionPubKey, expectedPubKey)) {
      throw new LinkingError('LINK_KEY_MISMATCH');
    }

    const overrideName = typeof input.deviceName === 'string' ? input.deviceName.trim() : '';
    const finalName = overrideName.length > 0 && overrideName.length <= MAX_DEVICE_NAME ? overrideName : stored.deviceName;

    const inserted = await this.deps.db.transaction(async (tx) => {
      const liveDevices = await tx
        .select({ id: devices.id, slot: devices.slot })
        .from(devices)
        .where(and(eq(devices.accountId, input.approverAccountId), isNull(devices.revokedAt)))
        .for('update');

      const approver = liveDevices.find((d) => d.id === input.approverDeviceId);
      if (approver === undefined || approver.slot !== 0) {
        throw new LinkingError('PRIMARY_DEVICE_REQUIRED');
      }

      const usedSlots = new Set(liveDevices.map((d) => d.slot));
      const freeSlot = LINKED_SLOTS.find((s) => !usedSlots.has(s));
      if (freeSlot === undefined) {
        throw new LinkingError('MAX_DEVICES_REACHED');
      }

      const [row] = await tx
        .insert(devices)
        .values({
          accountId: input.approverAccountId,
          slot: freeSlot,
          name: finalName,
          identityPublicKey: sessionPubKey,
        })
        .returning({
          id: devices.id,
          slot: devices.slot,
          name: devices.name,
          identityPublicKey: devices.identityPublicKey,
          createdAt: devices.createdAt,
        });
      return row!;
    });

    const approvedRecord: StoredLinkSession = {
      ...stored,
      status: 'approved',
      deviceName: finalName,
      accountId: input.approverAccountId,
      deviceId: inserted.id,
      slot: inserted.slot,
      primaryDeviceId: input.approverDeviceId,
    };
    const remainingSec = Math.max(30, Math.ceil((stored.expiresAtMs - this.now()) / 1000));
    await this.deps.valkey.set(key, JSON.stringify(approvedRecord), 'EX', remainingSec);

    await this.deps.valkey
      .publish(
        deviceChannel(input.approverDeviceId),
        JSON.stringify({ type: 'device.linked', deviceId: inserted.id, slot: inserted.slot, name: inserted.name }),
      )
      .catch(() => undefined);

    return {
      deviceId: inserted.id,
      slot: inserted.slot,
      role: DeviceRole.DEVICE_ROLE_LINKED,
      name: inserted.name,
      identityPublicKey: inserted.identityPublicKey,
      createdAt: Math.floor(inserted.createdAt.getTime() / 1000),
    };
  }

  async completeSession(input: { sessionId: string; pollSecret: string }): Promise<
    | { status: LinkSessionStatus.LINK_SESSION_STATUS_PENDING }
    | {
        status: LinkSessionStatus.LINK_SESSION_STATUS_APPROVED;
        accountId: string;
        deviceId: string;
        slot: number;
        session: Session;
        primaryDeviceId: string;
      }
  > {
    if (!UUID.test(input.sessionId) || typeof input.pollSecret !== 'string' || input.pollSecret.length === 0) {
      throw new LinkingError('LINK_SESSION_NOT_FOUND');
    }

    const key = linkSessionKey(input.sessionId);
    const raw = await this.deps.valkey.get(key);
    if (raw === null) throw new LinkingError('LINK_SESSION_NOT_FOUND');

    const stored = JSON.parse(raw) as StoredLinkSession;
    if (!constantTimeEqualHex(sha256Hex(input.pollSecret), stored.pollSecretHashHex)) {
      throw new LinkingError('LINK_SESSION_NOT_FOUND');
    }

    if (stored.expiresAtMs <= this.now()) {
      await this.deps.valkey.del(key);
      throw new LinkingError('LINK_SESSION_EXPIRED');
    }

    if (stored.status === 'pending') {
      return { status: LinkSessionStatus.LINK_SESSION_STATUS_PENDING };
    }

    if (!stored.accountId || !stored.deviceId || stored.slot === undefined || !stored.primaryDeviceId) {
      throw new LinkingError('LINK_SESSION_NOT_FOUND');
    }

    // Atomically consume the approved session so concurrent callers cannot double-complete.
    const consumed = await this.deps.valkey.eval(CONSUME_IF_EQUAL_LUA, 1, key, raw);
    if (consumed !== 1) {
      throw new LinkingError('LINK_SESSION_NOT_FOUND');
    }

    const session = await this.deps.sessions.issue(this.deps.db, {
      accountId: stored.accountId,
      deviceId: stored.deviceId,
    });

    return {
      status: LinkSessionStatus.LINK_SESSION_STATUS_APPROVED,
      accountId: stored.accountId,
      deviceId: stored.deviceId,
      slot: stored.slot,
      session,
      primaryDeviceId: stored.primaryDeviceId,
    };
  }

  async publishHistoryReady(input: {
    sessionId: string;
    accountId: string;
    primaryDeviceId: string;
    targetDeviceId: string;
    sealedManifest: Uint8Array;
  }): Promise<{ expiresAtMs: number }> {
    if (
      !UUID.test(input.sessionId) ||
      !UUID.test(input.accountId) ||
      !UUID.test(input.primaryDeviceId) ||
      !UUID.test(input.targetDeviceId) ||
      input.sealedManifest.length === 0 ||
      input.sealedManifest.length > MAX_SEALED_MANIFEST_BYTES
    ) {
      throw new LinkingError('INVALID_REQUEST');
    }

    const liveDevices = await this.deps.db
      .select({ id: devices.id, slot: devices.slot })
      .from(devices)
      .where(and(eq(devices.accountId, input.accountId), isNull(devices.revokedAt)));

    const primary = liveDevices.find((d) => d.id === input.primaryDeviceId);
    if (primary === undefined || primary.slot !== 0) {
      throw new LinkingError('PRIMARY_DEVICE_REQUIRED');
    }
    const target = liveDevices.find((d) => d.id === input.targetDeviceId);
    if (target === undefined) {
      throw new LinkingError('DEVICE_NOT_FOUND');
    }

    const expiresAtMs = this.now() + HISTORY_READY_TTL_SECONDS * 1000;
    const record: StoredHistoryReady = {
      accountId: input.accountId,
      primaryDeviceId: input.primaryDeviceId,
      targetDeviceId: input.targetDeviceId,
      sealedManifestB64: Buffer.from(input.sealedManifest).toString('base64'),
      expiresAtMs,
    };

    await this.deps.valkey.set(historyReadyKey(input.sessionId), JSON.stringify(record), 'EX', HISTORY_READY_TTL_SECONDS);
    await this.deps.valkey
      .publish(
        deviceChannel(input.targetDeviceId),
        JSON.stringify({
          type: 'device.history_ready',
          sessionId: input.sessionId,
          primaryDeviceId: input.primaryDeviceId,
        }),
      )
      .catch(() => undefined);

    return { expiresAtMs };
  }

  async getHistoryReady(input: {
    sessionId: string;
    accountId: string;
    requesterDeviceId: string;
  }): Promise<{ ready: boolean; sealedManifest: Buffer; primaryDeviceId: string; expiresAtMs: number }> {
    if (!UUID.test(input.sessionId) || !UUID.test(input.accountId) || !UUID.test(input.requesterDeviceId)) {
      return { ready: false, sealedManifest: Buffer.alloc(0), primaryDeviceId: '', expiresAtMs: 0 };
    }

    const raw = await this.deps.valkey.get(historyReadyKey(input.sessionId));
    if (raw === null) {
      return { ready: false, sealedManifest: Buffer.alloc(0), primaryDeviceId: '', expiresAtMs: 0 };
    }

    const stored = JSON.parse(raw) as StoredHistoryReady;
    if (stored.accountId !== input.accountId || stored.targetDeviceId !== input.requesterDeviceId) {
      return { ready: false, sealedManifest: Buffer.alloc(0), primaryDeviceId: '', expiresAtMs: 0 };
    }

    return {
      ready: true,
      sealedManifest: Buffer.from(stored.sealedManifestB64, 'base64'),
      primaryDeviceId: stored.primaryDeviceId,
      expiresAtMs: stored.expiresAtMs,
    };
  }
}
