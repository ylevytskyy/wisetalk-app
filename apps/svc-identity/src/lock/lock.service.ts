import { createHmac } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { accounts, devices, refreshTokens, registrationLocks } from '../schema';
import { DEFAULT_ARGON2_PARAMS, hashPin, verifyPin, type Argon2Params } from './argon';
import type { PinRateLimiter } from './pin-rate-limit';

export type LockErrorCode = 'PIN_REQUIRED' | 'INVALID_PIN' | 'REGISTRATION_LOCKED' | 'INVALID_PIN_FORMAT' | 'DEVICE_NOT_FOUND' | 'RATE_LIMITED';

export class LockError extends Error {
  constructor(readonly code: LockErrorCode) {
    super(code);
  }
}

/** Why a registration was held back by the lock. */
export type LockRefusal = Exclude<LockErrorCode, 'INVALID_PIN_FORMAT' | 'DEVICE_NOT_FOUND' | 'RATE_LIMITED'>;

/** What the lock says about one registration attempt. */
export type GateResult =
  /** No lock in force (none set, or it has lapsed): nothing to check. */
  | { kind: 'open' }
  /** The Account has a lock and the PIN was right. */
  | { kind: 'passed' }
  | { kind: 'refused'; code: LockRefusal };

/** The database or one of its transactions; `gate` needs row locks, so it must run in a transaction. */
export type LockExecutor = Pick<NodePgDatabase, 'select' | 'insert' | 'update'>;

/** Wrong PINs that lock registration. */
export const MAX_PIN_ATTEMPTS = 5;
/** The first lock lasts this long; each further lock doubles it. */
export const BASE_LOCK_MS = 24 * 3_600_000;
/** No lock lasts longer than 7 days. */
export const MAX_LOCK_MS = 7 * 24 * 3_600_000;
/** A lock is not enforced once the Account has shown no activity for this long. */
export const LAPSE_MS = 7 * 24 * 3_600_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIN_FORMAT = /^[0-9]{6}$/;

export interface LockServiceDeps {
  db: NodePgDatabase;
  /** The service HMAC key (OTP_HMAC_KEY); the PIN pepper is derived from it and is never stored with the data. */
  hmacKey: string;
  /** Argon2id cost; defaults to the production cost. Tests pass cheaper values, nothing else should. */
  argon?: Argon2Params;
  /** Injectable clock (milliseconds since the epoch) for the lock timings. */
  now?: () => number;
  /** Optional per-Account rate limiter checked before Argon2id hashing (R-19). */
  limiter?: PinRateLimiter;
}

/**
 * Registration Lock (ADR 0009): an optional 6-digit PIN that must accompany the one-time code when a number that already has
 * an Account is registered again. State is per Account and server-side.
 *
 * - Storage: only an Argon2id hash with its own salt (argon.ts); the PIN is never logged or returned.
 * - Tries: 5 wrong PINs lock registration for 24 h; each further lock doubles (48 h, 96 h, ...) up to 7 days. Tries made while
 *   locked change nothing, and not even the right PIN is accepted until the lock ends (no bypass). A correct PIN, or a new
 *   PIN, clears the counters.
 * - Inactivity: the lock lapses once the Account has shown no activity for 7 days. Activity is the newest refresh token
 *   created on any Device of the Account (registration and every refresh), or the Account's creation if none exists;
 *   wrong PINs and code requests are not activity, so an attacker can not keep a lock alive or dead. Lapse is evaluated on
 *   each check, not stored: when the owner's Device refreshes again the lock is in force again.
 */
export class LockService {
  private readonly now: () => number;
  private readonly argon: Argon2Params;
  private readonly pepper: Buffer;

  constructor(private readonly deps: LockServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.argon = deps.argon ?? DEFAULT_ARGON2_PARAMS;
    this.pepper = createHmac('sha256', deps.hmacKey).update('pin-pepper').digest();
  }

