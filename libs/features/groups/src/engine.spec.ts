import {
  GroupsApiError,
  type GroupDetailsDto,
  type GroupsApi,
  type KeysApi,
  type MediaApi,
  type MessagingApi,
} from '@wisetalk/client-api';
import type {
  MessageStore,
  MlsStateStore,
  StoredConversation,
  StoredMessage,
} from '@wisetalk/client-store';
import { describe, expect, it, vi } from 'vitest';
import { GroupsEngine, type GroupsCrypto } from './engine';
import { parseInviteUrl } from './invite-url';

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function createMemoryMessageStore(): MessageStore {
  const conversations = new Map<string, StoredConversation>();
  const messages = new Map<string, StoredMessage>();
  return {
    async upsertConversation(c) {
      conversations.set(c.conversationId, structuredClone(c));
    },
    async listConversations() {
      return [...conversations.values()];
    },
    async getConversation(id) {
      return conversations.get(id) ?? null;
    },
    async saveMessage(m) {
      messages.set(m.messageId, structuredClone(m));
    },
    async getMessage(id) {
      return messages.get(id) ?? null;
    },
    async listMessages(convId) {
      return [...messages.values()].filter((m) => m.conversationId === convId);
    },
    async updateReceipt() {
      return undefined;
    },
    async updateMediaTransferState() {
      return undefined;
    },
    async bufferPreWelcome() {
      return undefined;
    },
    async drainPreWelcome() {
      return [];
    },
    async clearAll() {
      conversations.clear();
      messages.clear();
    },
  };
}

function createMemoryMlsStateStore(): MlsStateStore {
  let blob: Uint8Array | null = null;
  return {
    async save(state) {
      blob = new Uint8Array(state);
    },
    async load() {
      return blob;
    },
    async clear() {
      blob = null;
    },
  };
}

/** Deterministic fake crypto implementing the `GroupsCrypto` contract for fast unit tests. */
function createFakeCrypto() {
  let keyCounter = 1;
  let currentEpoch = 1;
  const alicePub = new Uint8Array(32).fill(1);
  const bobPub = new Uint8Array(32).fill(2);
  const charliePub = new Uint8Array(32).fill(3);

  const groupIdBytes = Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd]);
  const encryptedAppMessages: Uint8Array[] = [];

  // Reversible XOR-with-first-key-byte AEAD stub so encrypt/decrypt verifies key matching
  const xorWithKey = (key: Uint8Array, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(data.length + 1);
    out[0] = key[0];
    for (let i = 0; i < data.length; i++) out[i + 1] = data[i] ^ key[0];
    return out;
  };

  const crypto: GroupsCrypto = {
    createGroup: vi.fn(async (kps: Uint8Array[]) => ({
      groupId: groupIdBytes,
      epoch: kps.length > 0 ? 1 : 0,
      ...(kps.length > 0 ? { welcome: Uint8Array.from([9, 9, 9]) } : {}),
      groupInfo: Uint8Array.from([7, 7, 7]),
    })),
    stageAddMembers: vi.fn(async () => ({
      commit: Uint8Array.from([1, 2, 3]),
      welcome: Uint8Array.from([4, 5, 6]),
      groupInfo: Uint8Array.from([7, 8, 9]),
      newEpoch: currentEpoch + 1,
    })),
    stageRemoveMembers: vi.fn(async () => ({
      commit: Uint8Array.from([2, 2, 2]),
      groupInfo: Uint8Array.from([8, 8, 8]),
      newEpoch: currentEpoch + 1,
    })),
    stageSelfUpdate: vi.fn(async () => ({
      commit: Uint8Array.from([3, 3, 3]),
      groupInfo: Uint8Array.from([6, 6, 6]),
      newEpoch: currentEpoch + 1,
    })),
    mergePendingCommit: vi.fn(async () => {
      currentEpoch += 1;
      return { epoch: currentEpoch, groupInfo: Uint8Array.from([7, 7, currentEpoch]) };
    }),
    clearPendingCommit: vi.fn(async () => undefined),
    joinGroupByExternalCommit: vi.fn(async () => ({
      groupId: groupIdBytes,
      commit: Uint8Array.from([5, 5, 5]),
      epoch: currentEpoch + 1,
      groupInfo: Uint8Array.from([5, 6, 7]),
    })),
    listGroupMembers: vi.fn(async () => [
      { leafIndex: 0, identityPublicKey: alicePub },
      { leafIndex: 1, identityPublicKey: bobPub },
      { leafIndex: 2, identityPublicKey: charliePub },
    ]),
    groupEpoch: vi.fn(async () => currentEpoch),
    encryptMessage: vi.fn(async (_gid: Uint8Array, plaintext: Uint8Array) => {
      encryptedAppMessages.push(new Uint8Array(plaintext));
      return { ciphertext: plaintext, epoch: currentEpoch };
    }),
    exportDeviceState: vi.fn(async () => Uint8Array.from([42])),
    generateGroupMetaKey: vi.fn(async () => {
      const k = new Uint8Array(32).fill(keyCounter);
      keyCounter += 1;
      return k;
    }),
    encryptGroupMetadata: vi.fn(async (key: Uint8Array, _cid: string, _ver: number, plain: Uint8Array) =>
      xorWithKey(key, plain),
    ),
    decryptGroupMetadata: vi.fn(async (key: Uint8Array, _cid: string, _ver: number, ct: Uint8Array) => {
      if (ct[0] !== key[0]) throw new Error('AEAD tag mismatch');
      const out = new Uint8Array(ct.length - 1);
      for (let i = 0; i < out.length; i++) out[i] = ct[i + 1] ^ key[0];
      return out;
    }),
    encryptMediaBlob: vi.fn(async (plain: Uint8Array) => ({
      blobKey: new Uint8Array(32).fill(0x55),
      salt: new Uint8Array(16).fill(0x66),
      ciphertext: plain,
      ciphertextSha256: new Uint8Array(32).fill(0x77),
      chunkSize: 65536,
    })),
  };

  return { crypto, alicePub, bobPub, charliePub, groupIdHex: bytesToHex(groupIdBytes), encryptedAppMessages };
}

