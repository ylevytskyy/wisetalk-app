import { and, desc, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { devices, notices, refreshTokens, type NoticeOutcome } from '../schema';
import { SessionError } from '../session/session.service';
import { hashRefreshToken } from '../session/tokens';

/** The database or one of its transactions. */
export type NoticesExecutor = Pick<NodePgDatabase, 'select' | 'insert'>;

export interface NoticeView {
  id: string;
  outcome: NoticeOutcome;
  /** Unix seconds. */
  createdAt: number;
}

/** Slot 0 is the Primary Device (see `devices` in schema.ts). */
const PRIMARY_SLOT = 0;
const LIST_LIMIT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stores a Notice for the Account's Primary Device as it is now. Call it inside the registration transaction, before the
 * attempt revokes anything, so the Device told is the old Primary. No live Primary (it was revoked on its own): nobody to
 * tell, nothing is stored.
 */
export async function recordNotice(tx: NoticesExecutor, accountId: string, outcome: NoticeOutcome): Promise<void> {
  const [primary] = await tx
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.accountId, accountId), eq(devices.slot, PRIMARY_SLOT), isNull(devices.revokedAt)));
  if (primary === undefined) return;
  await tx.insert(notices).values({ accountId, deviceId: primary.id, outcome });
}

export interface NoticesServiceDeps {
  db: NodePgDatabase;
  now?: () => number;
}

export class NoticesService {
  private readonly now: () => number;

  constructor(private readonly deps: NoticesServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * The one read left to a Device revoked by a completed re-registration (R-01, ADR 0009). Its access token has long expired
   * and its refresh token is dead, yet the Notice is the warning the old Primary is owed, so its LAST refresh token (live
   * when the Device was revoked: not rotated, not expired) is accepted here, once, for reading Notices and nothing else. The
   * token is spent by the read. INVALID_REFRESH, the same answer as for a dead token, when the token is unknown, expired, already
   * rotated or spent, or when its Device is live, or was revoked without a REGISTRATION_COMPLETED Notice addressed to it (RevokeDevice,
   * a Linked Device).
   */
  async readFinal(refreshToken: string): Promise<NoticeView[]> {
    if (typeof refreshToken !== 'string' || refreshToken === '') throw new SessionError('INVALID_REFRESH');
    const hash = hashRefreshToken(refreshToken);
    const result = await this.deps.db.transaction(async (tx): Promise<NoticeView[] | undefined> => {
      // Row lock on the token: simultaneous reads queue, and the guarded update below lets exactly one spend it.
      const [row] = await tx.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, hash)).for('update');
      if (row === undefined || row.rotatedAt !== null || row.expiresAt.getTime() <= this.now()) return undefined;
      const [device] = await tx.select({ accountId: devices.accountId, revokedAt: devices.revokedAt }).from(devices).where(eq(devices.id, row.deviceId));
      if (device === undefined || device.revokedAt === null) return undefined;
      const [completed] = await tx
        .select({ id: notices.id })
        .from(notices)
        .where(and(eq(notices.deviceId, row.deviceId), eq(notices.outcome, 'REGISTRATION_COMPLETED')))
        .limit(1);
      if (completed === undefined) return undefined;
      const spent = await tx.update(refreshTokens).set({ rotatedAt: new Date(this.now()) }).where(and(eq(refreshTokens.id, row.id), isNull(refreshTokens.rotatedAt))).returning({ id: refreshTokens.id });
      if (spent.length === 0) return undefined;
      return this.listWith(tx, device.accountId, row.deviceId);
    });
    if (result === undefined) throw new SessionError('INVALID_REFRESH');
    return result;
  }

  /**
   * The Notices addressed to `deviceId` of `accountId`, newest first. The Account is part of the match, so a Device can
   * never read another Account's Notices; and a Device other than the one told (a Linked Device, the new Primary) sees none.
   * A Device that was revoked by the very registration it is told about still reads it while its access token lives.
   */
  async list(accountId: string, deviceId: string): Promise<NoticeView[]> {
    return this.listWith(this.deps.db, accountId, deviceId);
  }

  private async listWith(db: Pick<NodePgDatabase, 'select'>, accountId: string, deviceId: string): Promise<NoticeView[]> {
    if (!UUID.test(accountId) || !UUID.test(deviceId)) return [];
    const rows = await db
      .select({ id: notices.id, outcome: notices.outcome, createdAt: notices.createdAt })
      .from(notices)
      .where(and(eq(notices.accountId, accountId), eq(notices.deviceId, deviceId)))
      .orderBy(desc(notices.createdAt), desc(notices.id))
      .limit(LIST_LIMIT);
    return rows.map((r) => ({ id: r.id, outcome: r.outcome as NoticeOutcome, createdAt: Math.floor(r.createdAt.getTime() / 1000) }));
  }
}
