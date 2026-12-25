import type { Pool, PoolClient } from 'pg';
import type { Valkey } from '@wisetalk/server-kernel';
import {
  assertNonEmptyId,
  assertPayload,
  MAX_APPLICATION_PAYLOAD_BYTES,
  MAX_COMMIT_WELCOME_BYTES,
  MessagingError,
  type EnvelopeKindString,
} from '../messaging.errors';

/** Undelivered Envelopes expire after 30 days (Global constraints: Store-and-forward Mailbox). */
export const MAILBOX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Hard cap on live Envelopes queued per Device (Global constraints: Store-and-forward Mailbox). */
export const MAILBOX_CAP = 10_000;

const DEFAULT_FETCH_LIMIT = 100;
const MAX_FETCH_LIMIT = 500;
const MAX_ACK_IDS = 1_000;

export const mailboxChannel = (deviceId: string): string => `mailbox:${deviceId}`;

export interface MailboxServiceDeps {
  pool: Pool;
  valkey: Valkey;
  mailboxCap?: number;
  now?: () => number;
}

export interface EnqueueItem {
  deviceId: string;
  envelopeId: string;
  conversationId: string;
  senderDeviceId: string;
  kind: EnvelopeKindString;
  payload: Buffer;
}

export interface DeliveredNotification {
  deviceId: string;
  seq: number;
  envelopeId: string;
  conversationId: string;
  senderDeviceId: string;
  kind: EnvelopeKindString;
  payload: Buffer;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface SendEnvelopeInput {
  conversationId: string;
  senderDeviceId: string;
  envelopeId: string;
  kind: EnvelopeKindString;
  payload: Buffer;
  recipientDeviceIds?: string[];
}

export interface FetchMailboxInput {
  deviceId: string;
  limit?: number;
  afterSeq?: number;
}

export interface StoredEnvelope {
  seq: number;
  envelopeId: string;
  conversationId: string;
  senderDeviceId: string;
  kind: EnvelopeKindString;
  payload: Buffer;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface AckEnvelopesInput {
  deviceId: string;
  envelopeIds: string[];
}

export class MailboxService {
  private readonly pool: Pool;
  private readonly valkey: Valkey;
  private readonly mailboxCap: number;
  private readonly now: () => number;

  constructor(deps: MailboxServiceDeps) {
    this.pool = deps.pool;
    this.valkey = deps.valkey;
    this.mailboxCap = deps.mailboxCap ?? MAILBOX_CAP;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Inserts Envelopes into per-Device Mailboxes within an active Postgres transaction.
   * Enforces per-Device replay protection (`envelope_dedup` + `mailbox` uniqueness) and the 10,000-row cap.
   * Callers MUST call `publishNotifications()` after the transaction commits.
   */
  async enqueueInTx(client: PoolClient, items: EnqueueItem[], now: Date): Promise<DeliveredNotification[]> {
    if (items.length === 0) return [];
    const expiresAt = new Date(now.getTime() + MAILBOX_TTL_MS);

    // Lock target Devices in deterministic order to prevent deadlocks on multi-recipient fan-out.
    const sortedDevices = [...new Set(items.map((i) => i.deviceId))].sort();
    for (const deviceId of sortedDevices) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('mailbox:' || $1))`, [deviceId]);
    }

    const delivered: DeliveredNotification[] = [];
    for (const item of items) {
      const dedup = await client.query<{ envelope_id: string }>(
        `INSERT INTO messaging.envelope_dedup (device_id, envelope_id, expires_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (device_id, envelope_id) DO NOTHING
         RETURNING envelope_id`,
        [item.deviceId, item.envelopeId, expiresAt],
      );
      // Duplicate envelopeId for this deviceId: idempotent replay guard (do not duplicate row or notification).
      if (dedup.rows.length === 0) continue;

      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM messaging.mailbox WHERE device_id = $1 AND expires_at > $2`,
        [item.deviceId, now],
      );
      if ((countRes.rows[0]?.cnt ?? 0) >= this.mailboxCap) {
        throw new MessagingError('MAILBOX_FULL');
      }

      const inserted = await client.query<{ seq: string; created_at: Date; expires_at: Date }>(
        `INSERT INTO messaging.mailbox (device_id, envelope_id, conversation_id, sender_device_id, kind, payload, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (device_id, envelope_id) DO NOTHING
         RETURNING seq, created_at, expires_at`,
        [item.deviceId, item.envelopeId, item.conversationId, item.senderDeviceId, item.kind, item.payload, now, expiresAt],
      );
      const row = inserted.rows[0];
      if (row !== undefined) {
        delivered.push({
          deviceId: item.deviceId,
          seq: Number(row.seq),
          envelopeId: item.envelopeId,
          conversationId: item.conversationId,
          senderDeviceId: item.senderDeviceId,
          kind: item.kind,
          payload: item.payload,
          createdAtMs: row.created_at.getTime(),
          expiresAtMs: row.expires_at.getTime(),
        });
      }
    }
    return delivered;
  }