function makeGroupDetails(
  conversationId: string,
  encryptedMetadata: string,
  overrides: Partial<GroupDetailsDto> = {},
): GroupDetailsDto {
  return {
    conversationId,
    epoch: 1,
    metaVersion: 1,
    encryptedMetadata,
    groupInfo: toBase64(Uint8Array.from([7, 7, 7])),
    members: [
      {
        accountId: 'acc-alice',
        role: 'ADMIN',
        joinedAtMs: 1000,
        devices: [{ deviceId: 'dev-alice', identityPublicKey: toBase64(new Uint8Array(32).fill(1)) }],
      },
      {
        accountId: 'acc-bob',
        role: 'MEMBER',
        joinedAtMs: 1000,
        devices: [{ deviceId: 'dev-bob', identityPublicKey: toBase64(new Uint8Array(32).fill(2)) }],
      },
      {
        accountId: 'acc-charlie',
        role: 'MEMBER',
        joinedAtMs: 1000,
        devices: [{ deviceId: 'dev-charlie', identityPublicKey: toBase64(new Uint8Array(32).fill(3)) }],
      },
    ],
    activeInvites: [],
    closed: false,
    createdAtMs: 1000,
    ...overrides,
  };
}

describe('GroupsEngine', () => {
  function setup() {
    const fake = createFakeCrypto();
    const messageStore = createMemoryMessageStore();
    const mlsStateStore = createMemoryMlsStateStore();
    let latestServerGroup: GroupDetailsDto | null = null;
    const onGroupChanged = vi.fn();
    const syncMailbox = vi.fn(async () => undefined);
    const sleep = vi.fn(async (_ms: number) => undefined);

    const groupsApi: GroupsApi = {
      createGroup: vi.fn(async (_tok, req) => {
        latestServerGroup = makeGroupDetails(req.conversationId, req.encryptedMetadata, {
          epoch: req.initialEpoch ?? 0,
        });
        return latestServerGroup;
      }),
      listMyGroups: vi.fn(async () => ({ groups: [] })),
      getGroup: vi.fn(async () => {
        if (!latestServerGroup) throw new GroupsApiError('GROUP_NOT_FOUND', 404);
        return latestServerGroup;
      }),
      addMembers: vi.fn(async (_tok, cid, req) => {
        if (latestServerGroup) {
          latestServerGroup = { ...latestServerGroup, epoch: req.expectedEpoch + 1 };
        }
        return { conversationId: cid, epoch: req.expectedEpoch + 1, deliveredCount: 1 };
      }),
      removeMember: vi.fn(async (_tok, cid, targetAccountId, req) => {
        if (latestServerGroup) {
          latestServerGroup = {
            ...latestServerGroup,
            epoch: req.expectedEpoch + 1,
            members: latestServerGroup.members.filter((m) => m.accountId !== targetAccountId),
          };
        }
        return { conversationId: cid, epoch: req.expectedEpoch + 1, deliveredCount: 1 };
      }),
      leaveGroup: vi.fn(async (_tok, cid, req) => ({
        conversationId: cid,
        epoch: req.expectedEpoch + 1,
        promotedAdminAccountId: 'acc-bob',
        groupClosed: false,
      })),
      updateMemberRole: vi.fn(async (_tok, cid, targetAccountId, role) => {
        if (latestServerGroup) {
          latestServerGroup = {
            ...latestServerGroup,
            members: latestServerGroup.members.map((m) => (m.accountId === targetAccountId ? { ...m, role } : m)),
          };
        }
        return { conversationId: cid, targetAccountId, role };
      }),
      updateGroupMetadata: vi.fn(async (_tok, cid, req) => {
        const nextVer = req.expectedMetaVersion + 1;
        if (latestServerGroup) {
          latestServerGroup = {
            ...latestServerGroup,
            metaVersion: nextVer,
            encryptedMetadata: req.encryptedMetadata,
          };
        }
        return { conversationId: cid, metaVersion: nextVer };
      }),
      submitGroupCommit: vi.fn(async (_tok, cid, req) => ({
        conversationId: cid,
        epoch: req.expectedEpoch + 1,
        deliveredCount: 1,
      })),
      createInviteLink: vi.fn(async () => ({
        inviteId: 'inv-1',
        token: 'tok-invite-1',
        expiresAtMs: 0,
        maxUses: 0,
      })),
      revokeInviteLink: vi.fn(async (_tok, _cid, inviteId) => ({
        inviteId,
        revokedAtMs: 9000,
      })),
      previewInviteLink: vi.fn(async () => {
        if (!latestServerGroup) throw new GroupsApiError('INVITE_NOT_FOUND', 404);
        return {
          conversationId: latestServerGroup.conversationId,
          encryptedMetadata: latestServerGroup.encryptedMetadata,
          metaVersion: latestServerGroup.metaVersion,
          memberCount: latestServerGroup.members.length,
          groupInfo: latestServerGroup.groupInfo,
          currentEpoch: latestServerGroup.epoch,
          alreadyMember: false,
        };
      }),
      joinByInviteLink: vi.fn(async (_tok, _inviteTok, req) => {
        if (!latestServerGroup) throw new GroupsApiError('INVITE_NOT_FOUND', 404);
        latestServerGroup = {
          ...latestServerGroup,
          epoch: req.expectedEpoch + 1,
          members: [
            ...latestServerGroup.members,
            {
              accountId: 'acc-dave',
              role: 'MEMBER',
              joinedAtMs: 5000,
              devices: [{ deviceId: 'dev-dave', identityPublicKey: toBase64(new Uint8Array(32).fill(4)) }],
            },
          ],
        };
        return latestServerGroup;
      }),
    };

    const keysApi: KeysApi = {
      publish: vi.fn(async () => ({ available: 10 })),
      count: vi.fn(async () => ({ available: 10, hasLastResort: true })),
      claim: vi.fn(async (_tok, deviceId) => ({
        package: new TextEncoder().encode(`kp-${deviceId}`),
        lastResort: false,
      })),
    };

    const messagingApi: MessagingApi = {
      createConversation: vi.fn(async () => ({ conversationId: fake.groupIdHex, epoch: 1 })),
      submitCommit: vi.fn(async () => ({ conversationId: fake.groupIdHex, epoch: 2, deliveredCount: 1 })),
      sendMessageEnvelope: vi.fn(async (_tok, _cid, req) => ({ envelopeId: req.envelopeId, deliveredCount: 2 })),
      fetchMailbox: vi.fn(async () => ({ envelopes: [], hasMore: false })),
      ackMailbox: vi.fn(async () => ({ deletedCount: 0 })),
    };

    const mediaApi: MediaApi = {
      initUpload: vi.fn(async () => ({
        blobId: 'blob-avatar-99',
        uploadMode: 'single' as const,
        uploadUrl: 'https://s3.local/put/blob-avatar-99',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
      getUploadPartUrls: vi.fn(async () => ({ urls: [] })),
      getUploadStatus: vi.fn(async () => ({
        blobId: 'blob-avatar-99',
        uploadState: 'ready' as const,
        uploadMode: 'single' as const,
        uploadedParts: [],
      })),
      completeUpload: vi.fn(async () => ({
        blobId: 'blob-avatar-99',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
      abortUpload: vi.fn(async () => undefined),
      getDownloadUrl: vi.fn(async () => ({
        downloadUrl: 'https://s3.local/get/blob-avatar-99',
        ciphertextSizeBytes: 10,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
      putPresignedUrl: vi.fn(async () => ({ etag: '"etag-1"' })),
      getPresignedUrl: vi.fn(async () => new Uint8Array([1, 2, 3])),
    };

    const engine = new GroupsEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      groupsApi,
      keysApi,
      messagingApi,
      mediaApi,
      messageStore,
      mlsStateStore,
      crypto: fake.crypto,
      syncMailbox,
      onGroupChanged,
      now: () => 2000,
      sleep,
    });

    return {
      engine,
      fake,
      groupsApi,
      keysApi,
      messagingApi,
      mediaApi,
      messageStore,
      mlsStateStore,
      onGroupChanged,
      syncMailbox,
      sleep,
      getServerGroup: () => latestServerGroup,
      setServerGroup: (g: GroupDetailsDto) => {
        latestServerGroup = g;
      },
    };
  }

  it('creates a group, encrypts metadata, persists StoredConversation, and broadcasts group_meta_key', async () => {
    const { engine, fake, groupsApi, keysApi, messagingApi, messageStore, onGroupChanged } = setup();

    const conv = await engine.createGroup({
      title: 'Weekend Trip',
      description: 'Carpathians',
      members: [
        { accountId: 'acc-bob', deviceIds: ['dev-bob'] },
        { accountId: 'acc-charlie', deviceIds: ['dev-charlie'] },
      ],
    });

    expect(keysApi.claim).toHaveBeenCalledTimes(2);
    expect(groupsApi.createGroup).toHaveBeenCalledTimes(1);
    expect(conv.kind).toBe('group');
    expect(conv.group?.title).toBe('Weekend Trip');
    expect(conv.group?.description).toBe('Carpathians');
    expect(conv.group?.metaVersion).toBe(1);
    expect(conv.group?.myRole).toBe('ADMIN');
    expect(conv.group?.removed).toBe(false);
    expect(conv.group?.groupMetaKeyHex).toHaveLength(64);
    expect(await messageStore.getConversation(conv.conversationId)).toEqual(conv);
    expect(onGroupChanged).toHaveBeenCalledWith(conv);

    // Must broadcast group_meta_key so peers can decrypt metadata
    expect(messagingApi.sendMessageEnvelope).toHaveBeenCalled();
    const decodedPayloads = fake.encryptedAppMessages.map((b) => JSON.parse(new TextDecoder().decode(b)));
    expect(decodedPayloads.some((p) => p.type === 'group_meta_key' && p.groupMetaKeyHex === conv.group?.groupMetaKeyHex)).toBe(true);
  });

  it('retries removeMember on 409 EPOCH_CONFLICT (clearPendingCommit -> syncMailbox), maps accountId -> leafIndex, and rotates groupMetaKey', async () => {
    const { engine, fake, groupsApi, syncMailbox } = setup();
    const created = await engine.createGroup({
      title: 'Before Removal',
      members: [
        { accountId: 'acc-bob', deviceIds: ['dev-bob'] },
        { accountId: 'acc-charlie', deviceIds: ['dev-charlie'] },
      ],
    });
    const oldMetaKeyHex = created.group!.groupMetaKeyHex!;

    // First removeMember call fails with 409 EPOCH_CONFLICT, second succeeds
    const originalRemove = groupsApi.removeMember;
    let calls = 0;
    groupsApi.removeMember = vi.fn(async (tok, cid, target, req) => {
      calls += 1;
      if (calls === 1) throw new GroupsApiError('EPOCH_CONFLICT', 409);
      return originalRemove(tok, cid, target, req);
    });

    const updated = await engine.removeMember(created.conversationId, 'acc-charlie');

    expect(calls).toBe(2);
    expect(fake.crypto.clearPendingCommit).toHaveBeenCalledTimes(1);
    expect(syncMailbox).toHaveBeenCalledTimes(1);
    // Charlie's pubkey maps to leafIndex 2
    expect(fake.crypto.stageRemoveMembers).toHaveBeenCalledWith(expect.any(Uint8Array), [2]);
    expect(fake.crypto.mergePendingCommit).toHaveBeenCalledTimes(1);
    // groupMetaKey MUST rotate and metadata MUST re-encrypt at metaVersion 2
    expect(updated.group?.groupMetaKeyHex).not.toBe(oldMetaKeyHex);
    expect(updated.group?.metaVersion).toBe(2);
    expect(groupsApi.updateGroupMetadata).toHaveBeenCalledTimes(1);

    const decodedPayloads = fake.encryptedAppMessages.map((b) => JSON.parse(new TextDecoder().decode(b)));
    expect(
      decodedPayloads.some(
        (p) => p.type === 'group_meta_key' && p.groupMetaKeyHex === updated.group?.groupMetaKeyHex,
      ),
    ).toBe(true);
  });

  it('creates an invite link with #metaKey locally, previews without leaking #metaKey, joins via External Commit with EPOCH_CONFLICT retry, and rotates key on revoke', async () => {
    const { engine, groupsApi, fake } = setup();
    const created = await engine.createGroup({
      title: 'Secret Club',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });
    const initialKeyHex = created.group!.groupMetaKeyHex!;

    const invite = await engine.createInviteLink(created.conversationId);
    const parsed = parseInviteUrl(invite.inviteUrl);
    expect(parsed).not.toBeNull();
    expect(parsed!.token).toBe('tok-invite-1');
    expect(bytesToHex(parsed!.groupMetaKey)).toBe(initialKeyHex);

    // Preview decrypts title locally and NEVER passes #fragment to groupsApi.previewInviteLink
    const preview = await engine.previewInviteLink(invite.inviteUrl);
    expect(preview.title).toBe('Secret Club');
    expect(groupsApi.previewInviteLink).toHaveBeenCalledWith('tok-alice', 'tok-invite-1');

    // Join via External Commit retries once on EPOCH_CONFLICT
    const originalJoin = groupsApi.joinByInviteLink;
    let joinCalls = 0;
    groupsApi.joinByInviteLink = vi.fn(async (tok, invTok, req) => {
      joinCalls += 1;
      if (joinCalls === 1) throw new GroupsApiError('EPOCH_CONFLICT', 409);
      return originalJoin(tok, invTok, req);
    });

    const joinedConv = await engine.joinByInviteLink(invite.inviteUrl);
    expect(joinCalls).toBe(2);
    expect(fake.crypto.joinGroupByExternalCommit).toHaveBeenCalledTimes(2);
    expect(fake.crypto.mergePendingCommit).toHaveBeenCalledTimes(1);
    expect(joinedConv.group?.title).toBe('Secret Club');
    expect(groupsApi.joinByInviteLink).toHaveBeenCalledWith('tok-alice', 'tok-invite-1', expect.any(Object));

    // Revoke rotates groupMetaKey and re-encrypts metadata
    const afterRevoke = await engine.revokeInviteLink(created.conversationId, invite.inviteId);
    expect(groupsApi.revokeInviteLink).toHaveBeenCalledWith('tok-alice', created.conversationId, invite.inviteId);
    expect(afterRevoke.group?.groupMetaKeyHex).not.toBe(initialKeyHex);
    expect(afterRevoke.group?.metaVersion).toBe(2);
  });

  it('uploads an encrypted M5 avatar and updates group metadata', async () => {
    const { engine, mediaApi, groupsApi } = setup();
    const created = await engine.createGroup({
      title: 'Old Title',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });

    const updated = await engine.updateMetadata(created.conversationId, {
      title: 'New Title',
      description: 'Updated desc',
      avatar: { bytes: Uint8Array.from([1, 2, 3, 4]), mimeType: 'image/jpeg' },
    });

    expect(mediaApi.initUpload).toHaveBeenCalledTimes(1);
    expect(mediaApi.putPresignedUrl).toHaveBeenCalledTimes(1);
    expect(mediaApi.completeUpload).toHaveBeenCalledTimes(1);
    expect(groupsApi.updateGroupMetadata).toHaveBeenCalledTimes(1);
    expect(updated.group?.title).toBe('New Title');
    expect(updated.group?.description).toBe('Updated desc');
    expect(updated.group?.avatarBlobRef).toBe('blob-avatar-99');
    expect(updated.group?.avatarKeyHex).toHaveLength(64);
    expect(updated.group?.metaVersion).toBe(2);
  });

  it('leaves a group with self-update commit, marks local group as removed, and supports setMemberRole', async () => {
    const { engine, groupsApi, messageStore } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });

    const promoted = await engine.setMemberRole(created.conversationId, 'acc-bob', 'ADMIN');
    expect(groupsApi.updateMemberRole).toHaveBeenCalledWith('tok-alice', created.conversationId, 'acc-bob', 'ADMIN');
    expect(promoted.group?.members.find((m) => m.accountId === 'acc-bob')?.role).toBe('ADMIN');

    const left = await engine.leaveGroup(created.conversationId);
    expect(left).toEqual({ promotedAdminAccountId: 'acc-bob', groupClosed: false });
    const stored = await messageStore.getConversation(created.conversationId);
    expect(stored?.group?.removed).toBe(true);
  });

  it('marks group removed when refreshGroup receives 403 NOT_A_MEMBER', async () => {
    const { engine, groupsApi, messageStore } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });

    groupsApi.getGroup = vi.fn(async () => {
      throw new GroupsApiError('NOT_A_MEMBER', 403);
    });

    const refreshed = await engine.refreshGroup(created.conversationId);
    expect(refreshed?.group?.removed).toBe(true);
    expect((await messageStore.getConversation(created.conversationId))?.group?.removed).toBe(true);
  });

  it('refreshGroup asks again while the server is behind the epoch of a commit this device already processed', async () => {
    const { engine, groupsApi, messageStore, getServerGroup, onGroupChanged } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });
    const before = getServerGroup()!;
    const after = {
      ...before,
      epoch: before.epoch + 1,
      members: before.members.filter((m) => m.accountId !== 'acc-bob'),
    };
    // Bob's leave Commit reached this device before the server recorded that he left.
    await messageStore.upsertConversation({ ...created, group: { ...created.group!, epoch: after.epoch } });
    groupsApi.getGroup = vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(before).mockResolvedValue(after);
    onGroupChanged.mockClear();

    const refreshed = await engine.refreshGroup(created.conversationId);

    expect(refreshed?.group?.members.map((m) => m.accountId)).not.toContain('acc-bob');
    expect(refreshed?.group?.epoch).toBe(after.epoch);
    expect(groupsApi.getGroup).toHaveBeenCalledTimes(3);
    expect(onGroupChanged).toHaveBeenCalledTimes(1);
  });

  it('refreshGroup asks again when the server has not recorded this account as a member yet', async () => {
    const { engine, groupsApi, messageStore, getServerGroup } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });
    // The Welcome of a new member arrives before the server records the membership, on a device that has no such group.
    await messageStore.clearAll();
    groupsApi.getGroup = vi
      .fn()
      .mockRejectedValueOnce(new GroupsApiError('NOT_A_MEMBER', 403))
      .mockRejectedValueOnce(new GroupsApiError('NOT_A_MEMBER', 403))
      .mockResolvedValue(getServerGroup()!);

    const refreshed = await engine.refreshGroup(created.conversationId);

    expect(refreshed?.kind).toBe('group');
    expect(groupsApi.getGroup).toHaveBeenCalledTimes(3);
  });

  it('isGroupConversation tells a group that still refuses this account from a direct chat, and does not mark it removed', async () => {
    const { engine, groupsApi, messageStore } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });
    // What the chat engine stores for a group whose details have not been loaded yet.
    await messageStore.upsertConversation({ ...created, group: { ...created.group!, title: '', members: [] } });
    groupsApi.getGroup = vi.fn().mockRejectedValue(new GroupsApiError('NOT_A_MEMBER', 403));

    expect(await engine.isGroupConversation(created.conversationId)).toBe(true);
    expect((await messageStore.getConversation(created.conversationId))?.group?.removed).toBe(false);

    groupsApi.getGroup = vi.fn().mockRejectedValue(new GroupsApiError('GROUP_NOT_FOUND', 404));
    expect(await engine.isGroupConversation('direct-chat')).toBe(false);
    expect(groupsApi.getGroup).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the network is down', new GroupsApiError('NETWORK', 0)],
    ['the server fails', new GroupsApiError('UNKNOWN', 500)],
    ['the session expired', new GroupsApiError('UNAUTHENTICATED', 401)],
    ['the request throws', new Error('boom')],
  ])('isGroupConversation does not call it a direct chat when %s', async (_name, err) => {
    const { engine, groupsApi } = setup();
    groupsApi.getGroup = vi.fn().mockRejectedValue(err);
    expect(await engine.isGroupConversation('some-conversation')).toBeUndefined();
  });

  it('refreshGroup stops asking after a few tries and keeps what arrived in the store meanwhile', async () => {
    const { engine, groupsApi, messageStore, getServerGroup, sleep } = setup();
    const created = await engine.createGroup({
      title: 'Team',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });
    const ahead = { ...created, group: { ...created.group!, epoch: getServerGroup()!.epoch + 1 } };
    await messageStore.upsertConversation(ahead);
    sleep.mockImplementationOnce(async () => {
      await messageStore.upsertConversation({ ...ahead, unreadCount: 7 });
      return undefined;
    });
    groupsApi.getGroup = vi.fn(async () => getServerGroup()!);

    const refreshed = await engine.refreshGroup(created.conversationId);

    expect(groupsApi.getGroup).toHaveBeenCalledTimes(5);
    expect(refreshed?.unreadCount).toBe(7);
  });

  it('leaveGroup uses local MLS crypto.groupEpoch as expectedEpoch rather than stale server details.epoch', async () => {
    const { engine, fake, groupsApi, getServerGroup, setServerGroup } = setup();
    const created = await engine.createGroup({
      title: 'Epoch Check',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });

    // Server reports a stale epoch (99) while local MLS groupEpoch is 4.
    const srv = getServerGroup()!;
    setServerGroup({ ...srv, epoch: 99 });
    fake.crypto.groupEpoch = vi.fn(async () => 4);

    await engine.leaveGroup(created.conversationId);

    expect(fake.crypto.groupEpoch).toHaveBeenCalled();
    expect(groupsApi.leaveGroup).toHaveBeenCalledWith(
      'tok-alice',
      created.conversationId,
      expect.objectContaining({ expectedEpoch: 4 }),
    );
  });

  it('refreshGroup does not resurrect cleared description or avatar when metadata decrypts', async () => {
    const { engine, fake, getServerGroup, setServerGroup } = setup();
    const created = await engine.createGroup({
      title: 'With Extras',
      description: 'Initial description',
      members: [{ accountId: 'acc-bob', deviceIds: ['dev-bob'] }],
    });

    const withAvatar = await engine.updateMetadata(created.conversationId, {
      title: 'With Extras',
      description: 'Initial description',
      avatar: { bytes: Uint8Array.from([1, 2, 3, 4]), mimeType: 'image/jpeg' },
    });
    expect(withAvatar.group?.description).toBe('Initial description');
    expect(withAvatar.group?.avatarBlobRef).toBe('blob-avatar-99');
    expect(withAvatar.group?.avatarKeyHex).toHaveLength(64);

    // Server now holds decrypted metadata v3 where description and avatar have been cleared.
    const metaKeyHex = withAvatar.group!.groupMetaKeyHex!;
    const keyBytes = Uint8Array.from(metaKeyHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    const clearedCt = await fake.crypto.encryptGroupMetadata(
      keyBytes,
      created.conversationId,
      3,
      new TextEncoder().encode(JSON.stringify({ title: 'Cleared Title' })),
    );
    setServerGroup({
      ...getServerGroup()!,
      metaVersion: 3,
      encryptedMetadata: toBase64(clearedCt),
    });

    const refreshed = await engine.refreshGroup(created.conversationId);
    expect(refreshed?.group?.title).toBe('Cleared Title');
    expect(refreshed?.group?.description).toBeUndefined();
    expect(refreshed?.group?.avatarBlobRef).toBeUndefined();
    expect(refreshed?.group?.avatarKeyHex).toBeUndefined();
    expect(refreshed?.group?.avatarSaltHex).toBeUndefined();
    expect(refreshed?.group?.avatarSha256Hex).toBeUndefined();
    expect(refreshed?.group?.avatarMimeType).toBeUndefined();
  });

  describe('when the answer to a group change is lost', () => {
    const lost = () => new GroupsApiError('NETWORK', 0);
    type CommitMethod = 'addMembers' | 'removeMember' | 'leaveGroup' | 'addOwnDevice' | 'removeOwnDevice' | 'joinByInviteLink';

    async function setupGroup() {
      const ctx = setup();
      const commitDone = async (_tok: string, cid: string, req: { expectedEpoch: number }) => ({
        conversationId: cid,
        epoch: req.expectedEpoch + 1,
        deliveredCount: 1,
      });
      ctx.groupsApi.addOwnDevice = vi.fn(commitDone);
      ctx.groupsApi.removeOwnDevice = vi.fn(commitDone);
      const group = await ctx.engine.createGroup({
        title: 'Trip',
        members: [
          { accountId: 'acc-bob', deviceIds: ['dev-bob'] },
          { accountId: 'acc-charlie', deviceIds: ['dev-charlie'] },
        ],
      });
      return { ...ctx, cid: group.conversationId };
    }

    /** Runs `before` with the number of the call; what it throws replaces the server's answer. */
    function intercept(api: GroupsApi, method: CommitMethod, before: (call: number) => void) {
      const requests: Array<{ envelopeId: string; commitPayload?: string }> = [];
      const original = api[method] as (...args: unknown[]) => Promise<unknown>;
      (api as unknown as Record<string, unknown>)[method] = vi.fn(async (...args: unknown[]) => {
        requests.push(args[args.length - 1] as { envelopeId: string });
        const answer = await original(...args);
        before(requests.length);
        return answer;
      });
      return requests;
    }

    type Ctx = Awaited<ReturnType<typeof setupGroup>>;
    const operations: Array<[CommitMethod, (ctx: Ctx) => Promise<unknown>]> = [
      ['addMembers', (ctx) => ctx.engine.addMembers(ctx.cid, [{ accountId: 'acc-dave', deviceIds: ['dev-dave'] }])],
      ['removeMember', (ctx) => ctx.engine.removeMember(ctx.cid, 'acc-charlie')],
      ['leaveGroup', (ctx) => ctx.engine.leaveGroup(ctx.cid)],
      ['addOwnDevice', (ctx) => ctx.engine.addOwnDeviceToAllGroups('dev-tablet')],
      ['removeOwnDevice', (ctx) => ctx.engine.removeOwnDeviceFromAllGroups('dev-bob', ctx.fake.bobPub)],
      [
        'joinByInviteLink',
        async (ctx) => ctx.engine.joinByInviteLink((await ctx.engine.createInviteLink(ctx.cid)).inviteUrl),
      ],
    ];

    it.each(operations)('%s sends the same change again and applies it', async (method, run) => {
      const ctx = await setupGroup();
      const requests = intercept(ctx.groupsApi, method, (call) => {
        if (call === 1) throw lost();
        if (call === 2) throw new GroupsApiError('UNKNOWN', 502);
      });

      await run(ctx);
      // A change of an own device repeats in the background.
      await vi.waitFor(() => expect(ctx.syncMailbox).toHaveBeenCalled());

      expect(requests).toHaveLength(3);
      expect(requests[1]).toEqual(requests[0]);
      expect(requests[2]).toEqual(requests[0]);
      expect(ctx.fake.crypto.mergePendingCommit).toHaveBeenCalledTimes(1);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
      // A Commit that followed this one could not be opened before the merge: the Mailbox is read again after it.
      expect(ctx.syncMailbox).toHaveBeenCalledTimes(1);
      expect(ctx.syncMailbox.mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(ctx.fake.crypto.mergePendingCommit).mock.invocationCallOrder[0]!,
      );
    });

    it.each(operations)('%s drops the change when the server refuses it at once', async (method, run) => {
      const ctx = await setupGroup();
      const requests = intercept(ctx.groupsApi, method, () => {
        throw new GroupsApiError('NOT_A_MEMBER', 403);
      });

      await run(ctx).catch(() => undefined);

      expect(requests).toHaveLength(1);
      expect(ctx.fake.crypto.clearPendingCommit).toHaveBeenCalled();
      expect(ctx.fake.crypto.mergePendingCommit).not.toHaveBeenCalled();
    });

    const addDave = (ctx: Ctx) => ctx.engine.addMembers(ctx.cid, [{ accountId: 'acc-dave', deviceIds: ['dev-dave'] }]);

    it('keeps the change when the repeat is refused because the first one is still being recorded', async () => {
      const ctx = await setupGroup();
      const requests = intercept(ctx.groupsApi, 'addMembers', (call) => {
        if (call === 1) throw lost();
        if (call === 2) throw new GroupsApiError('EPOCH_CONFLICT', 409);
      });

      await addDave(ctx);

      expect(requests[2]?.envelopeId).toBe(requests[0]?.envelopeId);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
      expect(ctx.fake.crypto.mergePendingCommit).toHaveBeenCalledTimes(1);
    });

    it('builds the change again when the server keeps answering that someone else was first', async () => {
      const ctx = await setupGroup();
      const requests = intercept(ctx.groupsApi, 'addMembers', (call) => {
        if (call === 1) throw lost();
        if (call <= 4) throw new GroupsApiError('EPOCH_CONFLICT', 409);
      });

      await addDave(ctx);

      expect(requests).toHaveLength(5);
      expect(requests[4]?.envelopeId).not.toBe(requests[0]?.envelopeId);
      expect(ctx.fake.crypto.clearPendingCommit).toHaveBeenCalledTimes(1);
      expect(ctx.syncMailbox).toHaveBeenCalledTimes(1);
    });

    it('counts only refusals in a row', async () => {
      const ctx = await setupGroup();
      const requests = intercept(ctx.groupsApi, 'addMembers', (call) => {
        if (call === 1 || call === 4) throw lost();
        if (call < 7) throw new GroupsApiError('EPOCH_CONFLICT', 409);
      });

      await addDave(ctx);

      expect(new Set(requests.map((r) => r.envelopeId)).size).toBe(1);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
    });

    it('gives up when repeats get an unknown answer and the server did not take the change', async () => {
      const ctx = await setupGroup();
      let calls = 0;
      ctx.groupsApi.addMembers = vi.fn(async () => {
        calls += 1;
        throw calls === 1 ? lost() : new GroupsApiError('UNKNOWN', 404);
      });

      await expect(addDave(ctx)).rejects.toMatchObject({ status: 404 });
      expect(ctx.fake.crypto.clearPendingCommit).toHaveBeenCalled();
    });

    it.each(['addOwnDevice', 'removeOwnDevice'] as const)(
      '%s does not hold up its caller while the server does not answer, and keeps the change on stop()',
      async (method) => {
        const ctx = await setupGroup();
        ctx.sleep.mockImplementation(() => new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1)));
        const api = vi.fn(async () => {
          throw lost();
        });
        ctx.groupsApi[method] = api;
        const run = operations.find(([name]) => name === method)![1];

        await run(ctx);
        // Neither does a second change of the group, which waits for the first.
        await run(ctx);
        await vi.waitFor(() => expect(api.mock.calls.length).toBeGreaterThan(3));
        ctx.engine.stop();
        await new Promise((resolve) => setTimeout(resolve, 20));
        const sent = api.mock.calls.length;
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(api.mock.calls.length).toBe(sent);
        expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
      },
    );

    it('tells the caller that a new own device is not ready even behind an unanswered change', async () => {
      const ctx = await setupGroup();
      ctx.sleep.mockImplementation(() => new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1)));
      ctx.groupsApi.removeOwnDevice = vi.fn(async () => {
        throw lost();
      });
      await ctx.engine.removeOwnDeviceFromAllGroups('dev-bob', ctx.fake.bobPub);
      ctx.keysApi.claim = vi.fn(async () => {
        throw new Error('no key package yet');
      });

      await expect(ctx.engine.addOwnDeviceToAllGroups('dev-tablet')).rejects.toThrow('KEY_PACKAGE_NOT_READY');
      ctx.engine.stop();
    });

    it('keeps an unanswered join on stop()', async () => {
      const ctx = await setupGroup();
      const { inviteUrl } = await ctx.engine.createInviteLink(ctx.cid);
      ctx.groupsApi.joinByInviteLink = vi.fn(async () => {
        ctx.engine.stop();
        throw lost();
      });

      await expect(ctx.engine.joinByInviteLink(inviteUrl)).rejects.toThrow('stopped');
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
    });

    it('goes on through an expired session and an answer without a body', async () => {
      const ctx = await setupGroup();
      const original = ctx.groupsApi.addMembers;
      let calls = 0;
      ctx.groupsApi.addMembers = vi.fn(async (...args) => {
        calls += 1;
        if (calls === 1) return undefined as never;
        if (calls === 2) throw new GroupsApiError('UNAUTHENTICATED', 401);
        if (calls === 3) throw new GroupsApiError('RATE_LIMITED', 429);
        return original(...(args as Parameters<typeof original>));
      });

      await addDave(ctx);

      expect(calls).toBe(4);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
      expect(ctx.fake.crypto.mergePendingCommit).toHaveBeenCalledTimes(1);
    });

    it('gives up and drops the change when the server keeps failing and did not take it', async () => {
      const ctx = await setupGroup();
      ctx.groupsApi.addMembers = vi.fn(async () => {
        throw new GroupsApiError('UNKNOWN', 500);
      });

      await expect(addDave(ctx)).rejects.toMatchObject({ status: 500 });

      expect(ctx.fake.crypto.clearPendingCommit).toHaveBeenCalled();
      expect(ctx.fake.crypto.mergePendingCommit).not.toHaveBeenCalled();
    });

    it('gives up a join by link when the server keeps failing and did not take it', async () => {
      const ctx = await setupGroup();
      const { inviteUrl } = await ctx.engine.createInviteLink(ctx.cid);
      ctx.groupsApi.getGroup = vi.fn(async () => {
        throw new GroupsApiError('NOT_A_MEMBER', 403);
      });
      ctx.groupsApi.joinByInviteLink = vi.fn(async () => {
        throw new GroupsApiError('UNKNOWN', 500);
      });

      await expect(ctx.engine.joinByInviteLink(inviteUrl)).rejects.toMatchObject({ status: 500 });

      expect(ctx.fake.crypto.clearPendingCommit).toHaveBeenCalledTimes(1);
    });

    it('does not give up while the server fails but has moved on, and stops waiting on stop()', async () => {
      const ctx = await setupGroup();
      let calls = 0;
      ctx.groupsApi.addMembers = vi.fn(async (_tok, _cid, req) => {
        calls += 1;
        ctx.setServerGroup({ ...ctx.getServerGroup()!, epoch: req.expectedEpoch + 1 });
        if (calls === 12) ctx.engine.stop();
        throw new GroupsApiError('UNKNOWN', 502);
      });

      await expect(addDave(ctx)).rejects.toThrow('stopped');

      expect(calls).toBe(12);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
      expect(ctx.fake.crypto.mergePendingCommit).not.toHaveBeenCalled();
    });

    it('lets the next change of the same group wait', async () => {
      const ctx = await setupGroup();
      const order: string[] = [];
      intercept(ctx.groupsApi, 'addMembers', (call) => {
        order.push(`add ${call}`);
        if (call < 3) throw lost();
      });
      vi.mocked(ctx.fake.crypto.stageRemoveMembers).mockImplementation(async () => {
        order.push('remove');
        return { commit: Uint8Array.from([2]), groupInfo: Uint8Array.from([8]), newEpoch: 3 };
      });

      await Promise.all([addDave(ctx), ctx.engine.removeMember(ctx.cid, 'acc-charlie')]);

      expect(order).toEqual(['add 1', 'add 2', 'add 3', 'remove']);
      expect(ctx.fake.crypto.clearPendingCommit).not.toHaveBeenCalled();
    });
  });
});
