import { Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DeviceRole, type DeviceInfo } from '@wisetalk/contracts-proto';
import { assertPinFormat, LockError, type LockRefusal, type LockService } from '../lock/lock.service';
import { accounts, devices, type NoticeOutcome } from '../schema';
import { assertSupportedPhone, OtpError, type OtpService } from '../otp/otp.service';
import type { VerifyRateLimiter } from '../otp/verify-rate-limit';
import type { Session, SessionService } from '../session/session.service';
import { recordNotice } from '../notices/notices.service';
import type { ContactsIndexer } from './contacts.client';
import { reregister } from './reregister';

export type AccountErrorCode = 'INVALID_CODE' | 'INVALID_DEVICE' | 'DEVICE_NOT_FOUND';

export class AccountError extends Error {
  constructor(readonly code: AccountErrorCode) {
    super(code);
  }
}

export interface VerifyCodeInput {
  /** E.164 number. */
  phone: string;
  code: string;
  deviceName: string;
  /** Raw 32-byte Ed25519 public key of the new Device. */
  identityPublicKey: Uint8Array;
  /** The Registration Lock PIN, when the client has one; empty or undefined means none. Needed only if the Account has a lock. */
  pin?: string;
  /** Client address as seen by edge; the entry is limited per address and per number (R-03). */
  clientIp: string;
}

export interface VerifyPinInput {
  /** E.164 number. */
  phone: string;
  code: string;
  pin?: string;
  /** Client address as seen by edge; the entry is limited per address and per number (R-03). */
  clientIp: string;
}

export interface Registration {
  accountId: string;
  deviceId: string;
  /** The first Session of the new Device. */
  session: Session;
}

export interface AccountsServiceDeps {
  db: NodePgDatabase;
  otp: OtpService;
  sessions: SessionService;
  locks: LockService;
  /** Limits code entry; required, so a wiring that forgets it does not silently run unthrottled. */
  verifyLimiter: VerifyRateLimiter;
  /** Optional hook to index newly verified Accounts in svc-contacts while the E.164 phone is transiently in memory (ADR 0010, R3). */
  contactsIndexer?: ContactsIndexer;
  logger?: Pick<Logger, 'warn'>;
}

const CODE = /^\d{6}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED_NOTICE: Record<LockRefusal, NoticeOutcome> = {
  PIN_REQUIRED: 'REGISTRATION_REFUSED_PIN_REQUIRED',
  INVALID_PIN: 'REGISTRATION_REFUSED_INVALID_PIN',
  REGISTRATION_LOCKED: 'REGISTRATION_REFUSED_LOCKED',
};
const MAX_DEVICE_NAME = 64;
/** Slot 0 is the Primary Device (see `devices` in schema.ts). */
const PRIMARY_SLOT = 0;

export class AccountsService {
  private readonly logger: Pick<Logger, 'warn'>;

  constructor(private readonly deps: AccountsServiceDeps) {
    this.logger = deps.logger ?? new Logger('accounts');
  }

  /**
   * Counts this entry against its number and its client address before any code or PIN is judged, so a refused entry costs the
   * code no attempt (RATE_LIMITED). Called after the cheap format checks: an entry that is malformed touches no code, so it
   * uses no quota. Hashes only reach Valkey and the log.
   */
  private async admitEntry(phone: string, clientIp: string): Promise<void> {
    const phoneHash = this.deps.otp.phoneHash(phone);
    const admission = await this.deps.verifyLimiter.admit({ phoneHash, ipHash: this.deps.otp.ipHash(clientIp) });
    if (admission.ok) return;
    this.logger.warn(`code entry refused: ${admission.limit} phone=${phoneHash.slice(0, 12)}`);
    throw new OtpError('RATE_LIMITED');
  }

