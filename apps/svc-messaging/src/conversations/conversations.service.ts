import type { Pool, PoolClient } from 'pg';
import {
  assertNonEmptyId,
  assertPayload,
  MAX_COMMIT_WELCOME_BYTES,
  MAX_MEMBERS_PER_CALL,
  MessagingError,
  type ConversationKindString,
} from '../messaging.errors';
import { MAILBOX_TTL_MS, type DeliveredNotification, type EnqueueItem, type MailboxService } from '../mailbox/mailbox.service';

export interface ConversationsServiceDeps {
  pool: Pool;
  mailbox: MailboxService;
  now?: () => number;
}

export interface MemberInput {
  deviceId: string;
  accountId: string;
}

export interface TargetedEnvelopeInput {
  envelopeId: string;
  recipientDeviceId: string;
  payload: Buffer;
}

export interface CreateConversationInput {
  conversationId: string;
  creatorAccountId: string;
  creatorDeviceId: string;
  members: MemberInput[];
  welcomes: TargetedEnvelopeInput[];
  /** Conversation kind: defaults to `'dm'` for M4 1:1 compatibility. */
  kind?: ConversationKindString;
  /** Initial MLS epoch: defaults to `0` for M4 1:1 compatibility (`1` for Groups with initial members). */
  initialEpoch?: number;
}

export interface SubmitCommitInput {
  conversationId: string;
  senderDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  welcomes: TargetedEnvelopeInput[];
  addMembers: MemberInput[];
  removeDeviceIds: string[];
  /** Internal caller service identity; `'svc-groups'` is required for `kind = 'group'` commits. */
  callerService?: string;
  /** SHA-256 of the request as the caller authorised it. When set, a repeat gets the first result. */
  requestDigest?: Buffer;
}

export interface AcceptedCommitKey {
  conversationId: string;
  senderDeviceId: string;
  envelopeId: string;
  requestDigest: Buffer;
}

export interface AcceptedCommitResult {
  epoch: number;
  /** Member Devices now, which may differ from those right after the commit. */
  members: MemberInput[];
  /** Those of `members` that joined after the commit. */
  joinedLaterDeviceIds: string[];
}

function assertDigest(digest: Buffer): void {
  if (digest.length !== 32) throw new MessagingError('INVALID_REQUEST');
}

async function selectAcceptedCommit(
  queryable: Pick<PoolClient, 'query'>,
  key: AcceptedCommitKey,
): Promise<{ epoch: number; createdAt: Date } | undefined> {
  const { rows } = await queryable.query<{ result_epoch: string; created_at: Date }>(
    `SELECT result_epoch, created_at
     FROM messaging.accepted_commits
     WHERE conversation_id = $1 AND sender_device_id = $2 AND envelope_id = $3 AND request_digest = $4`,
    [key.conversationId, key.senderDeviceId, key.envelopeId, key.requestDigest],
  );
  const row = rows[0];
  return row === undefined ? undefined : { epoch: Number(row.result_epoch), createdAt: row.created_at };
}

export interface PeerDeviceResult {
  accountId: string;
  deviceId: string;
}

export class ConversationsService {
  private readonly pool: Pool;
  private readonly mailbox: MailboxService;
  private readonly now: () => number;

