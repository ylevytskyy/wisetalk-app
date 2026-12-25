import { createHash, createHmac, randomInt } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { Logger } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { codes } from '../schema';
import { ipBucket } from './ip-bucket';
import type { OtpProvider, SendResult } from './otp.provider';
import type { OtpRateLimiter } from './rate-limit';

export type OtpErrorCode = 'RATE_LIMITED' | 'UNSUPPORTED_REGION' | 'INVALID_PHONE' | 'PROVIDER_UNAVAILABLE';

export class OtpError extends Error {
  constructor(readonly code: OtpErrorCode) {
    super(code);
  }
}

export interface RequestCodeInput {
  /** E.164 number. */
  phone: string;
  /** Client address as seen by edge. */
  clientIp: string;
  /** Random installation id the client generates (X-Client-Fingerprint). */
  fingerprint: string;
}

export interface OtpServiceDeps {
  provider: OtpProvider;
  db: NodePgDatabase;
  limiter: OtpRateLimiter;
  /** Secret key for every HMAC here (OTP_HMAC_KEY); never stored next to the data. */
  hmacKey: string;
  now?: () => number;
  /** Where events go. Messages carry a hash tag of the number, never the number or the code. */
  logger?: Pick<Logger, 'log' | 'warn'>;
}

/** Wrong entries a code survives: the 5th one retires it. */
export const MAX_CODE_ATTEMPTS = 5;

/** A code is valid for this long. */
export const CODE_TTL_MS = 5 * 60_000;

const E164 = /^\+\d{8,15}$/;
const UA_MOBILE = /^\+380\d{9}$/;

/** Throws for a number that is malformed or outside +380 (SMS goes to Ukrainian numbers only). */
export function assertSupportedPhone(phone: string): void {
  if (typeof phone !== 'string' || !E164.test(phone)) throw new OtpError('INVALID_PHONE');
  if (!phone.startsWith('+380')) throw new OtpError('UNSUPPORTED_REGION');
  if (!UA_MOBILE.test(phone)) throw new OtpError('INVALID_PHONE');
}

export class OtpService {
  private readonly now: () => number;
  private readonly logger: Pick<Logger, 'log' | 'warn'>;

  constructor(private readonly deps: OtpServiceDeps) {
    if (deps.hmacKey.length < 32) throw new Error('OTP_HMAC_KEY must be at least 32 characters');
    this.now = deps.now ?? Date.now;
    this.logger = deps.logger ?? new Logger('otp');
  }

  /** HMAC of a value under the service key; `purpose` keeps the number hash and the code hash apart. */
  private hmac(purpose: string, value: string): string {
    return createHmac('sha256', this.deps.hmacKey).update(`${purpose}:${value}`).digest('hex');
  }

  /** HMAC of a number: the only form in which it is stored (`codes.phone_hash`, `accounts.phone_hash`). */
  phoneHash(phone: string): string {
    return this.hmac('phone', phone);
  }

  /** Keyed HMAC of a normalized client IP bucket so Valkey rate-limit keys cannot be reversed offline over IPv4 space. */
  ipHash(clientIp: string): string {
    return this.hmac('ip', ipBucket(clientIp));
  }

  /** Keyed HMAC of a client fingerprint for OTP rate-limit keys. */
  fingerprintHash(fingerprint: string): string {
    return this.hmac('fp', fingerprint);
  }

  async requestCode(input: RequestCodeInput): Promise<void> {
    assertSupportedPhone(input.phone);
    const phoneHash = this.hmac('phone', input.phone);
    const admission = await this.deps.limiter.admit({
      phoneHash,
      ipHash: this.ipHash(input.clientIp),
      fingerprintHash: this.fingerprintHash(input.fingerprint),
    });
    const tag = `phone=${phoneHash.slice(0, 12)}`;
    if (!admission.ok) {
      this.logger.warn(`code request refused: ${admission.limit} ${tag}`);
      throw new OtpError('RATE_LIMITED');
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const now = new Date(this.now());
    await this.deps.db.transaction(async (tx) => {
      // One live code per number: a new request retires the earlier one.
      await tx.update(codes).set({ consumedAt: now }).where(and(eq(codes.phoneHash, phoneHash), isNull(codes.consumedAt)));
      await tx.insert(codes).values({
        phoneHash,
        codeHash: this.hmac('code', `${phoneHash}:${code}`),
        expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      });
    });
    let sent: SendResult;
    try {
      sent = await this.deps.provider.send(input.phone, code);
    } catch {
      sent = { ok: false, reason: 'unavailable' };
    }
    if (!sent.ok) {
      // Nobody received this code: it must not stay live.
      await this.deps.db.update(codes).set({ consumedAt: now }).where(and(eq(codes.phoneHash, phoneHash), isNull(codes.consumedAt)));
      this.logger.warn(`code not delivered ${tag}`);
      throw new OtpError('PROVIDER_UNAVAILABLE');
    }
    this.logger.log(`code sent ${tag}`);
  }

  /**
   * Uses up the live code for `phone`: true once for the right, unexpired, unused code; false otherwise. A wrong entry
   * counts against the live code, and the MAX_CODE_ATTEMPTS-th wrong entry retires it, so the right code is refused after.
   * The match and the count are one SQL statement, so concurrent guesses are counted in the order the database serialises
   * them. `executor` is required: pass a transaction to make the use of the code atomic with what it unlocks.
   */
  consume(phone: string, code: string, executor: Pick<NodePgDatabase, 'execute'>): Promise<boolean> {
    return this.enter(phone, code, executor, true);
  }

  /**
   * Like `consume`, but a right code is left unused: true when `code` is the live code for `phone`. A wrong entry counts
   * exactly as in `consume`. Run it in a transaction: the code row stays locked until the transaction ends, so a later
   * `consume` of the same code in it can not race another request. Used by registration when a PIN must be checked
   * between the code and its use (a wrong PIN must leave the code usable for the retry).
   */
  check(phone: string, code: string, executor: Pick<NodePgDatabase, 'execute'>): Promise<boolean> {
    return this.enter(phone, code, executor, false);
  }

  /** One UPDATE: a right code is used (or only locked, when `use` is false), a wrong one adds an attempt and the last attempt retires the code. */
  private async enter(phone: string, code: string, executor: Pick<NodePgDatabase, 'execute'>, use: boolean): Promise<boolean> {
    const phoneHash = this.hmac('phone', phone);
    const at = new Date(this.now()).toISOString();
    const match = sql`${codes.codeHash} = ${this.hmac('code', `${phoneHash}:${code}`)}`;
    const result = await executor.execute<{ matched: boolean }>(sql`
      update ${codes}
      set attempts = case when ${match} then attempts else attempts + 1 end,
          consumed_at = case
            when ${match} then ${use ? sql`${at}::timestamptz` : sql`null`}
            when attempts + 1 >= ${MAX_CODE_ATTEMPTS} then ${at}::timestamptz
            else null end
      where ${codes.phoneHash} = ${phoneHash} and ${codes.consumedAt} is null and ${codes.expiresAt} > ${at}::timestamptz
      returning ${match} as matched`);
    return result.rows[0]?.matched === true;
  }
}

/** SHA-256 hex of a value, for Valkey keys and log tags. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