  /**
   * Sets or replaces the Account's PIN. Replacing a lock that is in force needs the current PIN (counted like any try), and
   * is refused while registration is locked. The calling `deviceId` must be a live Device of the Account (revoked_at is null):
   * a revoked Device's access token lasts up to 15 minutes and must not change the lock (DEVICE_NOT_FOUND). Throws LockError. (The caller is signed in, so its own refresh token makes the Account
   * active: a lock is never lapsed here in practice, and the current PIN is always asked for.)
   */
  async setPin(accountId: string, deviceId: string, pin: string, currentPin?: string): Promise<void> {
    assertPinFormat(pin);
    if (currentPin !== undefined && currentPin !== '') assertPinFormat(currentPin);
    if (this.deps.limiter !== undefined) {
      const verdict = await this.deps.limiter.admit(accountId);
      if (!verdict.ok) throw new LockError('RATE_LIMITED');
    }
    const pinHash = await hashPin(pin, { pepper: this.pepper, params: this.argon });
    // A refusal is returned out of the transaction, not thrown: a wrong current PIN must commit its count.
    const refused = await this.deps.db.transaction(async (tx): Promise<LockRefusal | undefined> => {
      // Shared row lock: RevokeDevice takes the row for update, so a revoke either commits first (refused here) or waits for this.
      const [device] = UUID.test(deviceId)
        ? await tx.select({ id: devices.id }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.accountId, accountId), isNull(devices.revokedAt))).for('share')
        : [];
      if (device === undefined) throw new LockError('DEVICE_NOT_FOUND');
      const verdict = await this.gate(tx, accountId, currentPin === '' ? undefined : currentPin);
      if (verdict.kind === 'refused') return verdict.code;
      const at = new Date(this.now());
      const fresh = { pinHash, failedAttempts: 0, lockLevel: 0, lockedUntil: null, updatedAt: at };
      await tx
        .insert(registrationLocks)
        .values({ accountId, ...fresh, createdAt: at })
        .onConflictDoUpdate({ target: registrationLocks.accountId, set: fresh });
      return undefined;
    });
    if (refused !== undefined) throw new LockError(refused);
  }

  /**
   * Judges one registration attempt for the Account against its lock. Run it inside the registration transaction: it takes a
   * row lock, so concurrent guesses are counted one after the other and never exceed MAX_PIN_ATTEMPTS. A refusal is
   * returned, not thrown, because its counters must commit; the caller decides what else rolls back.
   * `pin` undefined means the registration carried none. Call it only after the one-time code is proven.
   */
  async gate(executor: LockExecutor, accountId: string, pin: string | undefined): Promise<GateResult> {
    const [lock] = await executor.select().from(registrationLocks).where(eq(registrationLocks.accountId, accountId)).for('update');
    if (lock === undefined) return { kind: 'open' };
    const nowMs = this.now();
    if (nowMs - (await this.lastActivity(executor, accountId)) >= LAPSE_MS) return { kind: 'open' };
    if (lock.lockedUntil !== null && lock.lockedUntil.getTime() > nowMs) return { kind: 'refused', code: 'REGISTRATION_LOCKED' };
    if (pin === undefined) return { kind: 'refused', code: 'PIN_REQUIRED' };

    const at = new Date(nowMs);
    if (await verifyPin(pin, lock.pinHash, { pepper: this.pepper })) {
      await executor.update(registrationLocks).set({ failedAttempts: 0, lockLevel: 0, lockedUntil: null, updatedAt: at }).where(eq(registrationLocks.accountId, accountId));
      return { kind: 'passed' };
    }
    const failed = lock.failedAttempts + 1;
    if (failed < MAX_PIN_ATTEMPTS) {
      await executor.update(registrationLocks).set({ failedAttempts: failed, updatedAt: at }).where(eq(registrationLocks.accountId, accountId));
      return { kind: 'refused', code: 'INVALID_PIN' };
    }
    const lockMs = Math.min(BASE_LOCK_MS * 2 ** Math.min(lock.lockLevel, 16), MAX_LOCK_MS);
    await executor
      .update(registrationLocks)
      .set({ failedAttempts: 0, lockLevel: lock.lockLevel + 1, lockedUntil: new Date(nowMs + lockMs), updatedAt: at })
      .where(eq(registrationLocks.accountId, accountId));
    return { kind: 'refused', code: 'REGISTRATION_LOCKED' };
  }

  /** Milliseconds since the epoch of the Account's latest activity (see the class comment). */
  private async lastActivity(executor: LockExecutor, accountId: string): Promise<number> {
    const [session] = await executor
      .select({ at: sql<Date | null>`max(${refreshTokens.createdAt})`.mapWith(refreshTokens.createdAt) })
      .from(refreshTokens)
      .innerJoin(devices, eq(devices.id, refreshTokens.deviceId))
      .where(eq(devices.accountId, accountId));
    const [account] = await executor.select({ at: accounts.createdAt }).from(accounts).where(eq(accounts.id, accountId));
    return Math.max(session?.at?.getTime() ?? 0, account?.at.getTime() ?? 0);
  }
}

/** Throws INVALID_PIN_FORMAT unless `pin` is exactly 6 ASCII digits. */
export function assertPinFormat(pin: unknown): asserts pin is string {
  if (typeof pin !== 'string' || !PIN_FORMAT.test(pin)) throw new LockError('INVALID_PIN_FORMAT');
}