  /**
   * Checks the one-time code and, when it is right, creates the Account and its Primary Device in one transaction with
   * the use of the code. Every way a code can fail looks the same: INVALID_CODE.
   *
   * A number that already has an Account is a re-registration (ADR 0009, reregister.ts). The order is: the code is proven first
   * (a wrong code never touches the PIN counters and leaves no notice), then the lock judges the PIN (PIN_REQUIRED, INVALID_PIN,
   * REGISTRATION_LOCKED, all leaving the code usable for a retry). Either way the old Primary gets a Notice, because the code
   * was proven; a refusal revokes nothing. Only a registration that passed both spends the code, revokes every earlier Device,
   * makes the new one the Primary and writes the AccountReregistered event, all in this one transaction.
   */
  async verifyCode(input: VerifyCodeInput): Promise<Registration> {
    assertSupportedPhone(input.phone);
    const name = typeof input.deviceName === 'string' ? input.deviceName.trim() : '';
    if (name.length === 0 || name.length > MAX_DEVICE_NAME || input.identityPublicKey.length !== 32) throw new AccountError('INVALID_DEVICE');
    if (typeof input.code !== 'string' || !CODE.test(input.code)) throw new AccountError('INVALID_CODE');
    const pin = presentedPin(input.pin);
    await this.admitEntry(input.phone, input.clientIp);

    const phoneHash = this.deps.otp.phoneHash(input.phone);
    const result = await this.deps.db.transaction(async (tx): Promise<Registration | { refused: LockError } | undefined> => {
      const [existing] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.phoneHash, phoneHash));
      if (existing !== undefined) {
        // A refusal is returned, not thrown: a wrong code's attempt count and a wrong PIN's counters must commit.
        if (!(await this.deps.otp.check(input.phone, input.code, tx))) return undefined;
        const verdict = await this.deps.locks.gate(tx, existing.id, pin);
        if (verdict.kind === 'refused') {
          // The code was proven, so the old Primary is told even though the PIN holds the attempt back; nothing is revoked.
          await recordNotice(tx, existing.id, REFUSED_NOTICE[verdict.code]);
          return { refused: new LockError(verdict.code) };
        }
        // The code is proven and the lock is open or passed: re-registration (ADR 0009). The PIN counters reset above commit with it.
        if (!(await this.deps.otp.consume(input.phone, input.code, tx))) return undefined;
        await recordNotice(tx, existing.id, 'REGISTRATION_COMPLETED');
        return await reregister(tx, this.deps.sessions, { accountId: existing.id, deviceName: name, identityPublicKey: input.identityPublicKey });
      }
      // A wrong entry must commit its attempt count, so a refusal is returned, not thrown.
      if (!(await this.deps.otp.consume(input.phone, input.code, tx))) return undefined;
      const [account] = await tx.insert(accounts).values({ phoneHash }).onConflictDoNothing().returning({ id: accounts.id });
      // Unreachable in practice (the code is single use, so only one request gets this far per number). Throwing rolls the use of
      // the code back; the client's retry then takes the re-registration path.
      if (account === undefined) throw new Error('Account created concurrently; retry');
      const [device] = await tx
        .insert(devices)
        .values({ accountId: account.id, slot: PRIMARY_SLOT, name, identityPublicKey: Buffer.from(input.identityPublicKey) })
        .returning({ id: devices.id });
      // Same transaction: a registration without its Session would strand the number (the code is spent, the Account exists).
      const session = await this.deps.sessions.issue(tx, { accountId: account.id, deviceId: device!.id });
      return { accountId: account.id, deviceId: device!.id, session };
    });
    if (result === undefined) throw new AccountError('INVALID_CODE');
    if ('refused' in result) throw result.refused;
    if (this.deps.contactsIndexer !== undefined) {
      try {
        await this.deps.contactsIndexer.indexAccount(result.accountId, input.phone);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        // Never log the phone number; log only the Account ID and failure reason.
        this.logger.warn(`contacts index failed account=${result.accountId}: ${msg}`);
      }
    }
    return result;
  }

  /**
   * Returns active (non-revoked) Device IDs for each requested Account ID, ordered by slot ascending
   * (Primary Device first). Invalid/unknown Account IDs are omitted.
   */
  async listActiveDevices(accountIds: string[]): Promise<Map<string, string[]>> {
    const validIds = [...new Set(accountIds.filter((id) => typeof id === 'string' && UUID.test(id)))];
    if (validIds.length === 0) return new Map();
    const rows = await this.deps.db
      .select({ accountId: devices.accountId, deviceId: devices.id })
      .from(devices)
      .where(and(inArray(devices.accountId, validIds), isNull(devices.revokedAt)))
      .orderBy(asc(devices.slot));
    const out = new Map<string, string[]>();
    for (const row of rows) {
      const list = out.get(row.accountId) ?? [];
      list.push(row.deviceId);
      out.set(row.accountId, list);
    }
    return out;
  }

  /** Lists all active (non-revoked) Devices of `accountId` with metadata and Ed25519 identity public keys, ordered by slot ascending. */
  async listMyDevices(accountId: string): Promise<DeviceInfo[]> {
    if (typeof accountId !== 'string' || !UUID.test(accountId)) return [];
    const rows = await this.deps.db
      .select({
        id: devices.id,
        slot: devices.slot,
        name: devices.name,
        identityPublicKey: devices.identityPublicKey,
        createdAt: devices.createdAt,
      })
      .from(devices)
      .where(and(eq(devices.accountId, accountId), isNull(devices.revokedAt)))
      .orderBy(asc(devices.slot));
    return rows.map((row) => ({
      deviceId: row.id,
      slot: row.slot,
      role: row.slot === PRIMARY_SLOT ? DeviceRole.DEVICE_ROLE_PRIMARY : DeviceRole.DEVICE_ROLE_LINKED,
      name: row.name,
      identityPublicKey: row.identityPublicKey,
      createdAt: Math.floor(row.createdAt.getTime() / 1000),
    }));
  }

  /**
   * The Ed25519 identity public key (raw 32 bytes) of a LIVE Device, for the check of a KeyPackage publish (R-06). A revoked,
   * unknown or malformed id is DEVICE_NOT_FOUND, all alike: a revoked Device's access token outlives its revocation by up to
   * 15 minutes (ADR 0008) and must not publish keys in that time.
   */
  async liveDeviceKey(deviceId: string): Promise<Buffer> {
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) throw new AccountError('DEVICE_NOT_FOUND');
    const [device] = await this.deps.db
      .select({ key: devices.identityPublicKey })
      .from(devices)
      .where(and(eq(devices.id, deviceId), isNull(devices.revokedAt)));
    if (device === undefined) throw new AccountError('DEVICE_NOT_FOUND');
    return device.key;
  }

  /**
   * Checks the PIN of the Registration Lock ahead of the final registration, so a client can tell the user at once that it is
   * wrong, without spending the one-time code. The code is proven first, exactly as in `verifyCode`, so nobody who lacks
   * the number's code can burn the Account's PIN tries. `pinRequired` is false when the number has no lock in force (a new
   * number, no PIN, or a lapsed lock) and true when the PIN was right. Throws INVALID_CODE or a LockError.
   */
  async verifyPin(input: VerifyPinInput): Promise<{ pinRequired: boolean }> {
    assertSupportedPhone(input.phone);
    if (typeof input.code !== 'string' || !CODE.test(input.code)) throw new AccountError('INVALID_CODE');
    const pin = presentedPin(input.pin);
    await this.admitEntry(input.phone, input.clientIp);
    const phoneHash = this.deps.otp.phoneHash(input.phone);
    const result = await this.deps.db.transaction(async (tx): Promise<{ pinRequired: boolean } | { refused: LockError } | undefined> => {
      if (!(await this.deps.otp.check(input.phone, input.code, tx))) return undefined;
      const [existing] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.phoneHash, phoneHash));
      if (existing === undefined) return { pinRequired: false };
      const verdict = await this.deps.locks.gate(tx, existing.id, pin);
      // The code was proven, so this is a registration attempt too (it counts PIN tries): the old Primary is told either way.
      await recordNotice(tx, existing.id, verdict.kind === 'refused' ? REFUSED_NOTICE[verdict.code] : 'PIN_CHECKED');
      if (verdict.kind === 'refused') return { refused: new LockError(verdict.code) };
      return { pinRequired: verdict.kind === 'passed' };
    });
    if (result === undefined) throw new AccountError('INVALID_CODE');
    if ('refused' in result) throw result.refused;
    return result;
  }
}

/** Empty or missing means the client sent no PIN; anything else must be 6 digits (INVALID_PIN_FORMAT, before any state changes). */
function presentedPin(pin: string | undefined): string | undefined {
  if (pin === undefined || pin === '') return undefined;
  assertPinFormat(pin);
  return pin;
}