  constructor(deps: ConversationsServiceDeps) {
    this.pool = deps.pool;
    this.mailbox = deps.mailbox;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Registers an opaque Conversation at `initialEpoch` (default 0) with `kind` (`dm` default, or `group`),
   * its member Devices, and optional Welcome envelopes.
   * No Account-pair uniqueness is enforced: concurrent 1:1 starts both succeed and reconcile client-side.
   */
  async createConversation(input: CreateConversationInput): Promise<{ conversationId: string; epoch: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.creatorAccountId);
    assertNonEmptyId(input.creatorDeviceId);
    const kind: ConversationKindString = input.kind ?? 'dm';
    if (kind !== 'dm' && kind !== 'group') {
      throw new MessagingError('INVALID_REQUEST');
    }
    const initialEpoch = input.initialEpoch ?? 0;
    if (!Number.isSafeInteger(initialEpoch) || initialEpoch < 0) {
      throw new MessagingError('INVALID_REQUEST');
    }
    if (input.members.length > MAX_MEMBERS_PER_CALL || input.welcomes.length > MAX_MEMBERS_PER_CALL) {
      throw new MessagingError('INVALID_REQUEST');
    }

    const memberMap = new Map<string, string>();
    memberMap.set(input.creatorDeviceId, input.creatorAccountId);
    for (const m of input.members) {
      assertNonEmptyId(m.deviceId);
      assertNonEmptyId(m.accountId);
      memberMap.set(m.deviceId, m.accountId);
    }

    for (const w of input.welcomes) {
      assertNonEmptyId(w.envelopeId);
      assertNonEmptyId(w.recipientDeviceId);
      assertPayload(w.payload, MAX_COMMIT_WELCOME_BYTES);
      if (!memberMap.has(w.recipientDeviceId)) throw new MessagingError('INVALID_REQUEST');
    }

    const now = new Date(this.now());
    const client = await this.pool.connect();
    let notifications: DeliveredNotification[] = [];
    try {
      await client.query('BEGIN');
      const inserted = await client.query<{ conversation_id: string }>(
        `INSERT INTO messaging.conversations (conversation_id, kind, epoch, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (conversation_id) DO NOTHING
         RETURNING conversation_id`,
        [input.conversationId, kind, initialEpoch, now],
      );
      if (inserted.rows.length === 0) throw new MessagingError('CONVERSATION_EXISTS');

      for (const [deviceId, accountId] of memberMap.entries()) {
        await client.query(
          `INSERT INTO messaging.conversation_members (conversation_id, device_id, account_id, joined_at)
           VALUES ($1, $2, $3, $4)`,
          [input.conversationId, deviceId, accountId, now],
        );
      }

      if (input.welcomes.length > 0) {
        const items: EnqueueItem[] = input.welcomes.map((w) => ({
          deviceId: w.recipientDeviceId,
          envelopeId: w.envelopeId,
          conversationId: input.conversationId,
          senderDeviceId: input.creatorDeviceId,
          kind: 'welcome',
          payload: w.payload,
        }));
        notifications = await this.mailbox.enqueueInTx(client, items, now);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.mailbox.publishNotifications(notifications);
    return { conversationId: input.conversationId, epoch: initialEpoch };
  }

  /**
   * Serializes MLS Commits per Conversation using `SELECT ... FOR UPDATE` on `(conversation_id, expected_epoch)`.
   * Stale `expectedEpoch` throws `EPOCH_CONFLICT` without mutating epoch or writing Mailbox rows.
   * For `kind = 'group'` Conversations, rejects non-`svc-groups` callers with `USE_GROUPS_API`.
   * A repeat of an accepted commit with the same `requestDigest` gets the first result again.
   */
  async submitCommit(input: SubmitCommitInput): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.senderDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    if (!Number.isSafeInteger(input.expectedEpoch) || input.expectedEpoch < 0) {
      throw new MessagingError('INVALID_REQUEST');
    }
    if (
      input.welcomes.length > MAX_MEMBERS_PER_CALL ||
      input.addMembers.length > MAX_MEMBERS_PER_CALL ||
      input.removeDeviceIds.length > MAX_MEMBERS_PER_CALL
    ) {
      throw new MessagingError('INVALID_REQUEST');
    }
    for (const m of input.addMembers) {
      assertNonEmptyId(m.deviceId);
      assertNonEmptyId(m.accountId);
    }
    for (const r of input.removeDeviceIds) assertNonEmptyId(r);
    const { requestDigest } = input;
    if (requestDigest !== undefined) assertDigest(requestDigest);
    for (const w of input.welcomes) {
      assertNonEmptyId(w.envelopeId);
      assertNonEmptyId(w.recipientDeviceId);
      assertPayload(w.payload, MAX_COMMIT_WELCOME_BYTES);
    }

    const now = new Date(this.now());
    const client = await this.pool.connect();
    let nextEpoch = 0;
    let notifications: DeliveredNotification[] = [];
    try {
      await client.query('BEGIN');
      const conv = await client.query<{ epoch: string; kind: ConversationKindString }>(
        `SELECT epoch, kind FROM messaging.conversations WHERE conversation_id = $1 FOR UPDATE`,
        [input.conversationId],
      );
      if (conv.rows.length === 0) throw new MessagingError('CONVERSATION_NOT_FOUND');

      const convKind = conv.rows[0]!.kind;
      if (convKind === 'group' && input.callerService !== 'svc-groups') {
        throw new MessagingError('USE_GROUPS_API');
      }

      // Before the membership check: the commit may have removed its own sender.
      if (requestDigest !== undefined) {
        const accepted = await selectAcceptedCommit(client, { ...input, requestDigest });
        if (accepted !== undefined) {
          await client.query('COMMIT');
          return { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 };
        }
      }

      const existingMembersRes = await client.query<{ device_id: string }>(
        `SELECT device_id FROM messaging.conversation_members WHERE conversation_id = $1`,
        [input.conversationId],
      );
      const existingSet = new Set(existingMembersRes.rows.map((r) => r.device_id));
      const isAuthorizedExternalJoiner =
        convKind === 'group' &&
        input.callerService === 'svc-groups' &&
        input.addMembers.some((m) => m.deviceId === input.senderDeviceId);
      if (!existingSet.has(input.senderDeviceId) && !isAuthorizedExternalJoiner) {
        throw new MessagingError('NOT_A_MEMBER');
      }

      const currentEpoch = Number(conv.rows[0]!.epoch);
      if (currentEpoch !== input.expectedEpoch) throw new MessagingError('EPOCH_CONFLICT');

      nextEpoch = currentEpoch + 1;
      await client.query(`UPDATE messaging.conversations SET epoch = $2 WHERE conversation_id = $1`, [input.conversationId, nextEpoch]);

      for (const m of input.addMembers) {
        await client.query(
          `INSERT INTO messaging.conversation_members (conversation_id, device_id, account_id, joined_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (conversation_id, device_id) DO NOTHING`,
          [input.conversationId, m.deviceId, m.accountId, now],
        );
      }
      if (input.removeDeviceIds.length > 0) {
        await client.query(
          `DELETE FROM messaging.conversation_members WHERE conversation_id = $1 AND device_id = ANY($2::text[])`,
          [input.conversationId, input.removeDeviceIds],
        );
      }

      const updatedMembersRes = await client.query<{ device_id: string }>(
        `SELECT device_id FROM messaging.conversation_members WHERE conversation_id = $1`,
        [input.conversationId],
      );
      const updatedSet = new Set(updatedMembersRes.rows.map((r) => r.device_id));
      for (const w of input.welcomes) {
        if (!updatedSet.has(w.recipientDeviceId)) throw new MessagingError('INVALID_REQUEST');
      }

      const items: EnqueueItem[] = [];
      // Existing members (other than sender) receive the Commit.
      for (const deviceId of existingSet) {
        if (deviceId === input.senderDeviceId) continue;
        items.push({
          deviceId,
          envelopeId: input.envelopeId,
          conversationId: input.conversationId,
          senderDeviceId: input.senderDeviceId,
          kind: 'commit',
          payload: input.commitPayload,
        });
      }
      // Targeted Welcome envelopes (e.g. for newly added devices).
      for (const w of input.welcomes) {
        items.push({
          deviceId: w.recipientDeviceId,
          envelopeId: w.envelopeId,
          conversationId: input.conversationId,
          senderDeviceId: input.senderDeviceId,
          kind: 'welcome',
          payload: w.payload,
        });
      }

      notifications = await this.mailbox.enqueueInTx(client, items, now);
      if (requestDigest !== undefined) {
        await client.query(
          `INSERT INTO messaging.accepted_commits
             (conversation_id, sender_device_id, envelope_id, request_digest, result_epoch, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (conversation_id, sender_device_id, envelope_id) DO NOTHING`,
          [
            input.conversationId,
            input.senderDeviceId,
            input.envelopeId,
            requestDigest,
            nextEpoch,
            now,
            new Date(now.getTime() + MAILBOX_TTL_MS),
          ],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.mailbox.publishNotifications(notifications);
    return { conversationId: input.conversationId, epoch: nextEpoch, deliveredCount: notifications.length };
  }

  /** Finds a commit accepted for exactly this request, with the members the Conversation has now. */
  async findAcceptedCommit(key: AcceptedCommitKey): Promise<AcceptedCommitResult | undefined> {
    assertNonEmptyId(key.conversationId);
    assertNonEmptyId(key.senderDeviceId);
    assertNonEmptyId(key.envelopeId);
    assertDigest(key.requestDigest);
    const accepted = await selectAcceptedCommit(this.pool, key);
    if (accepted === undefined) return undefined;
    const { rows } = await this.pool.query<{ device_id: string; account_id: string; joined_at: Date }>(
      `SELECT device_id, account_id, joined_at
       FROM messaging.conversation_members
       WHERE conversation_id = $1
       ORDER BY account_id ASC, device_id ASC`,
      [key.conversationId],
    );
    return {
      epoch: accepted.epoch,
      members: rows.map((r) => ({ deviceId: r.device_id, accountId: r.account_id })),
      joinedLaterDeviceIds: rows.filter((r) => r.joined_at > accepted.createdAt).map((r) => r.device_id),
    };
  }

  /** Returns peer Accounts and Devices sharing at least one Conversation with `accountId` (for `realtime` presence authorization). */
  async listConversationPeers(accountId: string): Promise<{ peerAccountIds: string[]; peerDevices: PeerDeviceResult[] }> {
    assertNonEmptyId(accountId);
    const { rows } = await this.pool.query<{ account_id: string; device_id: string }>(
      `SELECT DISTINCT other.account_id, other.device_id
       FROM messaging.conversation_members self
       JOIN messaging.conversation_members other
         ON other.conversation_id = self.conversation_id
       WHERE self.account_id = $1
         AND other.account_id <> $1
       ORDER BY other.account_id ASC, other.device_id ASC`,
      [accountId],
    );
    const peerAccountIds = [...new Set(rows.map((r) => r.account_id))];
    const peerDevices = rows.map((r) => ({ accountId: r.account_id, deviceId: r.device_id }));
    return { peerAccountIds, peerDevices };
  }

  /** Checks whether `deviceId` is currently a member of `conversationId`. */
  async checkMembership(conversationId: string, deviceId: string): Promise<boolean> {
    assertNonEmptyId(conversationId);
    assertNonEmptyId(deviceId);
    const { rows } = await this.pool.query<{ found: number }>(
      `SELECT 1 AS found
       FROM messaging.conversation_members
       WHERE conversation_id = $1 AND device_id = $2
       LIMIT 1`,
      [conversationId, deviceId],
    );
    return rows.length > 0;
  }

  /**
   * Verifies `requesterDeviceId` is a member of `conversationId` (throwing `NOT_A_MEMBER`
   * otherwise) and returns all current member `(deviceId, accountId)` pairs along with
   * the conversation `kind` and `currentEpoch`.
   */
  async listConversationMembers(
    conversationId: string,
    requesterDeviceId: string,
  ): Promise<{ members: MemberInput[]; kind: ConversationKindString; currentEpoch: number }> {
    assertNonEmptyId(conversationId);
    assertNonEmptyId(requesterDeviceId);
    const [convRes, memberRes] = await Promise.all([
      this.pool.query<{ kind: ConversationKindString; epoch: string | number }>(
        `SELECT kind, epoch
         FROM messaging.conversations
         WHERE conversation_id = $1`,
        [conversationId],
      ),
      this.pool.query<{ device_id: string; account_id: string }>(
        `SELECT device_id, account_id
         FROM messaging.conversation_members
         WHERE conversation_id = $1
         ORDER BY account_id ASC, device_id ASC`,
        [conversationId],
      ),
    ]);
    if (convRes.rows.length === 0 || !memberRes.rows.some((r) => r.device_id === requesterDeviceId)) {
      throw new MessagingError('NOT_A_MEMBER');
    }
    const conv = convRes.rows[0]!;
    return {
      members: memberRes.rows.map((r) => ({ deviceId: r.device_id, accountId: r.account_id })),
      kind: conv.kind,
      currentEpoch: Number(conv.epoch),
    };
  }
}
