import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ClosingPool, provisionServiceSchema, runMigrations } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { GroupsError, MAX_GROUP_ACCOUNTS, MAX_GROUP_DEVICES, MAX_METADATA_BYTES } from './groups.errors';
import { GroupsService } from './groups.service';
import type { GroupsIdentityGateway, IdentityDeviceInfo } from './identity.client';
import type { AcceptedGroupCommit, GroupsMessagingGateway, MessagingDeviceInput } from './messaging.client';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

interface FakeConversation {
  epoch: number;
  members: Map<string, string>; // deviceId -> accountId
}

class FakeMessagingGateway implements GroupsMessagingGateway {
  readonly conversations = new Map<string, FakeConversation>();
  /** What svc-messaging remembers of an accepted commit, keyed as it keys it. */
  readonly accepted = new Map<string, { epoch: number; digest: string; before: Set<string> }>();
  readonly commits: Array<{ conversationId: string; envelopeId: string; expectedEpoch: number; addMembers: MessagingDeviceInput[]; removeDeviceIds: string[] }> = [];

  async createGroupConversation(input: {
    conversationId: string;
    creatorAccountId: string;
    creatorDeviceId: string;
    initialEpoch: number;
    members: MessagingDeviceInput[];
  }): Promise<{ conversationId: string; epoch: number }> {
    if (this.conversations.has(input.conversationId)) throw new GroupsError('GROUP_EXISTS');
    const members = new Map<string, string>();
    members.set(input.creatorDeviceId, input.creatorAccountId);
    for (const m of input.members) members.set(m.deviceId, m.accountId);
    this.conversations.set(input.conversationId, { epoch: input.initialEpoch, members });
    return { conversationId: input.conversationId, epoch: input.initialEpoch };
  }

  async submitGroupCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    expectedEpoch: number;
    envelopeId: string;
    addMembers: MessagingDeviceInput[];
    removeDeviceIds: string[];
    requestDigest?: Buffer;
  }): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    const conv = this.conversations.get(input.conversationId);
    if (!conv) throw new GroupsError('GROUP_NOT_FOUND');
    const key = [input.conversationId, input.senderDeviceId, input.envelopeId].join(' ');
    const known = this.accepted.get(key);
    if (known !== undefined && known.digest === input.requestDigest?.toString('hex')) {
      return { conversationId: input.conversationId, epoch: known.epoch, deliveredCount: 0 };
    }
    if (!conv.members.has(input.senderDeviceId) && !input.addMembers.some((m) => m.deviceId === input.senderDeviceId)) {
      throw new GroupsError('NOT_A_MEMBER');
    }
    if (conv.epoch !== input.expectedEpoch) throw new GroupsError('EPOCH_CONFLICT');
    conv.epoch += 1;
    for (const m of input.addMembers) conv.members.set(m.deviceId, m.accountId);
    for (const d of input.removeDeviceIds) conv.members.delete(d);
    this.accepted.set(key, {
      epoch: conv.epoch,
      digest: input.requestDigest?.toString('hex') ?? '',
      before: new Set(conv.members.keys()),
    });
    this.commits.push({
      conversationId: input.conversationId,
      envelopeId: input.envelopeId,
      expectedEpoch: input.expectedEpoch,
      addMembers: input.addMembers,
      removeDeviceIds: input.removeDeviceIds,
    });
    return { conversationId: input.conversationId, epoch: conv.epoch, deliveredCount: conv.members.size };
  }

  async listConversationMembers(conversationId: string, requesterDeviceId: string): Promise<MessagingDeviceInput[]> {
    const conv = this.conversations.get(conversationId);
    if (!conv) throw new GroupsError('GROUP_NOT_FOUND');
    if (!conv.members.has(requesterDeviceId)) throw new GroupsError('NOT_A_MEMBER');
    return [...conv.members.entries()].map(([deviceId, accountId]) => ({ deviceId, accountId }));
  }

  async findAcceptedCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    envelopeId: string;
    requestDigest: Buffer;
  }): Promise<AcceptedGroupCommit | undefined> {
    const known = this.accepted.get([input.conversationId, input.senderDeviceId, input.envelopeId].join(' '));
    if (known === undefined || known.digest !== input.requestDigest.toString('hex')) return undefined;
    const members = [...this.conversations.get(input.conversationId)!.members.entries()].map(([deviceId, accountId]) => ({
      deviceId,
      accountId,
    }));
    return {
      epoch: known.epoch,
      members,
      joinedLaterDeviceIds: members.map((m) => m.deviceId).filter((d) => !known.before.has(d)),
    };
  }
}

class FakeIdentityGateway implements GroupsIdentityGateway {
  readonly devices = new Map<string, IdentityDeviceInfo[]>();

  register(accountId: string, deviceId: string, key = randomBytes(32)): Buffer {
    const list = this.devices.get(accountId) ?? [];
    list.push({ deviceId, identityPublicKey: key });
    this.devices.set(accountId, list);
    return key;
  }

  async listAccountDevicesWithKeys(accountIds: string[]): Promise<Map<string, IdentityDeviceInfo[]>> {
    const out = new Map<string, IdentityDeviceInfo[]>();
    for (const id of accountIds) {
      out.set(id, this.devices.get(id) ?? []);
    }
    return out;
  }
}

