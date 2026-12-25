import { inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ContactsError } from '../contacts.errors';
import {
  OPRF_BLINDED_BYTES,
  OPRF_SERVER_KEY_BYTES,
  oprfEvaluate,
  oprfHashDirect,
  tokenPrefixHex,
} from '../oprf/oprf';
import { directory } from '../schema';
import type { AccountDevicesResolver } from './identity.client';
import type { OprfQuotaLimiter } from './quota';

export const MAX_BATCH_SIZE = 500;
const MAX_ACCOUNT_ID_LEN = 128;
const E164_PHONE = /^\+[1-9]\d{6,14}$/;
const HEX_PREFIX = /^[0-9a-f]{4}$/i;

export interface DirectoryServiceDeps {
  db: NodePgDatabase;
  serverKey: Uint8Array;
  quota: OprfQuotaLimiter;
  devicesResolver: AccountDevicesResolver;
  /** Injectable OPRF evaluator override (defaults to the WASM RFC 9497 evaluator). */
  evaluate?: (serverKey: Uint8Array, blinded: Uint8Array[]) => Promise<Uint8Array[]>;
  /** Injectable direct OPRF hash override (defaults to the WASM RFC 9497 evaluator). */
  hashDirect?: (serverKey: Uint8Array, input: string) => Promise<Uint8Array>;
}

export interface DirectoryMatchEntry {
  token: Buffer;
  accountId: string;
  deviceIds: string[];
}

function assertValidAccountId(accountId: unknown): asserts accountId is string {
  if (typeof accountId !== 'string' || accountId.length === 0 || accountId.length > MAX_ACCOUNT_ID_LEN) {
    throw new ContactsError('INVALID_REQUEST');
  }
}

export class DirectoryService {
  private readonly evaluateFn: (serverKey: Uint8Array, blinded: Uint8Array[]) => Promise<Uint8Array[]>;
  private readonly hashDirectFn: (serverKey: Uint8Array, input: string) => Promise<Uint8Array>;

  constructor(private readonly deps: DirectoryServiceDeps) {
    if (deps.serverKey.length !== OPRF_SERVER_KEY_BYTES) {
      throw new Error(`OPRF server key must be ${OPRF_SERVER_KEY_BYTES} bytes`);
    }
    this.evaluateFn = deps.evaluate ?? oprfEvaluate;
    this.hashDirectFn = deps.hashDirect ?? oprfHashDirect;
  }

  /**
   * Computes the OPRF token directly on the transient normalized E.164 phone number,
   * upserts `(account_id, token_prefix, token, updated_at)`, and discards `phone`.
   * Plaintext phone numbers are NEVER stored or logged.
   */
  async indexAccount(input: { accountId: string; phone: string }): Promise<void> {
    assertValidAccountId(input.accountId);
    if (typeof input.phone !== 'string' || !E164_PHONE.test(input.phone)) {
      throw new ContactsError('INVALID_REQUEST');
    }

    const tokenBytes = await this.hashDirectFn(this.deps.serverKey, input.phone);
    const tokenPrefix = tokenPrefixHex(tokenBytes);
    const tokenBuf = Buffer.from(tokenBytes);
    const now = new Date();

    await this.deps.db
      .insert(directory)
      .values({
        accountId: input.accountId,
        tokenPrefix,
        token: tokenBuf,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: directory.accountId,
        set: {
          tokenPrefix,
          token: tokenBuf,
          updatedAt: now,
        },
      });
  }

  /**
   * Enforces batch size <= 500 (`BATCH_TOO_LARGE`) and daily Valkey sliding-window quota
   * <= 2,000 elements/24h per `accountId` (`RATE_LIMITED`) BEFORE running OPRF evaluation.
   */
  async evaluateBlinded(input: { accountId: string; blindedElements: Uint8Array[] }): Promise<{ evaluatedElements: Uint8Array[] }> {
    assertValidAccountId(input.accountId);
    if (!Array.isArray(input.blindedElements)) {
      throw new ContactsError('INVALID_REQUEST');
    }
    if (input.blindedElements.length > MAX_BATCH_SIZE) {
      throw new ContactsError('BATCH_TOO_LARGE');
    }
    if (input.blindedElements.length === 0) {
      return { evaluatedElements: [] };
    }
    for (const el of input.blindedElements) {
      if (!(el instanceof Uint8Array) || el.length !== OPRF_BLINDED_BYTES) {
        throw new ContactsError('INVALID_REQUEST');
      }
    }

    const admitted = await this.deps.quota.admit(input.accountId, input.blindedElements.length);
    if (!admitted) {
      throw new ContactsError('RATE_LIMITED');
    }

    try {
      const evaluatedElements = await this.evaluateFn(this.deps.serverKey, input.blindedElements);
      return { evaluatedElements };
    } catch {
      throw new ContactsError('INVALID_REQUEST');
    }
  }

  /**
   * Returns all directory entries matching the requested 4-char lowercase hex token prefixes,
   * enriched with active Device IDs from `svc-identity`.
   */
  async lookupPrefixBuckets(input: { accountId: string; prefixes: string[] }): Promise<{ entries: DirectoryMatchEntry[] }> {
    assertValidAccountId(input.accountId);
    if (!Array.isArray(input.prefixes)) {
      throw new ContactsError('INVALID_REQUEST');
    }
    if (input.prefixes.length > MAX_BATCH_SIZE) {
      throw new ContactsError('BATCH_TOO_LARGE');
    }
    if (input.prefixes.length === 0) {
      return { entries: [] };
    }

    const normalized = new Set<string>();
    for (const prefix of input.prefixes) {
      if (typeof prefix !== 'string' || !HEX_PREFIX.test(prefix)) {
        throw new ContactsError('INVALID_REQUEST');
      }
      normalized.add(prefix.toLowerCase());
    }

    const rows = await this.deps.db
      .select({
        accountId: directory.accountId,
        token: directory.token,
      })
      .from(directory)
      .where(inArray(directory.tokenPrefix, [...normalized]));

    if (rows.length === 0) {
      return { entries: [] };
    }

    const devicesByAccount = await this.deps.devicesResolver.listAccountDevices(rows.map((r) => r.accountId));
    return {
      entries: rows.map((r) => ({
        token: r.token,
        accountId: r.accountId,
        deviceIds: devicesByAccount.get(r.accountId) ?? [],
      })),
    };
  }
}