  /** Publishes post-commit notifications to Valkey `mailbox:<deviceId>` for `realtime` online delivery. */
  async publishNotifications(notifications: DeliveredNotification[]): Promise<void> {
    if (notifications.length === 0) return;
    await Promise.all(
      notifications.map((n) =>
        this.valkey.publish(
          mailboxChannel(n.deviceId),
          JSON.stringify({
            seq: n.seq,
            envelopeId: n.envelopeId,
            conversationId: n.conversationId,
            senderDeviceId: n.senderDeviceId,
            kind: n.kind,
            payload: n.payload.toString('base64'),
            createdAtMs: n.createdAtMs,
            expiresAtMs: n.expiresAtMs,
          }),
        ),
      ),
    );
  }

  async sendEnvelope(input: SendEnvelopeInput): Promise<{ envelopeId: string; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.senderDeviceId);
    assertNonEmptyId(input.envelopeId);
    if (input.kind !== 'application' && input.kind !== 'commit' && input.kind !== 'welcome') {
      throw new MessagingError('INVALID_REQUEST');
    }
    const maxBytes = input.kind === 'application' ? MAX_APPLICATION_PAYLOAD_BYTES : MAX_COMMIT_WELCOME_BYTES;
    assertPayload(input.payload, maxBytes);

    const now = new Date(this.now());
    const client = await this.pool.connect();
    let notifications: DeliveredNotification[] = [];
    try {
      await client.query('BEGIN');
      const conv = await client.query<{ conversation_id: string; kind: string }>(
        `SELECT conversation_id, kind FROM messaging.conversations WHERE conversation_id = $1`,
        [input.conversationId],
      );
      if (conv.rows.length === 0) throw new MessagingError('CONVERSATION_NOT_FOUND');
      if (conv.rows[0]!.kind === 'group' && input.kind !== 'application') {
        throw new MessagingError('USE_GROUPS_API');
      }

      const membersRes = await client.query<{ device_id: string }>(
        `SELECT device_id FROM messaging.conversation_members WHERE conversation_id = $1`,
        [input.conversationId],
      );
      const memberSet = new Set(membersRes.rows.map((r) => r.device_id));
      if (!memberSet.has(input.senderDeviceId)) throw new MessagingError('NOT_A_MEMBER');

      let recipients: string[];
      if (input.recipientDeviceIds !== undefined && input.recipientDeviceIds.length > 0) {
        const uniqueRecipients = [...new Set(input.recipientDeviceIds)];
        for (const r of uniqueRecipients) {
          assertNonEmptyId(r);
          if (!memberSet.has(r)) throw new MessagingError('INVALID_REQUEST');
        }
        recipients = uniqueRecipients;
      } else {
        recipients = [...memberSet].filter((d) => d !== input.senderDeviceId);
      }

      const items: EnqueueItem[] = recipients.map((deviceId) => ({
        deviceId,
        envelopeId: input.envelopeId,
        conversationId: input.conversationId,
        senderDeviceId: input.senderDeviceId,
        kind: input.kind,
        payload: input.payload,
      }));
      notifications = await this.enqueueInTx(client, items, now);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.publishNotifications(notifications);
    return { envelopeId: input.envelopeId, deliveredCount: notifications.length };
  }

  async fetchMailbox(input: FetchMailboxInput): Promise<{ envelopes: StoredEnvelope[]; hasMore: boolean }> {
    assertNonEmptyId(input.deviceId);
    const limit = Math.min(Math.max(input.limit ?? DEFAULT_FETCH_LIMIT, 1), MAX_FETCH_LIMIT);
    const afterSeq = input.afterSeq ?? 0;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new MessagingError('INVALID_REQUEST');

    const now = new Date(this.now());
    const { rows } = await this.pool.query<{
      seq: string;
      envelope_id: string;
      conversation_id: string;
      sender_device_id: string;
      kind: EnvelopeKindString;
      payload: Buffer;
      created_at: Date;
      expires_at: Date;
    }>(
      `SELECT seq, envelope_id, conversation_id, sender_device_id, kind, payload, created_at, expires_at
       FROM messaging.mailbox
       WHERE device_id = $1 AND expires_at > $2 AND seq > $3
       ORDER BY seq ASC
       LIMIT $4`,
      [input.deviceId, now, afterSeq, limit + 1],
    );

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    return {
      envelopes: slice.map((r) => ({
        seq: Number(r.seq),
        envelopeId: r.envelope_id,
        conversationId: r.conversation_id,
        senderDeviceId: r.sender_device_id,
        kind: r.kind,
        payload: Buffer.from(r.payload),
        createdAtMs: r.created_at.getTime(),
        expiresAtMs: r.expires_at.getTime(),
      })),
      hasMore,
    };
  }

  /** Hard-deletes acknowledged Envelopes for the Device immediately. */
  async ackEnvelopes(input: AckEnvelopesInput): Promise<{ deletedCount: number }> {
    assertNonEmptyId(input.deviceId);
    if (input.envelopeIds.length === 0) return { deletedCount: 0 };
    if (input.envelopeIds.length > MAX_ACK_IDS) throw new MessagingError('INVALID_REQUEST');
    for (const id of input.envelopeIds) assertNonEmptyId(id);

    const res = await this.pool.query(
      `DELETE FROM messaging.mailbox WHERE device_id = $1 AND envelope_id = ANY($2::text[])`,
      [input.deviceId, input.envelopeIds],
    );
    return { deletedCount: res.rowCount ?? 0 };
  }
}
