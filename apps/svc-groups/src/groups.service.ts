import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  assertNonEmptyId,
  assertPayload,
  GroupsError,
  MAX_COMMIT_WELCOME_BYTES,
  MAX_GROUP_ACCOUNTS,
  INVITE_RESERVATION_TTL_MS,
  MAX_GROUP_DEVICES,
  MAX_GROUP_INFO_BYTES,
  MAX_METADATA_BYTES,
  type GroupRoleString,
} from './groups.errors';
import type { GroupsCallsGateway } from './calls.client';
import type { GroupsIdentityGateway, IdentityDeviceInfo } from './identity.client';
import {
  isDefiniteRefusal,
  type AcceptedGroupCommit,
  type GroupsMessagingGateway,
  type MessagingDeviceInput,
  type MessagingTargetedEnvelopeInput,
} from './messaging.client';

export interface GroupsServiceDeps {
  pool: Pool;
  messaging: GroupsMessagingGateway;
  identity: GroupsIdentityGateway;
  calls?: GroupsCallsGateway;
  now?: () => number;
}

export interface GroupMemberResult {
  accountId: string;
  role: GroupRoleString;
  joinedAtMs: number;
  devices: IdentityDeviceInfo[];
}

export interface GroupInviteResult {
  inviteId: string;
  createdByAccountId: string;
  createdAtMs: number;
  expiresAtMs: number;
  maxUses: number;
  useCount: number;
  revokedAtMs: number;
}

export interface GroupDetailsResult {
  conversationId: string;
  epoch: number;
  metaVersion: number;
  encryptedMetadata: Buffer;
  groupInfo: Buffer;
  members: GroupMemberResult[];
  activeInvites: GroupInviteResult[];
  closed: boolean;
  createdAtMs: number;
}

export interface GroupSummaryResult {
  conversationId: string;
  epoch: number;
  metaVersion: number;
  encryptedMetadata: Buffer;
  memberCount: number;
  myRole: GroupRoleString;
  closed: boolean;
  createdAtMs: number;
}

export interface CreateGroupInput {
  conversationId: string;
  creatorAccountId: string;
  creatorDeviceId: string;
  initialEpoch: number;
  members: MessagingDeviceInput[];
  welcomes: MessagingTargetedEnvelopeInput[];
  encryptedMetadata: Buffer;
  groupInfo: Buffer;
}

export interface AddMembersInput {
  conversationId: string;
  actorAccountId: string;
  actorDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  welcomes: MessagingTargetedEnvelopeInput[];
  addMembers: MessagingDeviceInput[];
  groupInfo: Buffer;
}

export interface RemoveMemberInput {
  conversationId: string;
  actorAccountId: string;
  actorDeviceId: string;
  targetAccountId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  removeDeviceIds: string[];
  groupInfo: Buffer;
}

export interface LeaveGroupInput {
  conversationId: string;
  actorAccountId: string;
  actorDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  removeDeviceIds: string[];
  groupInfo: Buffer;
}

export interface UpdateMemberRoleInput {
  conversationId: string;
  actorAccountId: string;
  targetAccountId: string;
  role: GroupRoleString;
}

export interface UpdateGroupMetadataInput {
  conversationId: string;
  actorAccountId: string;
  expectedMetaVersion: number;
  encryptedMetadata: Buffer;
}

export interface SubmitGroupCommitInput {
  conversationId: string;
  actorAccountId: string;
  actorDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  groupInfo: Buffer;
}

export interface CreateInviteLinkInput {
  conversationId: string;
  actorAccountId: string;
  expiresAtMs: number;
  maxUses: number;
}

export interface RevokeInviteLinkInput {
  conversationId: string;
  actorAccountId: string;
  inviteId: string;
}

export interface PreviewInviteLinkInput {
  token: string;
  requesterAccountId: string;
}

export interface PreviewInviteLinkResult {
  conversationId: string;
  encryptedMetadata: Buffer;
  metaVersion: number;
  memberCount: number;
  groupInfo: Buffer;
  currentEpoch: number;
  alreadyMember: boolean;
}

export interface JoinByInviteLinkInput {
  token: string;
  joinerAccountId: string;
  joinerDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: Buffer;
  groupInfo: Buffer;
}

interface GroupRow {
  conversation_id: string;
  encrypted_metadata: Buffer;
  meta_version: number;
  current_epoch: string;
  group_info: Buffer;
  closed_at: Date | null;
  created_at: Date;
}

interface MemberRow {
  account_id: string;
  role: GroupRoleString;
  joined_at: Date;
}

interface InviteRow {
  id: string;
  conversation_id: string;
  created_by_account_id: string;
  expires_at: Date | null;
  max_uses: number | null;
  use_count: number;
  revoked_at: Date | null;
  created_at: Date;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Replaces every Buffer with its SHA-256 and orders object keys, so that equal requests serialise equally. */
function canonical(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return createHash('sha256').update(value).digest('hex');
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]);
  }
  return value;
}

/** Names one group change: the operation, who asked for it, and everything they asked for. */
function digestRequest(operation: string, input: object): Buffer {
  return createHash('sha256').update(JSON.stringify([operation, canonical(input)])).digest();
}

/** True when the account joined again after the accepted change that took it out of the group. */
function hasReturned(accepted: AcceptedGroupCommit | undefined, accountId: string): boolean {
  return accepted?.members.some((m) => m.accountId === accountId && accepted.joinedLaterDeviceIds.includes(m.deviceId)) ?? false;
}

/** False when the account left again after the accepted change that brought it into the group. */
function isStillMember(accepted: AcceptedGroupCommit | undefined, accountId: string): boolean {
  return accepted === undefined || accepted.members.some((m) => m.accountId === accountId);
}

function assertSafeNonNegativeInt(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new GroupsError('INVALID_REQUEST');
  }
}

function validateDeviceInputs(items: MessagingDeviceInput[]): void {
  for (const item of items) {
    assertNonEmptyId(item.deviceId);
    assertNonEmptyId(item.accountId);
  }
}

