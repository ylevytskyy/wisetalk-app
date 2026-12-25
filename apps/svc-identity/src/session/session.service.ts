import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DeviceRevoked } from '@wisetalk/contracts-proto';
import type { Valkey } from '@wisetalk/server-kernel';
import { currentTraceparent } from '@wisetalk/server-observability';
import { devices, outbox, refreshTokens } from '../schema';
import { hashRefreshToken, newRefreshToken, REFRESH_TTL_MS } from './tokens';

/** Kafka topic (and event name) emitted when a single Device is revoked via RevokeDevice (R-17). */
export const DEVICE_REVOKED_TOPIC = 'wisetalk.identity.v1.DeviceRevoked';
const REVOKED_DEVICE_TTL_SECONDS = 16 * 60;

export type SessionErrorCode =
  | 'INVALID_REFRESH'
  | 'DEVICE_NOT_FOUND'
  | 'PRIMARY_DEVICE_REQUIRED'
  | 'CANNOT_REVOKE_PRIMARY';

export class SessionError extends Error {
  constructor(readonly code: SessionErrorCode) {
    super(code);
  }
}

export interface Session {
  accountId: string;
  deviceId: string;
  accessToken: string;
  /** Unix seconds. */
  accessExpiresAt: number;
  refreshToken: string;
  /** Unix seconds. */
  refreshExpiresAt: number;
}

/** The database or one of its transactions. */
export type Executor = Pick<NodePgDatabase, 'select' | 'insert' | 'update'>;

export interface SessionServiceDeps {
  db: NodePgDatabase;
  /** Mints the access JWT (`createAccessTokenSigner` from server-kernel). */
  signAccess: (id: { accountId: string; deviceId: string }, nowMs: number) => { token: string; expiresAt: number };
  /** Optional Valkey for immediate revocation markers (`revoked:device:<id>`) and realtime pub/sub push. */
  valkey?: Valkey;
  now?: () => number;
  /** Grace window (ms) during which a just-rotated token may be re-presented without revoking the chain (ADR 0008). */
  graceMs?: number;
}

/** Grace window for recently rotated refresh tokens (10 s, ADR 0008 / R-10). */
export const REFRESH_GRACE_MS = 10_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Device-bound sessions (ADR 0008). Each refresh token belongs to one Device, is stored only as a hash, and is spent by
 * use. Showing a spent token again within REFRESH_GRACE_MS (lost response, killed app, concurrent web tabs) issues a fresh
 * Session without revoking the chain; showing it after the grace window means two parties hold it, so the Device's whole
 * token chain is revoked.
 */
export class SessionService {
  private readonly now: () => number;
  private readonly graceMs: number;

  constructor(private readonly deps: SessionServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.graceMs = deps.graceMs ?? REFRESH_GRACE_MS;
  }

  /** Starts the chain for a Device. Pass the registration's transaction to make it atomic with the Device row. */
  async issue(executor: Executor, id: { accountId: string; deviceId: string }): Promise<Session> {
    const nowMs = this.now();
    const access = this.deps.signAccess(id, nowMs);
    const refreshToken = newRefreshToken();
    const refreshExpiresAt = new Date(nowMs + REFRESH_TTL_MS);
    await executor.insert(refreshTokens).values({ deviceId: id.deviceId, tokenHash: hashRefreshToken(refreshToken), expiresAt: refreshExpiresAt });
    return { ...id, accessToken: access.token, accessExpiresAt: access.expiresAt, refreshToken, refreshExpiresAt: Math.floor(refreshExpiresAt.getTime() / 1000) };
  }