describe('GroupsService (Testcontainers Postgres)', () => {
  let pg: TestPostgres;
  let pool: ClosingPool;
  let messaging: FakeMessagingGateway;
  let identity: FakeIdentityGateway;
  let nowMs: number;
  let service: GroupsService;

  beforeAll(async () => {
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_groups', password: ROLE_PASSWORD });
    pool = new ClosingPool({ connectionString: pg.urlFor('svc_groups', ROLE_PASSWORD) });
    await runMigrations(pool, { migrationsFolder, schema: SCHEMA });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE groups.commit_idempotency, groups.invites, groups.members, groups.groups CASCADE');
    messaging = new FakeMessagingGateway();
    identity = new FakeIdentityGateway();
    nowMs = 1_700_000_000_000;
    service = new GroupsService({ pool, messaging, identity, now: () => nowMs });
  });

  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('creates a group, enriches member devices with 32-byte identity keys, and lists groups per account', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const aliceKey = identity.register(alice, aliceDev);
    const bobKey = identity.register(bob, bobDev);
    const convId = randomUUID();

    const created = await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [
        { accountId: alice, deviceId: aliceDev },
        { accountId: bob, deviceId: bobDev },
      ],
      welcomes: [{ envelopeId: 'w-bob', recipientDeviceId: bobDev, payload: Buffer.from('welcome-bob') }],
      encryptedMetadata: Buffer.from('opaque-meta-v1'),
      groupInfo: Buffer.from('group-info-e1'),
    });

    expect(created.conversationId).toBe(convId);
    expect(created.epoch).toBe(1);
    expect(created.metaVersion).toBe(1);
    expect(created.closed).toBe(false);
    expect(created.members).toHaveLength(2);
    expect(created.members.find((m) => m.accountId === alice)).toMatchObject({
      role: 'ADMIN',
      devices: [{ deviceId: aliceDev, identityPublicKey: aliceKey }],
    });
    expect(created.members.find((m) => m.accountId === bob)).toMatchObject({
      role: 'MEMBER',
      devices: [{ deviceId: bobDev, identityPublicKey: bobKey }],
    });

    const bobGroups = await service.listMyGroups(bob);
    expect(bobGroups).toHaveLength(1);
    expect(bobGroups[0]).toMatchObject({
      conversationId: convId,
      epoch: 1,
      metaVersion: 1,
      memberCount: 2,
      myRole: 'MEMBER',
      closed: false,
    });
  });

  it('makes the group readable by invited members before their Welcome envelopes are delivered', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    identity.register(alice, aliceDev);
    identity.register(bob, bobDev);
    const convId = randomUUID();

    // svc-messaging pushes the Welcome to Bob's device before createGroupConversation returns,
    // so Bob's client can call GET /v1/groups/:id at that moment.
    let seenByBob: Awaited<ReturnType<GroupsService['getGroup']>> | undefined;
    let errorSeenByBob: unknown;
    const deliver = messaging.createGroupConversation.bind(messaging);
    messaging.createGroupConversation = async (input) => {
      const res = await deliver(input);
      try {
        seenByBob = await service.getGroup(convId, bob);
      } catch (err) {
        errorSeenByBob = err;
      }
      return res;
    };

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [{ envelopeId: 'w-bob', recipientDeviceId: bobDev, payload: Buffer.from('welcome-bob') }],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi'),
    });

    expect(errorSeenByBob).toBeUndefined();
    expect(seenByBob?.conversationId).toBe(convId);
    expect(seenByBob?.members.map((m) => m.accountId).sort()).toEqual([alice, bob].sort());
  });

  it('leaves no group behind when svc-messaging definitively rejects the conversation, so the same id can be created again', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    const input = {
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi'),
    };

    const deliver = messaging.createGroupConversation.bind(messaging);
    messaging.createGroupConversation = async () => {
      throw new GroupsError('INVALID_REQUEST');
    };
    await expect(service.createGroup(input)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(service.getGroup(convId, alice)).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' });
    expect(await service.listMyGroups(bob)).toEqual([]);

    messaging.createGroupConversation = deliver;
    const created = await service.createGroup(input);
    expect(created.conversationId).toBe(convId);
  });

  it('keeps the group when the svc-messaging outcome is unknown, since the Welcomes may already be delivered', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    // A deadline or a failed push after svc-messaging committed reaches svc-groups as an unmapped error.
    const deliver = messaging.createGroupConversation.bind(messaging);
    messaging.createGroupConversation = async (input) => {
      await deliver(input);
      throw Object.assign(new Error('4 DEADLINE_EXCEEDED: Deadline exceeded'), { code: 4 });
    };

    await expect(
      service.createGroup({
        conversationId: convId,
        creatorAccountId: alice,
        creatorDeviceId: aliceDev,
        initialEpoch: 1,
        members: [{ accountId: bob, deviceId: bobDev }],
        welcomes: [{ envelopeId: 'w-bob', recipientDeviceId: bobDev, payload: Buffer.from('welcome-bob') }],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi'),
      }),
    ).rejects.toThrow('DEADLINE_EXCEEDED');

    const seenByBob = await service.getGroup(convId, bob);
    expect(seenByBob.members.map((m) => m.accountId).sort()).toEqual([alice, bob].sort());
  });

  it('rejects non-Admin mutations with ADMIN_REQUIRED and non-members with NOT_A_MEMBER', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const charlie = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi'),
    });

    await expect(
      service.addMembers({
        conversationId: convId,
        actorAccountId: bob,
        actorDeviceId: bobDev,
        expectedEpoch: 1,
        envelopeId: 'e1',
        commitPayload: Buffer.from('c'),
        welcomes: [],
        addMembers: [{ accountId: charlie, deviceId: charlieDev }],
        groupInfo: Buffer.from('gi2'),
      }),
    ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });

    await expect(
      service.removeMember({
        conversationId: convId,
        actorAccountId: bob,
        actorDeviceId: bobDev,
        targetAccountId: alice,
        expectedEpoch: 1,
        envelopeId: 'e2',
        commitPayload: Buffer.from('c'),
        removeDeviceIds: [aliceDev],
        groupInfo: Buffer.from('gi2'),
      }),
    ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });

    await expect(
      service.updateMemberRole({
        conversationId: convId,
        actorAccountId: bob,
        targetAccountId: bob,
        role: 'ADMIN',
      }),
    ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });

    await expect(
      service.updateGroupMetadata({
        conversationId: convId,
        actorAccountId: bob,
        expectedMetaVersion: 1,
        encryptedMetadata: Buffer.from('new-meta'),
      }),
    ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });

    await expect(
      service.createInviteLink({
        conversationId: convId,
        actorAccountId: bob,
        expiresAtMs: 0,
        maxUses: 0,
      }),
    ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });

    await expect(service.getGroup(convId, charlie)).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
  });

  it('enforces 256-Account and 1,280-Device caps with GROUP_SIZE_LIMIT', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();

    // 257 accounts -> GROUP_SIZE_LIMIT
    const tooManyAccounts: MessagingDeviceInput[] = Array.from({ length: MAX_GROUP_ACCOUNTS }, (_, i) => ({
      accountId: `acc-${i}`,
      deviceId: `dev-${i}`,
    }));
    await expect(
      service.createGroup({
        conversationId: randomUUID(),
        creatorAccountId: alice,
        creatorDeviceId: aliceDev,
        initialEpoch: 1,
        members: tooManyAccounts,
        welcomes: [],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi'),
      }),
    ).rejects.toMatchObject({ code: 'GROUP_SIZE_LIMIT' });

    // 1,281 devices across 256 accounts -> GROUP_SIZE_LIMIT
    const tooManyDevices: MessagingDeviceInput[] = Array.from({ length: MAX_GROUP_DEVICES }, (_, i) => ({
      accountId: `acc-${i % 255}`,
      deviceId: `dev-${i}`,
    }));
    await expect(
      service.createGroup({
        conversationId: randomUUID(),
        creatorAccountId: alice,
        creatorDeviceId: aliceDev,
        initialEpoch: 1,
        members: tooManyDevices,
        welcomes: [],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi'),
      }),
    ).rejects.toMatchObject({ code: 'GROUP_SIZE_LIMIT' });
  });

  it('auto-promotes the longest-standing remaining MEMBER when the last Admin leaves, and closes the group when 0 remain', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const charlie = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi1'),
    });

    // Charlie joins 10 seconds after Bob.
    nowMs += 10_000;
    await service.addMembers({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 1,
      envelopeId: 'add-charlie',
      commitPayload: Buffer.from('c-add'),
      welcomes: [],
      addMembers: [{ accountId: charlie, deviceId: charlieDev }],
      groupInfo: Buffer.from('gi2'),
    });

    // Alice (sole Admin) leaves -> Bob (longest-standing) promoted to ADMIN.
    nowMs += 5_000;
    const leaveAlice = await service.leaveGroup({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 2,
      envelopeId: 'leave-alice',
      commitPayload: Buffer.from('c-leave-a'),
      removeDeviceIds: [aliceDev],
      groupInfo: Buffer.from('gi3'),
    });
    expect(leaveAlice).toMatchObject({
      conversationId: convId,
      epoch: 3,
      promotedAdminAccountId: bob,
      groupClosed: false,
    });

    const details = await service.getGroup(convId, bob);
    expect(details.members.map((m) => [m.accountId, m.role])).toEqual([
      [bob, 'ADMIN'],
      [charlie, 'MEMBER'],
    ]);

    // Bob removes Charlie, then Bob leaves as last member -> group closed.
    await service.removeMember({
      conversationId: convId,
      actorAccountId: bob,
      actorDeviceId: bobDev,
      targetAccountId: charlie,
      expectedEpoch: 3,
      envelopeId: 'rm-charlie',
      commitPayload: Buffer.from('c-rm-c'),
      removeDeviceIds: [charlieDev],
      groupInfo: Buffer.from('gi4'),
    });

    const leaveBob = await service.leaveGroup({
      conversationId: convId,
      actorAccountId: bob,
      actorDeviceId: bobDev,
      expectedEpoch: 4,
      envelopeId: 'leave-bob',
      commitPayload: Buffer.from('c-leave-b'),
      removeDeviceIds: [bobDev],
      groupInfo: Buffer.from('gi5'),
    });
    expect(leaveBob.groupClosed).toBe(true);
    expect(leaveBob.promotedAdminAccountId).toBe('');
  });

  it('prevents EPOCH_CONFLICT from mutating groups.members and makes envelopeId retries idempotent', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const charlie = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi1'),
    });

    // First AddMembers succeeds at expectedEpoch = 1.
    nowMs += 1_000;
    const first = await service.addMembers({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 1,
      envelopeId: 'env-add-bob',
      commitPayload: Buffer.from('c1'),
      welcomes: [],
      addMembers: [{ accountId: bob, deviceId: bobDev }],
      groupInfo: Buffer.from('gi2'),
    });
    expect(first.epoch).toBe(2);

    // Retry of the exact same envelopeId is idempotent.
    const retry = await service.addMembers({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 1,
      envelopeId: 'env-add-bob',
      commitPayload: Buffer.from('c1'),
      welcomes: [],
      addMembers: [{ accountId: bob, deviceId: bobDev }],
      groupInfo: Buffer.from('gi2'),
    });
    expect(retry.epoch).toBe(2);
    expect(messaging.commits).toHaveLength(1);

    // Competing AddMembers at stale expectedEpoch = 1 fails with EPOCH_CONFLICT without adding Charlie.
    await expect(
      service.addMembers({
        conversationId: convId,
        actorAccountId: alice,
        actorDeviceId: aliceDev,
        expectedEpoch: 1,
        envelopeId: 'env-add-charlie',
        commitPayload: Buffer.from('c2'),
        welcomes: [],
        addMembers: [{ accountId: charlie, deviceId: charlieDev }],
        groupInfo: Buffer.from('gi2b'),
      }),
    ).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });

    const details = await service.getGroup(convId, alice);
    expect(details.members.map((m) => m.accountId)).toEqual([alice, bob]);
  });

  it('manages invite links with SHA-256 token_hash only, External Commit join, revocation, expiry, and maxUses', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const dave = randomUUID();
    const daveDev = randomUUID();
    const eve = randomUUID();
    const eveDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [],
      welcomes: [],
      encryptedMetadata: Buffer.from('opaque-meta'),
      groupInfo: Buffer.from('gi-epoch-1'),
    });

    const invite = await service.createInviteLink({
      conversationId: convId,
      actorAccountId: alice,
      expiresAtMs: nowMs + 60_000,
      maxUses: 2,
    });
    expect(invite.token.length).toBeGreaterThan(20);

    // Raw token is never stored in DB — only its SHA-256 hash.
    const { rows } = await pool.query<{ token_hash: string }>('SELECT token_hash FROM groups.invites WHERE id = $1', [invite.inviteId]);
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(invite.token).digest('hex'));
    expect(rows[0]!.token_hash).not.toBe(invite.token);

    // Dave previews and joins via External Commit.
    const preview = await service.previewInviteLink({ token: invite.token, requesterAccountId: dave });
    expect(preview).toMatchObject({
      conversationId: convId,
      metaVersion: 1,
      memberCount: 1,
      currentEpoch: 1,
      alreadyMember: false,
    });
    expect(preview.groupInfo.toString('utf8')).toBe('gi-epoch-1');

    const joined = await service.joinByInviteLink({
      token: invite.token,
      joinerAccountId: dave,
      joinerDeviceId: daveDev,
      expectedEpoch: 1,
      envelopeId: 'ext-join-dave',
      commitPayload: Buffer.from('ext-commit-dave'),
      groupInfo: Buffer.from('gi-epoch-2'),
    });
    expect(joined.epoch).toBe(2);
    expect(joined.members.find((m) => m.accountId === dave)?.role).toBe('MEMBER');

    // Alice revokes invite -> Eve gets INVITE_REVOKED.
    await service.revokeInviteLink({ conversationId: convId, actorAccountId: alice, inviteId: invite.inviteId });
    await expect(service.previewInviteLink({ token: invite.token, requesterAccountId: eve })).rejects.toMatchObject({
      code: 'INVITE_REVOKED',
    });
    await expect(
      service.joinByInviteLink({
        token: invite.token,
        joinerAccountId: eve,
        joinerDeviceId: eveDev,
        expectedEpoch: 2,
        envelopeId: 'ext-join-eve',
        commitPayload: Buffer.from('ext-commit-eve'),
        groupInfo: Buffer.from('gi-epoch-3'),
      }),
    ).rejects.toMatchObject({ code: 'INVITE_REVOKED' });

    // Expired invite -> INVITE_EXPIRED.
    const expiring = await service.createInviteLink({
      conversationId: convId,
      actorAccountId: alice,
      expiresAtMs: nowMs + 1_000,
      maxUses: 0,
    });
    nowMs += 2_000;
    await expect(service.previewInviteLink({ token: expiring.token, requesterAccountId: eve })).rejects.toMatchObject({
      code: 'INVITE_EXPIRED',
    });

    // Single-use invite -> INVITE_EXHAUSTED after 1 join.
    const singleUse = await service.createInviteLink({
      conversationId: convId,
      actorAccountId: alice,
      expiresAtMs: 0,
      maxUses: 1,
    });
    await service.joinByInviteLink({
      token: singleUse.token,
      joinerAccountId: eve,
      joinerDeviceId: eveDev,
      expectedEpoch: 2,
      envelopeId: 'ext-join-eve-2',
      commitPayload: Buffer.from('ext-commit-eve-2'),
      groupInfo: Buffer.from('gi-epoch-3'),
    });
    await expect(service.previewInviteLink({ token: singleUse.token, requesterAccountId: randomUUID() })).rejects.toMatchObject({
      code: 'INVITE_EXHAUSTED',
    });
  });

  it('enforces metadata CAS, 64 KiB cap, role demotion guard, and member self-update commits', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta-v1'),
      groupInfo: Buffer.from('gi-1'),
    });

    // Sole Admin cannot demote self.
    await expect(
      service.updateMemberRole({ conversationId: convId, actorAccountId: alice, targetAccountId: alice, role: 'MEMBER' }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    // Promote Bob, then demote Bob.
    expect(
      await service.updateMemberRole({ conversationId: convId, actorAccountId: alice, targetAccountId: bob, role: 'ADMIN' }),
    ).toMatchObject({ targetAccountId: bob, role: 'ADMIN' });
    expect(
      await service.updateMemberRole({ conversationId: convId, actorAccountId: alice, targetAccountId: bob, role: 'MEMBER' }),
    ).toMatchObject({ targetAccountId: bob, role: 'MEMBER' });

    // Metadata CAS + size cap.
    await expect(
      service.updateGroupMetadata({
        conversationId: convId,
        actorAccountId: alice,
        expectedMetaVersion: 99,
        encryptedMetadata: Buffer.from('meta-v2'),
      }),
    ).rejects.toMatchObject({ code: 'META_VERSION_CONFLICT' });

    await expect(
      service.updateGroupMetadata({
        conversationId: convId,
        actorAccountId: alice,
        expectedMetaVersion: 1,
        encryptedMetadata: Buffer.alloc(MAX_METADATA_BYTES + 1, 1),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    expect(
      await service.updateGroupMetadata({
        conversationId: convId,
        actorAccountId: alice,
        expectedMetaVersion: 1,
        encryptedMetadata: Buffer.from('meta-v2'),
      }),
    ).toEqual({ conversationId: convId, metaVersion: 2 });

    // Non-Admin member can submit a self-update Commit.
    const selfUpdate = await service.submitGroupCommit({
      conversationId: convId,
      actorAccountId: bob,
      actorDeviceId: bobDev,
      expectedEpoch: 1,
      envelopeId: 'self-update-1',
      commitPayload: Buffer.from('self-commit'),
      groupInfo: Buffer.from('gi-2'),
    });
    expect(selfUpdate.epoch).toBe(2);
  });

  it('rejects leaveGroup and removeMember with INVALID_REQUEST when removeDeviceIds contains a device owned by another account', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const charlie = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [
        { accountId: bob, deviceId: bobDev },
        { accountId: charlie, deviceId: charlieDev },
      ],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi-1'),
    });

    // Leaving MEMBER passing an Admin's deviceId must be rejected.
    await expect(
      service.leaveGroup({
        conversationId: convId,
        actorAccountId: bob,
        actorDeviceId: bobDev,
        expectedEpoch: 1,
        envelopeId: 'leave-spoof-1',
        commitPayload: Buffer.from('c'),
        removeDeviceIds: [aliceDev],
        groupInfo: Buffer.from('gi-2'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    // Admin removeMember passing a non-target member's deviceId must be rejected.
    await expect(
      service.removeMember({
        conversationId: convId,
        actorAccountId: alice,
        actorDeviceId: aliceDev,
        targetAccountId: bob,
        expectedEpoch: 1,
        envelopeId: 'rm-spoof-1',
        commitPayload: Buffer.from('c'),
        removeDeviceIds: [charlieDev],
        groupInfo: Buffer.from('gi-2'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    // Admin removeMember mixing target's deviceId with Admin's own deviceId must be rejected.
    await expect(
      service.removeMember({
        conversationId: convId,
        actorAccountId: alice,
        actorDeviceId: aliceDev,
        targetAccountId: bob,
        expectedEpoch: 1,
        envelopeId: 'rm-spoof-2',
        commitPayload: Buffer.from('c'),
        removeDeviceIds: [bobDev, aliceDev],
        groupInfo: Buffer.from('gi-2'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    expect(messaging.commits).toHaveLength(0);
  });

  describe('an invite link that stops working while someone joins', () => {
    const alice = 'acc-alice';
    let convId: string;

    beforeEach(async () => {
      convId = randomUUID();
      identity.register(alice, 'dev-alice');
      await service.createGroup({
        conversationId: convId,
        creatorAccountId: alice,
        creatorDeviceId: 'dev-alice',
        initialEpoch: 1,
        members: [],
        welcomes: [],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi1'),
      });
    });

    const link = (maxUses: number, expiresAtMs = 0) =>
      service.createInviteLink({ conversationId: convId, actorAccountId: alice, expiresAtMs, maxUses });
    const join = (token: string, name: string, expectedEpoch = 1) =>
      service.joinByInviteLink({
        token,
        joinerAccountId: `acc-${name}`,
        joinerDeviceId: `dev-${name}`,
        expectedEpoch,
        envelopeId: `join-${name}`,
        commitPayload: Buffer.from(`ext ${name}`),
        groupInfo: Buffer.from(`gi ${name}`),
      });
    const accounts = async () => (await service.getGroup(convId, alice)).members.map((m) => m.accountId).sort();
    const useCount = async (inviteId: string) =>
      (await pool.query<{ use_count: number }>('SELECT use_count FROM groups.invites WHERE id = $1', [inviteId])).rows[0]!.use_count;

    /** Runs `meanwhile` once, right after svc-messaging accepted the next join. */
    const afterAccepted = (meanwhile: () => Promise<unknown>) => {
      const submit = messaging.submitGroupCommit.bind(messaging);
      messaging.submitGroupCommit = async (input) => {
        messaging.submitGroupCommit = submit;
        const res = await submit(input);
        await meanwhile();
        return res;
      };
    };
    /** Makes the next join fail before svc-messaging gets it, with an outcome svc-groups cannot know. */
    const loseNextJoin = (error = new Error('deadline exceeded')) => {
      const submit = messaging.submitGroupCommit.bind(messaging);
      messaging.submitGroupCommit = async () => {
        messaging.submitGroupCommit = submit;
        throw error;
      };
    };

    it('records a join accepted before the link was revoked', async () => {
      const { token, inviteId } = await link(0);
      afterAccepted(() => service.revokeInviteLink({ conversationId: convId, actorAccountId: alice, inviteId }));

      expect(await join(token, 'bob')).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob']);
      expect(await useCount(inviteId)).toBe(1);
      await expect(join(token, 'carol', 2)).rejects.toMatchObject({ code: 'INVITE_REVOKED' });
    });

    it('records a join accepted before the link expired', async () => {
      const { token } = await link(0, nowMs + 1000);
      afterAccepted(async () => {
        nowMs += 2000;
      });

      await join(token, 'bob');
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob']);
    });

    it('refuses a second person before svc-messaging while the first takes the last use', async () => {
      const { token, inviteId } = await link(1);
      afterAccepted(async () => {
        await expect(join(token, 'carol', 2)).rejects.toMatchObject({ code: 'INVITE_EXHAUSTED' });
      });

      await join(token, 'bob');
      expect(messaging.commits.map((c) => c.envelopeId)).toEqual(['join-bob']);
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob']);
      expect(await useCount(inviteId)).toBe(1);
    });

    it.each(['revoked', 'expired'])('completes a half-recorded join on a repeat after the link was %s', async (how) => {
      const { token, inviteId } = await link(1, nowMs + 1000);
      afterAccepted(async () => {
        throw new Error('answer lost');
      });
      await expect(join(token, 'bob')).rejects.toThrow('answer lost');
      if (how === 'revoked') await service.revokeInviteLink({ conversationId: convId, actorAccountId: alice, inviteId });
      else nowMs += 2000;

      expect(await join(token, 'bob')).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob']);
      expect(await useCount(inviteId)).toBe(1);
    });

    it('gives the use back when svc-messaging refuses the join', async () => {
      const { token, inviteId } = await link(1);
      await expect(join(token, 'bob', 7)).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });
      expect(await useCount(inviteId)).toBe(0);

      await join(token, 'carol');
      expect(await accounts()).toEqual(['acc-alice', 'acc-carol']);
    });

    it('keeps the use of a join with an unknown outcome for its repeat', async () => {
      const { token, inviteId } = await link(1);
      loseNextJoin();
      await expect(join(token, 'bob')).rejects.toThrow('deadline exceeded');
      await expect(join(token, 'carol')).rejects.toMatchObject({ code: 'INVITE_EXHAUSTED' });

      await join(token, 'bob');
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob']);
      expect(await useCount(inviteId)).toBe(1);
    });

    it('does not let a join with an unknown outcome through once the link was revoked', async () => {
      const { token, inviteId } = await link(1);
      loseNextJoin();
      await expect(join(token, 'bob')).rejects.toThrow('deadline exceeded');
      await service.revokeInviteLink({ conversationId: convId, actorAccountId: alice, inviteId });

      await expect(join(token, 'bob')).rejects.toMatchObject({ code: 'INVITE_REVOKED' });
      expect(messaging.commits).toEqual([]);
    });

    it('frees the use of a join that never came back after a minute', async () => {
      const { token, inviteId } = await link(1);
      loseNextJoin();
      await expect(join(token, 'bob')).rejects.toThrow('deadline exceeded');
      nowMs += 61_000;

      await join(token, 'carol');
      expect(await accounts()).toEqual(['acc-alice', 'acc-carol']);
      expect(await useCount(inviteId)).toBe(1);
      await expect(join(token, 'bob', 2)).rejects.toMatchObject({ code: 'INVITE_EXHAUSTED' });
    });

    it('counts one use when the first try is recorded while its repeat is being checked', async () => {
      const { token, inviteId } = await link(1);
      const list = identity.listAccountDevicesWithKeys.bind(identity);
      identity.listAccountDevicesWithKeys = async (ids) => {
        identity.listAccountDevicesWithKeys = list;
        await join(token, 'bob');
        return list(ids);
      };

      expect(await join(token, 'bob')).toMatchObject({ epoch: 2 });
      expect(await useCount(inviteId)).toBe(1);
      expect((await pool.query('SELECT 1 FROM groups.invite_reservations')).rowCount).toBe(0);
    });

    it.each(['revoked', 'expired'])('refuses a joiner when the link is %s after the first look at it', async (how) => {
      const { token, inviteId } = await link(0, nowMs + 1000);
      const list = identity.listAccountDevicesWithKeys.bind(identity);
      identity.listAccountDevicesWithKeys = async (ids) => {
        if (how === 'revoked') await service.revokeInviteLink({ conversationId: convId, actorAccountId: alice, inviteId });
        else nowMs += 2000;
        return list(ids);
      };

      await expect(join(token, 'bob')).rejects.toMatchObject({ code: how === 'revoked' ? 'INVITE_REVOKED' : 'INVITE_EXPIRED' });
      expect(messaging.commits).toEqual([]);
    });

    it('gives the use back when a member mailbox is full', async () => {
      const { token, inviteId } = await link(1);
      loseNextJoin(Object.assign(new Error('MAILBOX_FULL'), { code: 8, details: 'MAILBOX_FULL' }));
      await expect(join(token, 'bob')).rejects.toThrow('MAILBOX_FULL');
      expect(await useCount(inviteId)).toBe(0);
    });

    it('holds the use for a minute after the last repeat, not the first try', async () => {
      const { token } = await link(1);
      for (let i = 0; i < 2; i++) {
        loseNextJoin();
        await expect(join(token, 'bob')).rejects.toThrow('deadline exceeded');
        nowMs += 40_000;
      }
      await expect(join(token, 'carol')).rejects.toMatchObject({ code: 'INVITE_EXHAUSTED' });
    });

    it('records an accepted join even when someone else has taken its use since', async () => {
      const { token, inviteId } = await link(1);
      afterAccepted(async () => {
        throw new Error('answer lost');
      });
      await expect(join(token, 'bob')).rejects.toThrow('answer lost');
      nowMs += 61_000;
      await join(token, 'carol', 2);

      await join(token, 'bob');
      expect(await accounts()).toEqual(['acc-alice', 'acc-bob', 'acc-carol']);
      expect(await useCount(inviteId)).toBe(2);
    });

    it('lets nobody into a closed group', async () => {
      const { token } = await link(0);
      await pool.query('UPDATE groups.groups SET closed_at = now() WHERE conversation_id = $1', [convId]);
      await expect(join(token, 'bob')).rejects.toMatchObject({ code: 'GROUP_CLOSED' });
      expect(messaging.commits).toEqual([]);
    });

    it('takes no more uses than the link has when many join at once', async () => {
      const { token, inviteId } = await link(2);
      const names = ['b', 'c', 'd', 'e', 'f'];
      const results = await Promise.allSettled(names.map((n) => join(token, n)));

      const joined = results.filter((r) => r.status === 'fulfilled').length;
      expect(joined).toBe(1); // the others meet the new epoch or the limit
      expect(await accounts()).toHaveLength(2);
      expect(await useCount(inviteId)).toBe(1);
    });
  });

  it('guards groups.groups current_epoch and group_info updates monotonically against out-of-order writes', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const convId = randomUUID();

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi-1'),
    });

    // Simulate a newer commit already persisted at epoch 5.
    await pool.query('UPDATE groups.groups SET current_epoch = 5, group_info = $2 WHERE conversation_id = $1', [
      convId,
      Buffer.from('gi-5'),
    ]);

    // Simulate an out-of-order post-commit write returning an older epoch (3).
    messaging.submitGroupCommit = async () => ({
      conversationId: convId,
      epoch: 3,
      deliveredCount: 1,
    });

    await service.submitGroupCommit({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 2,
      envelopeId: 'stale-commit-3',
      commitPayload: Buffer.from('c-3'),
      groupInfo: Buffer.from('stale-gi-3'),
    });

    const details = await service.getGroup(convId, alice);
    expect(details.epoch).toBe(5);
    expect(details.groupInfo.toString('utf8')).toBe('gi-5');
  });

  it('invokes best-effort calls.evictParticipants on removeMember and leaveGroup (including solo leave)', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    const evictions: Array<{ conversationId: string; deviceIds: string[]; reason: string }> = [];
    const svcWithCalls = new GroupsService({
      pool,
      messaging,
      identity,
      calls: {
        evictParticipants: async (conversationId, deviceIds, reason) => {
          evictions.push({ conversationId, deviceIds, reason });
        },
      },
      now: () => nowMs,
    });

    await svcWithCalls.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi-1'),
    });

    await svcWithCalls.removeMember({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      targetAccountId: bob,
      expectedEpoch: 1,
      envelopeId: 'evict-bob',
      commitPayload: Buffer.from('c-rem'),
      removeDeviceIds: [bobDev],
      groupInfo: Buffer.from('gi-2'),
    });

    await svcWithCalls.leaveGroup({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch: 2,
      envelopeId: 'evict-alice-solo',
      commitPayload: Buffer.alloc(0),
      removeDeviceIds: [aliceDev],
      groupInfo: Buffer.alloc(0),
    });

    expect(evictions).toEqual([
      { conversationId: convId, deviceIds: [bobDev], reason: 'removed' },
      { conversationId: convId, deviceIds: [aliceDev], reason: 'left_group' },
    ]);
  });

  it('allows non-admin MEMBER to add and remove own linked devices (even after revocation) and rejects other Accounts', async () => {
    const alice = randomUUID();
    const aliceDev = randomUUID();
    const bob = randomUUID();
    const bobDev1 = randomUUID();
    const bobDev2 = randomUUID();
    const convId = randomUUID();

    identity.register(bob, bobDev1);
    identity.register(bob, bobDev2);
    identity.register(alice, aliceDev);

    await service.createGroup({
      conversationId: convId,
      creatorAccountId: alice,
      creatorDeviceId: aliceDev,
      initialEpoch: 1,
      members: [{ accountId: bob, deviceId: bobDev1 }],
      welcomes: [],
      encryptedMetadata: Buffer.from('meta'),
      groupInfo: Buffer.from('gi-1'),
    });

    // Non-admin Bob adds his own Linked Device bobDev2.
    const added = await service.addOwnDevice({
      conversationId: convId,
      actorAccountId: bob,
      actorDeviceId: bobDev1,
      targetDeviceId: bobDev2,
      expectedEpoch: 1,
      envelopeId: 'env-bob-add-own',
      commitPayload: Buffer.from('c-add-own'),
      welcome: { envelopeId: 'w-bob-2', recipientDeviceId: bobDev2, payload: Buffer.from('w-payload') },
      groupInfo: Buffer.from('gi-2'),
    });
    expect(added.epoch).toBe(2);

    // Non-admin Bob cannot add Alice's device.
    await expect(
      service.addOwnDevice({
        conversationId: convId,
        actorAccountId: bob,
        actorDeviceId: bobDev1,
        targetDeviceId: aliceDev,
        expectedEpoch: 2,
        envelopeId: 'env-bob-add-alice',
        commitPayload: Buffer.from('c-bad'),
        welcome: { envelopeId: 'w-bad', recipientDeviceId: aliceDev, payload: Buffer.from('w-bad') },
        groupInfo: Buffer.from('gi-bad'),
      }),
    ).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });

    // Simulate bobDev2 already revoked in svc-identity (self-logout): removeOwnDevice still succeeds via svc-messaging membership.
    identity.devices.set(bob, (identity.devices.get(bob) ?? []).filter((d) => d.deviceId !== bobDev2));
    const removed = await service.removeOwnDevice({
      conversationId: convId,
      actorAccountId: bob,
      actorDeviceId: bobDev1,
      targetDeviceId: bobDev2,
      expectedEpoch: 2,
      envelopeId: 'env-bob-rem-own',
      commitPayload: Buffer.from('c-rem-own'),
      groupInfo: Buffer.from('gi-3'),
    });
    expect(removed.epoch).toBe(3);

    // Non-admin Bob cannot remove Alice's device.
    await expect(
      service.removeOwnDevice({
        conversationId: convId,
        actorAccountId: bob,
        actorDeviceId: bobDev1,
        targetDeviceId: aliceDev,
        expectedEpoch: 3,
        envelopeId: 'env-bob-rem-alice',
        commitPayload: Buffer.from('c-rem-bad'),
        groupInfo: Buffer.from('gi-rem-bad'),
      }),
    ).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
  });

  describe('a change svc-messaging accepted but svc-groups did not record', () => {
    const alice = 'acc-alice';
    const aliceDev = 'dev-alice';
    const bob = 'acc-bob';
    const bobDev = 'dev-bob';
    const carol = 'acc-carol';
    const carolDev = 'dev-carol';
    let convId: string;
    let evicted: Array<{ deviceIds: string[]; reason: string }>;

    beforeEach(async () => {
      convId = randomUUID();
      evicted = [];
      for (const [acc, dev] of [[alice, aliceDev], [bob, bobDev], [carol, carolDev]] as const) identity.register(acc, dev);
      service = new GroupsService({
        pool,
        messaging,
        identity,
        calls: {
          evictParticipants: async (_conversationId, deviceIds, reason) => {
            evicted.push({ deviceIds, reason });
          },
        },
        now: () => nowMs,
      });
      await service.createGroup({
        conversationId: convId,
        creatorAccountId: alice,
        creatorDeviceId: aliceDev,
        initialEpoch: 1,
        members: [{ accountId: bob, deviceId: bobDev }],
        welcomes: [],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi1'),
      });
    });

    /** Runs `change` with the svc-groups database lost right after svc-messaging accepted the commit. */
    const halfRecord = async (change: () => Promise<unknown>) => {
      const submit = messaging.submitGroupCommit.bind(messaging);
      const connect = pool.connect;
      messaging.submitGroupCommit = async (input) => {
        const res = await submit(input);
        pool.connect = (async () => {
          throw new Error('database lost');
        }) as typeof pool.connect;
        return res;
      };
      try {
        await expect(change()).rejects.toThrow('database lost');
      } finally {
        pool.connect = connect;
        messaging.submitGroupCommit = submit;
      }
    };

    const base = (envelopeId: string, expectedEpoch = 1) => ({
      conversationId: convId,
      actorAccountId: alice,
      actorDeviceId: aliceDev,
      expectedEpoch,
      envelopeId,
      commitPayload: Buffer.from(`commit ${envelopeId}`),
      groupInfo: Buffer.from(`gi ${envelopeId}`),
    });
    const addCarol = () => ({ ...base('add'), welcomes: [], addMembers: [{ accountId: carol, deviceId: carolDev }] });
    const removeBob = () => ({ ...base('remove'), targetAccountId: bob, removeDeviceIds: [bobDev] });
    const bobLeaves = () => ({ ...base('leave'), actorAccountId: bob, actorDeviceId: bobDev, removeDeviceIds: [bobDev] });
    const accounts = async (viewer = alice) => (await service.getGroup(convId, viewer)).members.map((m) => m.accountId).sort();

    it('completes adding members when the same request is repeated', async () => {
      await halfRecord(() => service.addMembers(addCarol()));
      expect(await accounts()).toEqual([alice, bob]);

      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob, carol]);
      expect(await service.getGroup(convId, alice)).toMatchObject({ epoch: 2, groupInfo: Buffer.from('gi add') });
      expect(messaging.commits).toHaveLength(1);
      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
    });

    it('completes removing a member, and removes them from the call', async () => {
      await halfRecord(() => service.removeMember(removeBob()));

      expect(await service.removeMember(removeBob())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice]);
      expect(evicted).toEqual([{ deviceIds: [bobDev], reason: 'removed' }]);
    });

    it('completes leaving a group', async () => {
      await halfRecord(() => service.leaveGroup(bobLeaves()));

      expect(await service.leaveGroup(bobLeaves())).toMatchObject({ epoch: 2, groupClosed: false });
      expect(await accounts()).toEqual([alice]);
      expect(evicted).toEqual([{ deviceIds: [bobDev], reason: 'left_group' }]);
    });

    it('promotes the next admin when the only admin leaves on the repeat', async () => {
      const leave = () => ({ ...base('leave'), removeDeviceIds: [aliceDev] });
      await halfRecord(() => service.leaveGroup(leave()));

      expect(await service.leaveGroup(leave())).toMatchObject({ epoch: 2, promotedAdminAccountId: bob });
      expect(await accounts(bob)).toEqual([bob]);
    });

    it('completes a key update', async () => {
      await halfRecord(() => service.submitGroupCommit(base('update')));

      expect(await service.submitGroupCommit(base('update'))).toMatchObject({ epoch: 2 });
      expect(await service.getGroup(convId, alice)).toMatchObject({ epoch: 2, groupInfo: Buffer.from('gi update') });
    });

    it('completes linking and unlinking an own device', async () => {
      const laptop = 'dev-alice-laptop';
      identity.register(alice, laptop);
      const link = () => ({
        ...base('link'),
        targetDeviceId: laptop,
        welcome: { envelopeId: 'w-laptop', recipientDeviceId: laptop, payload: Buffer.from('w') },
      });
      const unlink = () => ({ ...base('unlink', 2), targetDeviceId: laptop });

      await halfRecord(() => service.addOwnDevice(link()));
      expect(await service.addOwnDevice(link())).toMatchObject({ epoch: 2 });
      expect(await service.getGroup(convId, alice)).toMatchObject({ epoch: 2 });

      await halfRecord(() => service.removeOwnDevice(unlink()));
      expect(await service.removeOwnDevice(unlink())).toMatchObject({ epoch: 3 });
      expect(await service.getGroup(convId, alice)).toMatchObject({ epoch: 3 });
    });

    it('completes joining by a single-use link and counts the use once', async () => {
      const { token } = await service.createInviteLink({ conversationId: convId, actorAccountId: alice, expiresAtMs: 0, maxUses: 1 });
      const join = () => ({
        token,
        joinerAccountId: carol,
        joinerDeviceId: carolDev,
        expectedEpoch: 1,
        envelopeId: 'join',
        commitPayload: Buffer.from('ext'),
        groupInfo: Buffer.from('gi join'),
      });
      await halfRecord(() => service.joinByInviteLink(join()));

      expect(await service.joinByInviteLink(join())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob, carol]);
      expect((await service.getGroup(convId, alice)).activeInvites).toMatchObject([{ useCount: 1 }]);
    });

    it('completes a change accepted while its sender was an admin, even if they are not one any more', async () => {
      await halfRecord(() => service.addMembers(addCarol()));
      await pool.query(`UPDATE groups.members SET role = 'MEMBER' WHERE conversation_id = $1 AND account_id = $2`, [convId, alice]);

      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob, carol]);
    });

    it('refuses a different request that reuses the id of an accepted change', async () => {
      // Bob is not an admin: an accepted key update must not open the way to an admin change.
      const byBob = { ...base('shared'), actorAccountId: bob, actorDeviceId: bobDev };
      await halfRecord(() => service.submitGroupCommit(byBob));

      await expect(
        service.addMembers({ ...byBob, welcomes: [], addMembers: [{ accountId: carol, deviceId: carolDev }] }),
      ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
      await expect(
        service.removeMember({ ...byBob, targetAccountId: alice, removeDeviceIds: [aliceDev] }),
      ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
      expect(await accounts()).toEqual([alice, bob]);
    });

    it.each([
      ['in the same group', false],
      ['in another group', true],
    ])('records a change although someone used its id %s first', async (_name, elsewhere) => {
      // Every member receives the id with the commit, so Bob can use it before the change is recorded.
      const bobsGroup = randomUUID();
      await service.createGroup({
        conversationId: bobsGroup,
        creatorAccountId: bob,
        creatorDeviceId: bobDev,
        initialEpoch: 1,
        members: [],
        welcomes: [],
        encryptedMetadata: Buffer.from('meta'),
        groupInfo: Buffer.from('gi1'),
      });
      await halfRecord(() => service.addMembers(addCarol()));
      await service.submitGroupCommit({
        ...base('add', elsewhere ? 1 : 2),
        conversationId: elsewhere ? bobsGroup : convId,
        actorAccountId: bob,
        actorDeviceId: bobDev,
        commitPayload: Buffer.from('bob'),
        groupInfo: Buffer.from('gi bob'),
      });

      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob, carol]);
    });

    it('does not answer a different request with the result of a recorded one', async () => {
      await service.submitGroupCommit(base('shared'));

      await expect(
        service.addMembers({ ...base('shared'), welcomes: [], addMembers: [{ accountId: carol, deviceId: carolDev }] }),
      ).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });
    });

    it('still answers a repeat of a change recorded before digests were kept', async () => {
      await service.addMembers(addCarol());
      await pool.query(`UPDATE groups.commit_idempotency SET request_digest = ''`);
      messaging.accepted.clear();

      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
      expect(messaging.commits).toHaveLength(1);
    });

    it.each([
      ['another payload', { commitPayload: Buffer.from('other') }],
      ['another member', { addMembers: [{ accountId: 'acc-mallory', deviceId: 'dev-mallory' }] }],
      ['another group info', { groupInfo: Buffer.from('other') }],
      ['another account', { actorAccountId: bob }],
      ['another device', { actorDeviceId: bobDev }],
    ])('does not complete a repeat with %s', async (_name, change) => {
      await halfRecord(() => service.addMembers(addCarol()));

      await expect(service.addMembers({ ...addCarol(), ...change })).rejects.toBeInstanceOf(GroupsError);
      expect(await accounts()).toEqual([alice, bob]);
    });

    it('does not bring back a member who was removed before the repeat came', async () => {
      await halfRecord(() => service.addMembers(addCarol()));
      await messaging.submitGroupCommit({ ...base('later', 2), senderDeviceId: aliceDev, addMembers: [], removeDeviceIds: [carolDev] });

      expect(await service.addMembers(addCarol())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob]);
    });

    it('does not remove a member who was added again before the repeat came', async () => {
      await halfRecord(() => service.removeMember(removeBob()));
      const bobPhone = 'dev-bob-new';
      identity.register(bob, bobPhone);
      await service.addMembers({ ...base('again', 2), welcomes: [], addMembers: [{ accountId: bob, deviceId: bobPhone }] });

      expect(await service.removeMember(removeBob())).toMatchObject({ epoch: 2 });
      expect(await accounts()).toEqual([alice, bob]);
      expect(await service.getGroup(convId, alice)).toMatchObject({ epoch: 3, groupInfo: Buffer.from('gi again') });
      expect(evicted).toEqual([]);
    });

    it('does not take out a member who left and was added again before the repeat came', async () => {
      await halfRecord(() => service.leaveGroup(bobLeaves()));
      await service.addMembers({ ...base('again', 2), welcomes: [], addMembers: [{ accountId: bob, deviceId: bobDev }] });

      expect(await service.leaveGroup(bobLeaves())).toMatchObject({ epoch: 2, groupClosed: false });
      expect(await accounts()).toEqual([alice, bob]);
      expect(evicted).toEqual([]);
    });

    it('does not let in a joiner who was removed before the repeat came', async () => {
      const { token } = await service.createInviteLink({ conversationId: convId, actorAccountId: alice, expiresAtMs: 0, maxUses: 0 });
      const join = () => ({
        token,
        joinerAccountId: carol,
        joinerDeviceId: carolDev,
        expectedEpoch: 1,
        envelopeId: 'join',
        commitPayload: Buffer.from('ext'),
        groupInfo: Buffer.from('gi join'),
      });
      await halfRecord(() => service.joinByInviteLink(join()));
      await messaging.submitGroupCommit({ ...base('later', 2), senderDeviceId: aliceDev, addMembers: [], removeDeviceIds: [carolDev] });

      await expect(service.joinByInviteLink(join())).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(await accounts()).toEqual([alice, bob]);
    });

    it('records a change once when repeats arrive together', async () => {
      const { token } = await service.createInviteLink({ conversationId: convId, actorAccountId: alice, expiresAtMs: 0, maxUses: 5 });
      const join = () => ({
        token,
        joinerAccountId: carol,
        joinerDeviceId: carolDev,
        expectedEpoch: 1,
        envelopeId: 'join',
        commitPayload: Buffer.from('ext'),
        groupInfo: Buffer.from('gi join'),
      });
      await halfRecord(() => service.joinByInviteLink(join()));

      // All three must find the change unrecorded before any of them records it.
      let waiting = 0;
      let release = () => {};
      const allFound = new Promise<void>((resolve) => (release = resolve));
      const find = messaging.findAcceptedCommit.bind(messaging);
      messaging.findAcceptedCommit = async (input) => {
        const found = await find(input);
        if (++waiting === 3) release();
        await allFound;
        return found;
      };
      const results = await Promise.all([join(), join(), join()].map((j) => service.joinByInviteLink(j)));
      expect(results.map((r) => r.epoch)).toEqual([2, 2, 2]);
      expect((await service.getGroup(convId, alice)).activeInvites).toMatchObject([{ useCount: 1 }]);
    });
  });
});