function validateWelcomes(welcomes: MessagingTargetedEnvelopeInput[]): MessagingTargetedEnvelopeInput[] {
  return welcomes.map((w) => {
    assertNonEmptyId(w.envelopeId);
    assertNonEmptyId(w.recipientDeviceId);
    return {
      envelopeId: w.envelopeId,
      recipientDeviceId: w.recipientDeviceId,
      payload: assertPayload(w.payload, MAX_COMMIT_WELCOME_BYTES),
    };
  });
}

function assertInviteActive(invite: InviteRow, groupClosed: boolean, nowMs: number): void {
  if (groupClosed) throw new GroupsError('GROUP_CLOSED');
  if (invite.revoked_at !== null) throw new GroupsError('INVITE_REVOKED');
  if (invite.expires_at !== null && invite.expires_at.getTime() <= nowMs) throw new GroupsError('INVITE_EXPIRED');
  if (invite.max_uses !== null && invite.use_count >= invite.max_uses) throw new GroupsError('INVITE_EXHAUSTED');
}

export class GroupsService {
  private readonly pool: Pool;
  private readonly messaging: GroupsMessagingGateway;
  private readonly identity: GroupsIdentityGateway;
  private readonly calls: GroupsCallsGateway | undefined;
  private readonly now: () => number;

  constructor(deps: GroupsServiceDeps) {
    this.pool = deps.pool;
    this.messaging = deps.messaging;
    this.identity = deps.identity;
    this.calls = deps.calls;
    this.now = deps.now ?? Date.now;
  }

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Finds the epoch of a change this service already recorded for exactly this request. Another request may carry
   * the same envelope id: every member sees it. Rows from before the digest was kept have an empty one.
   */
  private async findRecorded(
    envelopeId: string,
    conversationId: string,
    requestDigest: Buffer,
    db: Pool | PoolClient = this.pool,
  ): Promise<number | undefined> {
    const { rows } = await db.query<{ result_epoch: string }>(
      `SELECT result_epoch FROM groups.commit_idempotency
       WHERE envelope_id = $1 AND conversation_id = $2 AND request_digest IN ($3, ''::bytea)
       ORDER BY length(request_digest) DESC
       LIMIT 1`,
      [envelopeId, conversationId, requestDigest],
    );
    return rows.length === 0 ? undefined : Number(rows[0]!.result_epoch);
  }

  /**
   * Finds a change svc-messaging accepted but this service did not record, because the step after it failed.
   * The digest covers the whole request, and svc-messaging accepts commits only after the checks below passed,
   * so a match needs no second check: only the record is missing. Any other request takes the normal path.
   */
  private findUnrecorded(
    conversationId: string,
    senderDeviceId: string,
    envelopeId: string,
    requestDigest: Buffer,
  ): Promise<AcceptedGroupCommit | undefined> {
    return this.messaging.findAcceptedCommit({ conversationId, senderDeviceId, envelopeId, requestDigest });
  }

  /**
   * Locks the group and marks this request as recorded. Returns false when it already was: the caller must then
   * change nothing. The lock comes first, or two changes of one group could deadlock on its row.
   */
  private async markRecorded(
    client: PoolClient,
    envelopeId: string,
    requestDigest: Buffer,
    conversationId: string,
    epoch: number,
    now: Date,
  ): Promise<boolean> {
    await client.query(`SELECT conversation_id FROM groups.groups WHERE conversation_id = $1 FOR UPDATE`, [conversationId]);
    const res = await client.query(
      `INSERT INTO groups.commit_idempotency (envelope_id, request_digest, conversation_id, result_epoch, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (envelope_id, request_digest) DO NOTHING`,
      [envelopeId, requestDigest, conversationId, epoch, now],
    );
    return res.rowCount === 1;
  }

  private async loadGroupAndActorRole(
    queryable: Pick<Pool, 'query'>,
    conversationId: string,
    actorAccountId: string,
    opts?: { forUpdate?: boolean; allowClosed?: boolean },
  ): Promise<{ group: GroupRow; role: GroupRoleString }> {
    const lock = opts?.forUpdate === true ? ' FOR UPDATE' : '';
    const groupRes = await queryable.query<GroupRow>(
      `SELECT conversation_id, encrypted_metadata, meta_version, current_epoch, group_info, closed_at, created_at
       FROM groups.groups
       WHERE conversation_id = $1${lock}`,
      [conversationId],
    );
    if (groupRes.rows.length === 0) throw new GroupsError('GROUP_NOT_FOUND');
    const group = groupRes.rows[0]!;
    if (opts?.allowClosed !== true && group.closed_at !== null) throw new GroupsError('GROUP_CLOSED');

    const memberRes = await queryable.query<{ role: GroupRoleString }>(
      `SELECT role FROM groups.members
       WHERE conversation_id = $1 AND account_id = $2 AND removed_at IS NULL`,
      [conversationId, actorAccountId],
    );
    if (memberRes.rows.length === 0) throw new GroupsError('NOT_A_MEMBER');
    return { group, role: memberRes.rows[0]!.role };
  }

