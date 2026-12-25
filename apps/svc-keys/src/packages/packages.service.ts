import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { ClaimLimiter } from './claim-limit';
import { expiryFor } from './expiry';
import { verifyEnvelope, type PublishEnvelope } from './verify-envelope';

export type KeysErrorCode = 'INVALID_ENVELOPE' | 'INVALID_SIGNATURE' | 'POOL_FULL' | 'NO_KEY_PACKAGE' | 'RATE_LIMITED';

export class KeysError extends Error {
  constructor(readonly code: KeysErrorCode) {
    super(code);
  }
}

/** One-time packages a Device may hold unclaimed (Global constraints: KeyPackages). */
export const POOL_SIZE = 100;
const MAX_DEVICE_ID = 128;
/** An MLS KeyPackage is a few hundred bytes; the cap only bounds what a caller can make us store. */
const MAX_PACKAGE_BYTES = 16 * 1024;

export interface PackagesServiceDeps {
  /** Pool of the svc_keys role. */
  pool: Pool;
  /** Per-target claim limit; omit for none. */
  limiter?: ClaimLimiter;
  /** Clock, injectable so tests can age packages. */
  now?: () => number;
}

export interface Claimed {
  package: Buffer;
  /** True when the pool was empty and the last-resort package was served. */
  lastResort: boolean;
}

const CLAIM_ATTEMPTS = 50;
const CLAIM_RETRY_MS = 5;

export interface Availability {
  available: number;
  hasLastResort: boolean;
}

const sha256hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export class PackagesService {
  private readonly pool: Pool;
  private readonly now: () => number;
  private readonly limiter: ClaimLimiter | undefined;

  constructor(deps: PackagesServiceDeps) {
    this.pool = deps.pool;
    this.now = deps.now ?? Date.now;
    this.limiter = deps.limiter;
  }

  /**
   * Verifies the envelope against the Device's registered identity key, then adds its one-time packages and replaces the
   * last-resort package, in one transaction serialized per Device. Packages are opaque bytes.
   */
  async publish(envelope: PublishEnvelope, identityPublicKey: Buffer): Promise<{ available: number }> {
    assertShape(envelope);
    if (!verifyEnvelope(envelope, identityPublicKey)) throw new KeysError('INVALID_SIGNATURE');
    const now = new Date(this.now());
    const expiresAt = expiryFor(now.getTime());
    return this.tx(async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtext($1))', [envelope.deviceId]);
      await this.purgeExpired(c, envelope.deviceId, now);
      const live = await liveCount(c, envelope.deviceId, now);
      if (live + envelope.packages.length > POOL_SIZE) throw new KeysError('POOL_FULL');
      // A package row (claimed or not) is never inserted twice: a replayed envelope cannot revive a used package.
      for (const p of envelope.packages) await insert(c, envelope.deviceId, 'one_time', p, expiresAt);
      await c.query(`delete from keys.key_packages where device_id = $1 and kind = 'last_resort'`, [envelope.deviceId]);
      await insert(c, envelope.deviceId, 'last_resort', envelope.lastResort, expiresAt);
      return { available: await liveCount(c, envelope.deviceId, now) };
    });
  }

  /**
   * Issues one one-time package, each at most once: `FOR UPDATE SKIP LOCKED` lets concurrent claims each take a different
   * row. Only when no live one-time package is left it serves the last-resort package, which stays.
   */
  async claim(deviceId: string): Promise<Claimed> {
    if (this.limiter !== undefined && !(await this.limiter.admit(deviceId))) throw new KeysError('RATE_LIMITED');
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      const now = new Date(this.now());
      const { rows } = await this.pool.query<{ package: Buffer }>(
        `update keys.key_packages kp set claimed_at = $2
         from (select id from keys.key_packages
               where device_id = $1 and kind = 'one_time' and claimed_at is null and expires_at > $2
               order by id limit 1 for update skip locked) c
         where kp.id = c.id returning kp.package`,
        [deviceId, now],
      );
      if (rows[0] !== undefined) return { package: rows[0].package, lastResort: false };
      // Rows that are live but locked by a concurrent claim are not an empty pool: wait for that claim to settle.
      if ((await liveCount(this.pool, deviceId, now)) > 0) {
        await new Promise((r) => setTimeout(r, CLAIM_RETRY_MS));
        continue;
      }
      const last = await this.pool.query<{ package: Buffer }>(
        `select package from keys.key_packages where device_id = $1 and kind = 'last_resort' and expires_at > $2`,
        [deviceId, now],
      );
      if (last.rows[0] !== undefined) return { package: last.rows[0].package, lastResort: true };
      await this.tx((c) => this.purgeExpired(c, deviceId, now));
      throw new KeysError('NO_KEY_PACKAGE');
    }
    throw new KeysError('NO_KEY_PACKAGE');
  }

  async count(deviceId: string): Promise<Availability> {
    const now = new Date(this.now());
    const available = await liveCount(this.pool, deviceId, now);
    const { rows } = await this.pool.query(
      `select 1 from keys.key_packages where device_id = $1 and kind = 'last_resort' and expires_at > $2`,
      [deviceId, now],
    );
    return { available, hasLastResort: rows.length > 0 };
  }

  /** Expired packages are deleted when unclaimed; claimed rows stay as replay tombstones. */
  private async purgeExpired(c: PoolClient, deviceId: string, now: Date): Promise<void> {
    await c.query(`delete from keys.key_packages where device_id = $1 and expires_at <= $2 and claimed_at is null`, [deviceId, now]);
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const out = await fn(c);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }
}

function assertShape(e: PublishEnvelope): void {
  const ok =
    e.deviceId.length > 0 &&
    e.deviceId.length <= MAX_DEVICE_ID &&
    e.packages.length <= POOL_SIZE &&
    e.packages.every((p) => p.length > 0 && p.length <= MAX_PACKAGE_BYTES) &&
    e.lastResort.length > 0 &&
    e.lastResort.length <= MAX_PACKAGE_BYTES;
  if (!ok) throw new KeysError('INVALID_ENVELOPE');
}

async function liveCount(q: Pick<Pool, 'query'>, deviceId: string, now: Date): Promise<number> {
  const { rows } = await q.query<{ n: string }>(
    `select count(*) as n from keys.key_packages where device_id = $1 and kind = 'one_time' and claimed_at is null and expires_at > $2`,
    [deviceId, now],
  );
  return Number(rows[0]!.n);
}

async function insert(c: PoolClient, deviceId: string, kind: 'one_time' | 'last_resort', pkg: Buffer, expiresAt: Date): Promise<void> {
  await c.query(
    `insert into keys.key_packages (device_id, kind, digest, package, expires_at) values ($1, $2, $3, $4, $5)
     on conflict (device_id, digest) do nothing`,
    [deviceId, kind, sha256hex(pkg), pkg, expiresAt],
  );
}