  /** Spends `token` and returns the next Session of the same Device; INVALID_REFRESH for anything but a live token of a live Device. */
  async refresh(token: string): Promise<Session> {
    if (typeof token !== 'string' || token === '') throw new SessionError('INVALID_REFRESH');
    const hash = hashRefreshToken(token);
    const [found] = await this.deps.db.select({ deviceId: refreshTokens.deviceId }).from(refreshTokens).where(eq(refreshTokens.tokenHash, hash));
    if (found === undefined) throw new SessionError('INVALID_REFRESH');

    // A refusal is returned, not thrown: revoking the chain after a reuse must commit.
    const result = await this.deps.db.transaction(async (tx): Promise<Session | undefined> => {
      const nowMs = this.now();
      const at = new Date(nowMs);
      // Shared lock on the Device: RevokeDevice updates this row, so a refresh can not slip a new token past a revocation.
      const [device] = await tx.select({ accountId: devices.accountId, revokedAt: devices.revokedAt }).from(devices).where(eq(devices.id, found.deviceId)).for('share');
      // Row lock on the token: two parties presenting the same token are served one after the other.
      const [row] = await tx.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, hash)).for('update');
      if (device === undefined || row === undefined || device.revokedAt !== null || row.revokedAt !== null) return undefined;
      const revokeChain = () => tx.update(refreshTokens).set({ revokedAt: at }).where(and(eq(refreshTokens.deviceId, row.deviceId), isNull(refreshTokens.revokedAt)));
      if (row.rotatedAt !== null) {
        if (row.expiresAt.getTime() > nowMs && nowMs - row.rotatedAt.getTime() < this.graceMs) {
          return this.issue(tx, { accountId: device.accountId, deviceId: row.deviceId });
        }
        await revokeChain();
        return undefined;
      }
      if (row.expiresAt.getTime() <= nowMs) return undefined;
      // The condition is the guard, the row lock above only queues callers: a token is spent by exactly one of them.
      const spent = await tx.update(refreshTokens).set({ rotatedAt: at }).where(and(eq(refreshTokens.id, row.id), isNull(refreshTokens.rotatedAt))).returning({ id: refreshTokens.id });
      if (spent.length === 0) {
        await revokeChain();
        return undefined;
      }
      return this.issue(tx, { accountId: device.accountId, deviceId: row.deviceId });
    });
    if (result === undefined) throw new SessionError('INVALID_REFRESH');
    return result;
  }

  /**
   * Revokes every live Device of the Account and closes all their refresh tokens, inside the caller's transaction (re-registration,
   * ADR 0009). Returns the ids of the Devices revoked. The Device rows are locked, so a refresh in flight (it holds a shared lock)
   * finishes first and can not mint a token past this.
   */
  async revokeAllDevices(tx: Executor & Pick<NodePgDatabase, 'select'>, accountId: string): Promise<string[]> {
    const at = new Date(this.now());
    const live = await tx.select({ id: devices.id }).from(devices).where(and(eq(devices.accountId, accountId), isNull(devices.revokedAt))).orderBy(devices.id).for('update');
    const ids = live.map((d) => d.id);
    if (ids.length === 0) return [];
    await tx.update(devices).set({ revokedAt: at }).where(inArray(devices.id, ids));
    await tx.update(refreshTokens).set({ revokedAt: at }).where(and(inArray(refreshTokens.deviceId, ids), isNull(refreshTokens.revokedAt)));
    return ids;
  }

  /**
   * Closes every refresh token of the Device for good, writes a Valkey revocation marker (`16 min` TTL) + pub/sub
   * disconnect frame, and emits DeviceRevoked on first revocation. Idempotent.
   * When `caller` is provided (from `edge`), enforces Primary-or-self authorization and forbids revoking slot 0.
   */
  async revokeDevice(deviceId: string, caller?: { accountId: string; deviceId: string }): Promise<void> {
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) throw new SessionError('DEVICE_NOT_FOUND');
    const result = await this.deps.db.transaction(async (tx) => {
      const at = new Date(this.now());
      // Blocks until refreshes in flight (they hold a shared lock on this row) have committed.
      const [device] = await tx
        .select({ accountId: devices.accountId, slot: devices.slot, revokedAt: devices.revokedAt })
        .from(devices)
        .where(eq(devices.id, deviceId))
        .for('update');
      if (device === undefined) throw new SessionError('DEVICE_NOT_FOUND');

      if (caller !== undefined) {
        if (device.accountId !== caller.accountId) throw new SessionError('DEVICE_NOT_FOUND');
        if (device.slot === 0) throw new SessionError('CANNOT_REVOKE_PRIMARY');
        if (caller.deviceId !== deviceId) {
          const [callerRow] = await tx
            .select({ slot: devices.slot, revokedAt: devices.revokedAt })
            .from(devices)
            .where(and(eq(devices.id, caller.deviceId), eq(devices.accountId, caller.accountId)));
          if (callerRow === undefined || callerRow.revokedAt !== null || callerRow.slot !== 0) {
            throw new SessionError('PRIMARY_DEVICE_REQUIRED');
          }
        }
      }

      if (device.revokedAt === null) {
        await tx.update(devices).set({ revokedAt: at }).where(eq(devices.id, deviceId));
        await tx.insert(outbox).values({
          topic: DEVICE_REVOKED_TOPIC,
          key: device.accountId,
          payload: DeviceRevoked.toJSON({ accountId: device.accountId, deviceId, occurredAt: at.toISOString() }) as object,
          traceparent: currentTraceparent(),
        });
      }
      await tx.update(refreshTokens).set({ revokedAt: at }).where(and(eq(refreshTokens.deviceId, deviceId), isNull(refreshTokens.revokedAt)));

      const [primary] = await tx
        .select({ id: devices.id })
        .from(devices)
        .where(and(eq(devices.accountId, device.accountId), eq(devices.slot, 0), isNull(devices.revokedAt)));
      return { primaryDeviceId: primary?.id };
    });

    if (this.deps.valkey !== undefined) {
      await Promise.allSettled([
        this.deps.valkey.set(`revoked:device:${deviceId}`, '1', 'EX', REVOKED_DEVICE_TTL_SECONDS),
        this.deps.valkey.publish(`revoked:${deviceId}`, JSON.stringify({ reason: 'DEVICE_REVOKED' })),
        ...(result.primaryDeviceId !== undefined && result.primaryDeviceId !== deviceId
          ? [this.deps.valkey.publish(`device:${result.primaryDeviceId}`, JSON.stringify({ type: 'device.revoked', deviceId }))]
          : []),
      ]);
    }
  }
}