  async createGroup(input: CreateGroupInput): Promise<GroupDetailsResult> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.creatorAccountId);
    assertNonEmptyId(input.creatorDeviceId);
    assertSafeNonNegativeInt(input.initialEpoch);
    const encryptedMetadata = assertPayload(input.encryptedMetadata, MAX_METADATA_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);
    validateDeviceInputs(input.members);
    const welcomes = validateWelcomes(input.welcomes);

    const uniqueAccounts = new Set<string>([input.creatorAccountId]);
    const uniqueDevices = new Set<string>([input.creatorDeviceId]);
    for (const m of input.members) {
      uniqueAccounts.add(m.accountId);
      uniqueDevices.add(m.deviceId);
    }
    if (uniqueAccounts.size > MAX_GROUP_ACCOUNTS || uniqueDevices.size > MAX_GROUP_DEVICES) {
      throw new GroupsError('GROUP_SIZE_LIMIT');
    }

    // Commit the group rows before svc-messaging delivers the Welcomes: an invited client fetches
    // GET /v1/groups/:id as soon as its Welcome arrives, and a 404 there makes it file the group
    // as a 1:1 conversation.
    const now = new Date(this.now());
    await this.withTx(async (client) => {
      const ins = await client.query<{ conversation_id: string }>(
        `INSERT INTO groups.groups (conversation_id, encrypted_metadata, meta_version, current_epoch, group_info, created_at)
         VALUES ($1, $2, 1, $3, $4, $5)
         ON CONFLICT (conversation_id) DO NOTHING
         RETURNING conversation_id`,
        [input.conversationId, encryptedMetadata, input.initialEpoch, groupInfo, now],
      );
      if (ins.rows.length === 0) throw new GroupsError('GROUP_EXISTS');

      for (const accountId of uniqueAccounts) {
        const role: GroupRoleString = accountId === input.creatorAccountId ? 'ADMIN' : 'MEMBER';
        await client.query(
          `INSERT INTO groups.members (conversation_id, account_id, role, joined_at)
           VALUES ($1, $2, $3, $4)`,
          [input.conversationId, accountId, role, now],
        );
      }
    });

    try {
      await this.messaging.createGroupConversation({
        conversationId: input.conversationId,
        creatorAccountId: input.creatorAccountId,
        creatorDeviceId: input.creatorDeviceId,
        initialEpoch: input.initialEpoch,
        members: input.members,
        welcomes,
      });
    } catch (err) {
      // Only a mapped GroupsError means svc-messaging rejected the request. Anything else (deadline,
      // unavailable, a failed push after its commit) may hide delivered Welcomes, so keep the group.
      if (err instanceof GroupsError) {
        // members, invites and commit_idempotency rows cascade from groups.groups.
        await this.pool
          .query(`DELETE FROM groups.groups WHERE conversation_id = $1`, [input.conversationId])
          .catch(() => undefined);
      }
      throw err;
    }

    return this.getGroup(input.conversationId, input.creatorAccountId);
  }

  async getGroup(conversationId: string, requesterAccountId: string): Promise<GroupDetailsResult> {
    assertNonEmptyId(conversationId);
    assertNonEmptyId(requesterAccountId);

    const { group, role } = await this.loadGroupAndActorRole(this.pool, conversationId, requesterAccountId, {
      allowClosed: true,
    });

    const membersRes = await this.pool.query<MemberRow>(
      `SELECT account_id, role, joined_at
       FROM groups.members
       WHERE conversation_id = $1 AND removed_at IS NULL
       ORDER BY joined_at ASC, account_id ASC`,
      [conversationId],
    );

    const accountIds = membersRes.rows.map((r) => r.account_id);
    const devicesByAccount = await this.identity.listAccountDevicesWithKeys(accountIds);

    let activeInvites: GroupInviteResult[] = [];
    if (role === 'ADMIN') {
      const invitesRes = await this.pool.query<InviteRow>(
        `SELECT id, conversation_id, created_by_account_id, expires_at, max_uses, use_count, revoked_at, created_at
         FROM groups.invites
         WHERE conversation_id = $1 AND revoked_at IS NULL
         ORDER BY created_at DESC`,
        [conversationId],
      );
      activeInvites = invitesRes.rows.map((inv) => ({
        inviteId: inv.id,
        createdByAccountId: inv.created_by_account_id,
        createdAtMs: inv.created_at.getTime(),
        expiresAtMs: inv.expires_at?.getTime() ?? 0,
        maxUses: inv.max_uses ?? 0,
        useCount: inv.use_count,
        revokedAtMs: inv.revoked_at?.getTime() ?? 0,
      }));
    }

    return {
      conversationId: group.conversation_id,
      epoch: Number(group.current_epoch),
      metaVersion: group.meta_version,
      encryptedMetadata: Buffer.from(group.encrypted_metadata),
      groupInfo: Buffer.from(group.group_info),
      members: membersRes.rows.map((m) => ({
        accountId: m.account_id,
        role: m.role,
        joinedAtMs: m.joined_at.getTime(),
        devices: devicesByAccount.get(m.account_id) ?? [],
      })),
      activeInvites,
      closed: group.closed_at !== null,
      createdAtMs: group.created_at.getTime(),
    };
  }

  async listMyGroups(accountId: string): Promise<GroupSummaryResult[]> {
    assertNonEmptyId(accountId);
    const { rows } = await this.pool.query<{
      conversation_id: string;
      current_epoch: string;
      meta_version: number;
      encrypted_metadata: Buffer;
      my_role: GroupRoleString;
      closed_at: Date | null;
      created_at: Date;
      member_count: string;
    }>(
      `SELECT g.conversation_id,
              g.current_epoch,
              g.meta_version,
              g.encrypted_metadata,
              m.role AS my_role,
              g.closed_at,
              g.created_at,
              (SELECT COUNT(*) FROM groups.members mc WHERE mc.conversation_id = g.conversation_id AND mc.removed_at IS NULL) AS member_count
       FROM groups.members m
       JOIN groups.groups g ON g.conversation_id = m.conversation_id
       WHERE m.account_id = $1 AND m.removed_at IS NULL
       ORDER BY g.created_at DESC, g.conversation_id ASC`,
      [accountId],
    );

    return rows.map((r) => ({
      conversationId: r.conversation_id,
      epoch: Number(r.current_epoch),
      metaVersion: r.meta_version,
      encryptedMetadata: Buffer.from(r.encrypted_metadata),
      memberCount: Number(r.member_count),
      myRole: r.my_role,
      closed: r.closed_at !== null,
      createdAtMs: r.created_at.getTime(),
    }));
  }

  async addMembers(input: AddMembersInput): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertSafeNonNegativeInt(input.expectedEpoch);
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);
    if (input.addMembers.length === 0) throw new GroupsError('INVALID_REQUEST');
    validateDeviceInputs(input.addMembers);
    const welcomes = validateWelcomes(input.welcomes);

    const requestDigest = digestRequest('addMembers', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, deliveredCount: 0 };
    }

    const accepted = await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      const { role } = await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);
      if (role !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');

      const activeMembersRes = await this.pool.query<{ account_id: string }>(
        `SELECT account_id FROM groups.members WHERE conversation_id = $1 AND removed_at IS NULL`,
        [input.conversationId],
      );
      const projectedAccounts = new Set(activeMembersRes.rows.map((r) => r.account_id));
      for (const m of input.addMembers) projectedAccounts.add(m.accountId);
      if (projectedAccounts.size > MAX_GROUP_ACCOUNTS) throw new GroupsError('GROUP_SIZE_LIMIT');

      const currentDevices = await this.messaging.listConversationMembers(input.conversationId, input.actorDeviceId);
      const projectedDevices = new Set(currentDevices.map((d) => d.deviceId));
      for (const m of input.addMembers) projectedDevices.add(m.deviceId);
      if (projectedDevices.size > MAX_GROUP_DEVICES) throw new GroupsError('GROUP_SIZE_LIMIT');
    }

    const committed =
      accepted !== undefined
        ? { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging.submitGroupCommit({
          conversationId: input.conversationId,
          senderDeviceId: input.actorDeviceId,
          expectedEpoch: input.expectedEpoch,
          envelopeId: input.envelopeId,
          commitPayload,
          welcomes,
          addMembers: input.addMembers,
          removeDeviceIds: [],
          requestDigest,
        });

    const now = new Date(this.now());
    const addedAccountIds = [...new Set(input.addMembers.map((m) => m.accountId))].filter((id) => isStillMember(accepted, id));
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, committed.epoch, now))) return;
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [input.conversationId, committed.epoch, groupInfo],
      );
      for (const accountId of addedAccountIds) {
        await client.query(
          `INSERT INTO groups.members (conversation_id, account_id, role, joined_at, removed_at)
           VALUES ($1, $2, 'MEMBER', $3, NULL)
           ON CONFLICT (conversation_id, account_id) DO UPDATE
           SET role = CASE WHEN groups.members.removed_at IS NULL THEN groups.members.role ELSE 'MEMBER' END,
               joined_at = CASE WHEN groups.members.removed_at IS NULL THEN groups.members.joined_at ELSE EXCLUDED.joined_at END,
               removed_at = NULL`,
          [input.conversationId, accountId, now],
        );
      }
    });

    return committed;
  }

  async removeMember(
    input: RemoveMemberInput,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.targetAccountId);
    assertNonEmptyId(input.envelopeId);
    assertSafeNonNegativeInt(input.expectedEpoch);
    if (input.targetAccountId === input.actorAccountId) throw new GroupsError('INVALID_REQUEST');
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);
    if (input.removeDeviceIds.length === 0) throw new GroupsError('INVALID_REQUEST');
    for (const d of input.removeDeviceIds) assertNonEmptyId(d);

    const requestDigest = digestRequest('removeMember', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, deliveredCount: 0 };
    }

    const accepted = await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      const { role } = await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);
      if (role !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');

      const targetRes = await this.pool.query<{ account_id: string }>(
        `SELECT account_id FROM groups.members WHERE conversation_id = $1 AND account_id = $2 AND removed_at IS NULL`,
        [input.conversationId, input.targetAccountId],
      );
      if (targetRes.rows.length === 0) throw new GroupsError('NOT_A_MEMBER');

      const currentDevices = await this.messaging.listConversationMembers(input.conversationId, input.actorDeviceId);
      const targetDeviceIds = new Set(
        currentDevices.filter((d) => d.accountId === input.targetAccountId).map((d) => d.deviceId),
      );
      for (const deviceId of input.removeDeviceIds) {
        if (!targetDeviceIds.has(deviceId)) {
          throw new GroupsError('INVALID_REQUEST');
        }
      }
    }

    const committed =
      accepted !== undefined
        ? { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging.submitGroupCommit({
          conversationId: input.conversationId,
          senderDeviceId: input.actorDeviceId,
          expectedEpoch: input.expectedEpoch,
          envelopeId: input.envelopeId,
          commitPayload,
          welcomes: [],
          addMembers: [],
          removeDeviceIds: input.removeDeviceIds,
          requestDigest,
        });

    const now = new Date(this.now());
    const returned = hasReturned(accepted, input.targetAccountId);
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, committed.epoch, now))) return;
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [input.conversationId, committed.epoch, groupInfo],
      );
      if (returned) return;
      await client.query(
        `UPDATE groups.members SET removed_at = $3 WHERE conversation_id = $1 AND account_id = $2`,
        [input.conversationId, input.targetAccountId, now],
      );
    });

    if (!returned) await this.calls?.evictParticipants(input.conversationId, input.removeDeviceIds, 'removed');

    return committed;
  }

  async leaveGroup(
    input: LeaveGroupInput,
  ): Promise<{ conversationId: string; epoch: number; promotedAdminAccountId: string; groupClosed: boolean }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertSafeNonNegativeInt(input.expectedEpoch);
    for (const d of input.removeDeviceIds) assertNonEmptyId(d);

    const requestDigest = digestRequest('leaveGroup', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, promotedAdminAccountId: '', groupClosed: false };
    }

    // The last member may leave without a commit; then svc-messaging was not asked.
    const accepted =
      input.commitPayload.length > 0
        ? await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest)
        : undefined;

    const removeDeviceIds = input.removeDeviceIds.length > 0 ? input.removeDeviceIds : [input.actorDeviceId];
    let resultEpoch: number;
    let nextGroupInfo: Buffer | undefined;
    let hasOthers = false;
    if (accepted !== undefined) {
      resultEpoch = accepted.epoch;
      nextGroupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);
    } else {
      const { group } = await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);
      resultEpoch = Number(group.current_epoch);

      const currentDevices = await this.messaging.listConversationMembers(input.conversationId, input.actorDeviceId);
      const actorDeviceIds = new Set(
        currentDevices.filter((d) => d.accountId === input.actorAccountId).map((d) => d.deviceId),
      );
      for (const deviceId of removeDeviceIds) {
        if (!actorDeviceIds.has(deviceId)) {
          throw new GroupsError('INVALID_REQUEST');
        }
      }

      const othersRes = await this.pool.query<{ account_id: string }>(
        `SELECT account_id FROM groups.members
         WHERE conversation_id = $1 AND account_id <> $2 AND removed_at IS NULL`,
        [input.conversationId, input.actorAccountId],
      );
      hasOthers = othersRes.rows.length > 0;
    }

    if (accepted === undefined && (hasOthers || input.commitPayload.length > 0)) {
      const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
      nextGroupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);
      const committed = await this.messaging.submitGroupCommit({
        conversationId: input.conversationId,
        senderDeviceId: input.actorDeviceId,
        expectedEpoch: input.expectedEpoch,
        envelopeId: input.envelopeId,
        commitPayload,
        welcomes: [],
        addMembers: [],
        removeDeviceIds,
        requestDigest,
      });
      resultEpoch = committed.epoch;
    }

    const now = new Date(this.now());
    let promotedAdminAccountId = '';
    let groupClosed = false;
    const returned = hasReturned(accepted, input.actorAccountId);

    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, resultEpoch, now))) return;
      if (returned) return;
      await client.query(
        `UPDATE groups.members SET removed_at = $3 WHERE conversation_id = $1 AND account_id = $2`,
        [input.conversationId, input.actorAccountId, now],
      );

      const remaining = await client.query<MemberRow>(
        `SELECT account_id, role, joined_at
         FROM groups.members
         WHERE conversation_id = $1 AND removed_at IS NULL
         ORDER BY joined_at ASC, account_id ASC`,
        [input.conversationId],
      );

      if (remaining.rows.length === 0) {
        groupClosed = true;
        await client.query(
          `UPDATE groups.groups
           SET current_epoch = CASE WHEN current_epoch < $2 THEN $2 ELSE current_epoch END,
               group_info = CASE WHEN current_epoch < $2 THEN COALESCE($3, group_info) ELSE group_info END,
               closed_at = $4
           WHERE conversation_id = $1`,
          [input.conversationId, resultEpoch, nextGroupInfo ?? null, now],
        );
      } else {
        const hasAdmin = remaining.rows.some((r) => r.role === 'ADMIN');
        if (!hasAdmin) {
          promotedAdminAccountId = remaining.rows[0]!.account_id;
          await client.query(
            `UPDATE groups.members SET role = 'ADMIN' WHERE conversation_id = $1 AND account_id = $2`,
            [input.conversationId, promotedAdminAccountId],
          );
        }
        await client.query(
          `UPDATE groups.groups
           SET current_epoch = $2,
               group_info = COALESCE($3, group_info)
           WHERE conversation_id = $1 AND current_epoch < $2`,
          [input.conversationId, resultEpoch, nextGroupInfo ?? null],
        );
      }
    });

    if (!returned) await this.calls?.evictParticipants(input.conversationId, removeDeviceIds, 'left_group');

    return {
      conversationId: input.conversationId,
      epoch: resultEpoch,
      promotedAdminAccountId,
      groupClosed,
    };
  }

  async updateMemberRole(
    input: UpdateMemberRoleInput,
  ): Promise<{ conversationId: string; targetAccountId: string; role: GroupRoleString }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.targetAccountId);
    if (input.role !== 'ADMIN' && input.role !== 'MEMBER') throw new GroupsError('INVALID_REQUEST');

    await this.withTx(async (client) => {
      const { role: actorRole } = await this.loadGroupAndActorRole(client, input.conversationId, input.actorAccountId, {
        forUpdate: true,
      });
      if (actorRole !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');

      const targetRes = await client.query<{ role: GroupRoleString }>(
        `SELECT role FROM groups.members WHERE conversation_id = $1 AND account_id = $2 AND removed_at IS NULL`,
        [input.conversationId, input.targetAccountId],
      );
      if (targetRes.rows.length === 0) throw new GroupsError('NOT_A_MEMBER');

      if (targetRes.rows[0]!.role === 'ADMIN' && input.role === 'MEMBER') {
        const adminCountRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM groups.members
           WHERE conversation_id = $1 AND role = 'ADMIN' AND removed_at IS NULL`,
          [input.conversationId],
        );
        if (Number(adminCountRes.rows[0]!.cnt) <= 1) {
          throw new GroupsError('INVALID_REQUEST');
        }
      }

      await client.query(
        `UPDATE groups.members SET role = $3 WHERE conversation_id = $1 AND account_id = $2`,
        [input.conversationId, input.targetAccountId, input.role],
      );
    });

    return {
      conversationId: input.conversationId,
      targetAccountId: input.targetAccountId,
      role: input.role,
    };
  }

  async updateGroupMetadata(input: UpdateGroupMetadataInput): Promise<{ conversationId: string; metaVersion: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    if (!Number.isSafeInteger(input.expectedMetaVersion) || input.expectedMetaVersion < 1) {
      throw new GroupsError('INVALID_REQUEST');
    }
    const encryptedMetadata = assertPayload(input.encryptedMetadata, MAX_METADATA_BYTES);

    const nextVersion = await this.withTx(async (client) => {
      const { group, role } = await this.loadGroupAndActorRole(client, input.conversationId, input.actorAccountId, {
        forUpdate: true,
      });
      if (role !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');
      if (group.meta_version !== input.expectedMetaVersion) throw new GroupsError('META_VERSION_CONFLICT');

      const updated = input.expectedMetaVersion + 1;
      await client.query(
        `UPDATE groups.groups SET encrypted_metadata = $2, meta_version = $3 WHERE conversation_id = $1`,
        [input.conversationId, encryptedMetadata, updated],
      );
      return updated;
    });

    return { conversationId: input.conversationId, metaVersion: nextVersion };
  }

  async submitGroupCommit(
    input: SubmitGroupCommitInput,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertSafeNonNegativeInt(input.expectedEpoch);
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);

    const requestDigest = digestRequest('submitGroupCommit', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, deliveredCount: 0 };
    }

    const accepted = await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);
    }

    const committed =
      accepted !== undefined
        ? { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging.submitGroupCommit({
          conversationId: input.conversationId,
          senderDeviceId: input.actorDeviceId,
          expectedEpoch: input.expectedEpoch,
          envelopeId: input.envelopeId,
          commitPayload,
          welcomes: [],
          addMembers: [],
          removeDeviceIds: [],
          requestDigest,
        });

    const now = new Date(this.now());
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, committed.epoch, now))) return;
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [input.conversationId, committed.epoch, groupInfo],
      );
    });

    return committed;
  }

  async addOwnDevice(input: {
    conversationId: string;
    actorAccountId: string;
    actorDeviceId: string;
    targetDeviceId: string;
    expectedEpoch: number;
    envelopeId: string;
    commitPayload: Buffer;
    welcome: { envelopeId: string; recipientDeviceId: string; payload: Buffer };
    groupInfo: Buffer;
  }): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.targetDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertNonEmptyId(input.welcome.envelopeId);
    assertNonEmptyId(input.welcome.recipientDeviceId);
    if (input.welcome.recipientDeviceId !== input.targetDeviceId) {
      throw new GroupsError('INVALID_REQUEST');
    }
    assertSafeNonNegativeInt(input.expectedEpoch);
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const welcomePayload = assertPayload(input.welcome.payload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);

    const requestDigest = digestRequest('addOwnDevice', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, deliveredCount: 0 };
    }

    const accepted = await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);

      // Verify targetDeviceId is an active device of actorAccountId (non-admin can only add own devices).
      const devicesByAccount = await this.identity.listAccountDevicesWithKeys([input.actorAccountId]);
      const ownDevices = devicesByAccount.get(input.actorAccountId) ?? [];
      if (!ownDevices.some((d) => d.deviceId === input.targetDeviceId)) {
        throw new GroupsError('NOT_A_MEMBER');
      }
    }

    const committed =
      accepted !== undefined
        ? { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging.submitGroupCommit({
          conversationId: input.conversationId,
          senderDeviceId: input.actorDeviceId,
          expectedEpoch: input.expectedEpoch,
          envelopeId: input.envelopeId,
          commitPayload,
          welcomes: [
            {
              envelopeId: input.welcome.envelopeId,
              recipientDeviceId: input.targetDeviceId,
              payload: welcomePayload,
            },
          ],
          addMembers: [{ deviceId: input.targetDeviceId, accountId: input.actorAccountId }],
          removeDeviceIds: [],
          requestDigest,
        });

    const now = new Date(this.now());
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, committed.epoch, now))) return;
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [input.conversationId, committed.epoch, groupInfo],
      );
    });

    return committed;
  }

  async removeOwnDevice(input: {
    conversationId: string;
    actorAccountId: string;
    actorDeviceId: string;
    targetDeviceId: string;
    expectedEpoch: number;
    envelopeId: string;
    commitPayload: Buffer;
    groupInfo: Buffer;
  }): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.actorDeviceId);
    assertNonEmptyId(input.targetDeviceId);
    assertNonEmptyId(input.envelopeId);
    if (input.targetDeviceId === input.actorDeviceId) {
      throw new GroupsError('INVALID_REQUEST');
    }
    assertSafeNonNegativeInt(input.expectedEpoch);
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);

    const requestDigest = digestRequest('removeOwnDevice', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, input.conversationId, requestDigest);
    if (existingEpoch !== undefined) {
      return { conversationId: input.conversationId, epoch: existingEpoch, deliveredCount: 0 };
    }

    const accepted = await this.findUnrecorded(input.conversationId, input.actorDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);

      // Verify ownership via svc-messaging.listConversationMembers so already-revoked devices (self-logout) can still be removed.
      const currentMembers = await this.messaging.listConversationMembers(input.conversationId, input.actorDeviceId);
      const targetMember = currentMembers.find((m) => m.deviceId === input.targetDeviceId);
      if (targetMember === undefined || targetMember.accountId !== input.actorAccountId) {
        throw new GroupsError('NOT_A_MEMBER');
      }
    }

    const committed =
      accepted !== undefined
        ? { conversationId: input.conversationId, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging.submitGroupCommit({
          conversationId: input.conversationId,
          senderDeviceId: input.actorDeviceId,
          expectedEpoch: input.expectedEpoch,
          envelopeId: input.envelopeId,
          commitPayload,
          welcomes: [],
          addMembers: [],
          removeDeviceIds: [input.targetDeviceId],
          requestDigest,
        });

    const now = new Date(this.now());
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, input.conversationId, committed.epoch, now))) return;
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [input.conversationId, committed.epoch, groupInfo],
      );
    });

    return committed;
  }

  async createInviteLink(
    input: CreateInviteLinkInput,
  ): Promise<{ inviteId: string; token: string; expiresAtMs: number; maxUses: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertSafeNonNegativeInt(input.expiresAtMs);
    assertSafeNonNegativeInt(input.maxUses);
    const nowMs = this.now();
    if (input.expiresAtMs > 0 && input.expiresAtMs <= nowMs) {
      throw new GroupsError('INVALID_REQUEST');
    }

    const { role } = await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId);
    if (role !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = input.expiresAtMs > 0 ? new Date(input.expiresAtMs) : null;
    const maxUses = input.maxUses > 0 ? input.maxUses : null;

    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO groups.invites (conversation_id, token_hash, created_by_account_id, expires_at, max_uses, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [input.conversationId, tokenHash, input.actorAccountId, expiresAt, maxUses, new Date(nowMs)],
    );

    return {
      inviteId: rows[0]!.id,
      token,
      expiresAtMs: input.expiresAtMs,
      maxUses: input.maxUses,
    };
  }

  async revokeInviteLink(input: RevokeInviteLinkInput): Promise<{ inviteId: string; revokedAtMs: number }> {
    assertNonEmptyId(input.conversationId);
    assertNonEmptyId(input.actorAccountId);
    assertNonEmptyId(input.inviteId);

    const { role } = await this.loadGroupAndActorRole(this.pool, input.conversationId, input.actorAccountId, {
      allowClosed: true,
    });
    if (role !== 'ADMIN') throw new GroupsError('ADMIN_REQUIRED');

    const now = new Date(this.now());
    const { rows } = await this.pool.query<{ id: string; revoked_at: Date }>(
      `UPDATE groups.invites
       SET revoked_at = COALESCE(revoked_at, $3)
       WHERE id = $1 AND conversation_id = $2
       RETURNING id, revoked_at`,
      [input.inviteId, input.conversationId, now],
    );
    if (rows.length === 0) throw new GroupsError('INVITE_NOT_FOUND');

    return {
      inviteId: rows[0]!.id,
      revokedAtMs: rows[0]!.revoked_at.getTime(),
    };
  }

  private async loadInviteWithGroup(token: string): Promise<{ invite: InviteRow; group: GroupRow }> {
    assertNonEmptyId(token);
    const tokenHash = hashToken(token);
    const { rows } = await this.pool.query<
      InviteRow & {
        encrypted_metadata: Buffer;
        meta_version: number;
        current_epoch: string;
        group_info: Buffer;
        closed_at: Date | null;
        group_created_at: Date;
      }
    >(
      `SELECT i.id,
              i.conversation_id,
              i.created_by_account_id,
              i.expires_at,
              i.max_uses,
              i.use_count,
              i.revoked_at,
              i.created_at,
              g.encrypted_metadata,
              g.meta_version,
              g.current_epoch,
              g.group_info,
              g.closed_at,
              g.created_at AS group_created_at
       FROM groups.invites i
       JOIN groups.groups g ON g.conversation_id = i.conversation_id
       WHERE i.token_hash = $1`,
      [tokenHash],
    );
    if (rows.length === 0) throw new GroupsError('INVITE_NOT_FOUND');
    const row = rows[0]!;
    return {
      invite: {
        id: row.id,
        conversation_id: row.conversation_id,
        created_by_account_id: row.created_by_account_id,
        expires_at: row.expires_at,
        max_uses: row.max_uses,
        use_count: row.use_count,
        revoked_at: row.revoked_at,
        created_at: row.created_at,
      },
      group: {
        conversation_id: row.conversation_id,
        encrypted_metadata: row.encrypted_metadata,
        meta_version: row.meta_version,
        current_epoch: row.current_epoch,
        group_info: row.group_info,
        closed_at: row.closed_at,
        created_at: row.group_created_at,
      },
    };
  }

  async previewInviteLink(input: PreviewInviteLinkInput): Promise<PreviewInviteLinkResult> {
    assertNonEmptyId(input.token);
    assertNonEmptyId(input.requesterAccountId);

    const { invite, group } = await this.loadInviteWithGroup(input.token);
    assertInviteActive(invite, group.closed_at !== null, this.now());

    const activeRes = await this.pool.query<{ account_id: string }>(
      `SELECT account_id FROM groups.members WHERE conversation_id = $1 AND removed_at IS NULL`,
      [group.conversation_id],
    );

    return {
      conversationId: group.conversation_id,
      encryptedMetadata: Buffer.from(group.encrypted_metadata),
      metaVersion: group.meta_version,
      memberCount: activeRes.rows.length,
      groupInfo: Buffer.from(group.group_info),
      currentEpoch: Number(group.current_epoch),
      alreadyMember: activeRes.rows.some((r) => r.account_id === input.requesterAccountId),
    };
  }

  /**
   * Takes one use of an invite link before svc-messaging is asked: this is the moment that decides whether the link
   * still lets the joiner in. A repeat of the same request keeps the use it already took.
   * Returns false when the same request was recorded meanwhile, so nothing is left to do.
   */
  private async reserveInviteUse(inviteId: string, envelopeId: string, requestDigest: Buffer): Promise<boolean> {
    return this.withTx(async (client) => {
      const invite = await this.lockInvite(client, inviteId);
      if ((await this.findRecorded(envelopeId, invite.conversation_id, requestDigest, client)) !== undefined) return false;
      const now = new Date(this.now());
      const abandoned = await client.query(
        `DELETE FROM groups.invite_reservations WHERE invite_id = $1 AND created_at < $2`,
        [inviteId, new Date(now.getTime() - INVITE_RESERVATION_TTL_MS)],
      );
      const kept = await client.query(
        `UPDATE groups.invite_reservations SET created_at = $3 WHERE invite_id = $1 AND request_digest = $2`,
        [inviteId, requestDigest, now],
      );
      const usedByOthers = invite.use_count - (abandoned.rowCount ?? 0) - (kept.rowCount ?? 0);
      assertInviteActive({ ...invite, use_count: usedByOthers }, false, now.getTime());
      if (kept.rowCount === 0) {
        await client.query(
          `INSERT INTO groups.invite_reservations (invite_id, request_digest, created_at) VALUES ($1, $2, $3)`,
          [inviteId, requestDigest, now],
        );
      }
      await client.query(`UPDATE groups.invites SET use_count = $2 WHERE id = $1`, [inviteId, usedByOthers + 1]);
      return true;
    });
  }

  /**
   * Ends the reservation of a join: the use stays counted when the join happened and is given back when it did not.
   * A join that happened counts even without a reservation, whatever became of the link since.
   */
  private async settleInviteUse(client: PoolClient, inviteId: string, requestDigest: Buffer, joined: boolean): Promise<void> {
    await this.lockInvite(client, inviteId);
    const reserved = await client.query(
      `DELETE FROM groups.invite_reservations WHERE invite_id = $1 AND request_digest = $2`,
      [inviteId, requestDigest],
    );
    const change = (joined ? 1 : 0) - (reserved.rowCount ?? 0);
    if (change !== 0) {
      await client.query(`UPDATE groups.invites SET use_count = use_count + $2 WHERE id = $1`, [inviteId, change]);
    }
  }

  private async lockInvite(client: PoolClient, inviteId: string): Promise<InviteRow> {
    const { rows } = await client.query<InviteRow>(
      `SELECT id, conversation_id, created_by_account_id, expires_at, max_uses, use_count, revoked_at, created_at
       FROM groups.invites
       WHERE id = $1
       FOR UPDATE`,
      [inviteId],
    );
    if (rows.length === 0) throw new GroupsError('INVITE_NOT_FOUND');
    return rows[0]!;
  }

  async joinByInviteLink(input: JoinByInviteLinkInput): Promise<GroupDetailsResult> {
    assertNonEmptyId(input.token);
    assertNonEmptyId(input.joinerAccountId);
    assertNonEmptyId(input.joinerDeviceId);
    assertNonEmptyId(input.envelopeId);
    assertSafeNonNegativeInt(input.expectedEpoch);
    const commitPayload = assertPayload(input.commitPayload, MAX_COMMIT_WELCOME_BYTES);
    const groupInfo = assertPayload(input.groupInfo, MAX_GROUP_INFO_BYTES);

    const { invite, group } = await this.loadInviteWithGroup(input.token);

    const requestDigest = digestRequest('joinByInviteLink', input);
    const existingEpoch = await this.findRecorded(input.envelopeId, group.conversation_id, requestDigest);
    if (existingEpoch !== undefined) {
      return this.getGroup(group.conversation_id, input.joinerAccountId);
    }

    if (group.closed_at !== null) throw new GroupsError('GROUP_CLOSED');

    const accepted = await this.findUnrecorded(group.conversation_id, input.joinerDeviceId, input.envelopeId, requestDigest);
    if (accepted === undefined) {
      // The limit of uses is left to the reservation, which knows whether this request already holds one.
      assertInviteActive({ ...invite, max_uses: null }, false, this.now());
      const activeRes = await this.pool.query<{ account_id: string }>(
        `SELECT account_id FROM groups.members WHERE conversation_id = $1 AND removed_at IS NULL`,
        [group.conversation_id],
      );
      const activeAccounts = new Set(activeRes.rows.map((r) => r.account_id));
      if (!activeAccounts.has(input.joinerAccountId) && activeAccounts.size + 1 > MAX_GROUP_ACCOUNTS) {
        throw new GroupsError('GROUP_SIZE_LIMIT');
      }

      // Check device cap using active accounts' live devices from svc-identity.
      const existingDevicesByAccount = await this.identity.listAccountDevicesWithKeys([...activeAccounts]);
      const projectedDevices = new Set<string>([input.joinerDeviceId]);
      for (const devices of existingDevicesByAccount.values()) {
        for (const d of devices) projectedDevices.add(d.deviceId);
      }
      if (projectedDevices.size > MAX_GROUP_DEVICES) {
        throw new GroupsError('GROUP_SIZE_LIMIT');
      }
      if (!(await this.reserveInviteUse(invite.id, input.envelopeId, requestDigest))) {
        return this.getGroup(group.conversation_id, input.joinerAccountId);
      }
    }

    const committed =
      accepted !== undefined
        ? { conversationId: group.conversation_id, epoch: accepted.epoch, deliveredCount: 0 }
        : await this.messaging
          .submitGroupCommit({
            conversationId: group.conversation_id,
            senderDeviceId: input.joinerDeviceId,
            expectedEpoch: input.expectedEpoch,
            envelopeId: input.envelopeId,
            commitPayload,
            welcomes: [],
            addMembers: [{ accountId: input.joinerAccountId, deviceId: input.joinerDeviceId }],
            removeDeviceIds: [],
            requestDigest,
          })
          .catch(async (err: unknown) => {
            // When the outcome is unknown a repeat may still find the join accepted, so its use stays reserved.
            if (isDefiniteRefusal(err)) {
              await this.withTx((client) => this.settleInviteUse(client, invite.id, requestDigest, false)).catch(() => undefined);
            }
            throw err;
          });

    const now = new Date(this.now());
    await this.withTx(async (client) => {
      if (!(await this.markRecorded(client, input.envelopeId, requestDigest, group.conversation_id, committed.epoch, now))) return;
      await this.settleInviteUse(client, invite.id, requestDigest, true);
      await client.query(
        `UPDATE groups.groups SET current_epoch = $2, group_info = $3 WHERE conversation_id = $1 AND current_epoch < $2`,
        [group.conversation_id, committed.epoch, groupInfo],
      );
      if (!isStillMember(accepted, input.joinerAccountId)) return;
      await client.query(
        `INSERT INTO groups.members (conversation_id, account_id, role, joined_at, removed_at)
         VALUES ($1, $2, 'MEMBER', $3, NULL)
         ON CONFLICT (conversation_id, account_id) DO UPDATE
         SET role = CASE WHEN groups.members.removed_at IS NULL THEN groups.members.role ELSE 'MEMBER' END,
             joined_at = CASE WHEN groups.members.removed_at IS NULL THEN groups.members.joined_at ELSE EXCLUDED.joined_at END,
             removed_at = NULL`,
        [group.conversation_id, input.joinerAccountId, now],
      );
    });

    return this.getGroup(group.conversation_id, input.joinerAccountId);
  }
}
