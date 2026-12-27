import {
  GroupsApiError,
  type GroupDetailsDto,
  type GroupsApi,
  type KeysApi,
  type MediaApi,
  type MessagingApi,
} from '@wisetalk/client-api';
import * as defaultCrypto from '@wisetalk/client-crypto';
import type {
  CreatedGroup,
  EncryptedMediaBlob,
  EncryptedMessage,
  GroupMember,
  JoinedExternalGroup,
  MergedCommit,
  StagedAddCommit,
  StagedCommitOutput,
} from '@wisetalk/client-crypto';
import type {
  GroupRole,
  MessageStore,
  MlsStateStore,
  StoredConversation,
  StoredGroupMember,
  StoredGroupState,
  StoredGroupSystemEvent,
} from '@wisetalk/client-store';
import { DEFAULT_INVITE_BASE_URL, formatInviteUrl, parseInviteUrl } from './invite-url';

const MAX_EPOCH_CONFLICT_RETRIES = 3;
/** Waits between `refreshGroup` attempts while the server is behind a Commit this device already processed. */
const STALE_GROUP_RETRY_DELAYS_MS = [100, 200, 400, 800];
/** Waits before a Commit whose answer was lost is sent again; the last one repeats. */
const LOST_ANSWER_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];
/** Refusals in a row that settle a Commit whose first answer was lost: the server may still be recording the first one. */
const MAX_REFUSED_REPEATS = 3;
/** Failed repeats after which the server is asked whether it took the Commit at all. */
const REPEATS_BEFORE_EPOCH_CHECK = 5;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    throw new Error('groups: invalid hex string');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function defaultGenerateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `grp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isEpochConflict(err: unknown): boolean {
  return err instanceof GroupsApiError && err.code === 'EPOCH_CONFLICT';
}

function isNotAMember(err: unknown): boolean {
  return err instanceof GroupsApiError && err.code === 'NOT_A_MEMBER';
}

/** The request may have reached the server, but its answer did not reach us. */
function isLostAnswer(err: unknown): boolean {
  return err instanceof GroupsApiError && (err.status === 0 || err.status >= 500);
}

/** The server looked at the Commit itself and said no; an expired session or a rate limit says nothing about it. */
function isRefusal(err: unknown): boolean {
  return (
    err instanceof GroupsApiError &&
    !isLostAnswer(err) &&
    err.code !== 'UNAUTHENTICATED' &&
    err.code !== 'RATE_LIMITED' &&
    err.code !== 'UNKNOWN'
  );
}

/** The engine was stopped while the server may have taken a Commit, so that Commit must not be dropped. */
class CommitUnconfirmedError extends Error {
  constructor() {
    super('groups: stopped before the server confirmed a commit');
    this.name = 'CommitUnconfirmedError';
  }
}

export interface GroupsCrypto {
  createGroup(memberKeyPackages: Uint8Array[]): Promise<CreatedGroup>;
  stageAddMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Promise<StagedAddCommit>;
  stageRemoveMembers(groupId: Uint8Array, leafIndices: number[]): Promise<StagedCommitOutput>;
  stageSelfUpdate(groupId: Uint8Array): Promise<StagedCommitOutput>;
  mergePendingCommit(groupId: Uint8Array): Promise<MergedCommit>;
  clearPendingCommit(groupId: Uint8Array): Promise<void>;
  joinGroupByExternalCommit(groupInfoBytes: Uint8Array): Promise<JoinedExternalGroup>;
  listGroupMembers(groupId: Uint8Array): Promise<GroupMember[]>;
  groupEpoch(groupId: Uint8Array): Promise<number>;
  encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<EncryptedMessage>;
  exportDeviceState(): Promise<Uint8Array>;
  generateGroupMetaKey(): Promise<Uint8Array>;
  encryptGroupMetadata(
    key: Uint8Array,
    conversationId: string,
    metaVersion: number,
    plaintext: Uint8Array,
  ): Promise<Uint8Array>;
  decryptGroupMetadata(
    key: Uint8Array,
    conversationId: string,
    metaVersion: number,
    ciphertext: Uint8Array,
  ): Promise<Uint8Array>;
  encryptMediaBlob(plaintext: Uint8Array): Promise<EncryptedMediaBlob>;
}

export interface GroupMemberInput {
  accountId: string;
  deviceIds: string[];
}

export interface GroupAvatarInput {
  bytes: Uint8Array;
  mimeType: string;
}

export interface CreateGroupInput {
  title: string;
  description?: string;
  avatar?: GroupAvatarInput;
  members: GroupMemberInput[];
}

export interface UpdateGroupMetadataPatch {
  title?: string;
  description?: string;
  /** Pass `null` to clear avatar; omit to keep existing avatar. */
  avatar?: GroupAvatarInput | null;
}

export interface GroupMetadataPlaintext {
  title: string;
  description?: string;
  avatarBlobRef?: string;
  avatarKeyHex?: string;
  avatarSaltHex?: string;
  avatarSha256Hex?: string;
  avatarMimeType?: string;
  version: number;
}

export interface GroupInviteLinkResult {
  inviteId: string;
  token: string;
  inviteUrl: string;
  expiresAtMs: number;
  maxUses: number;
}

export interface GroupInvitePreview {
  conversationId: string;
  title: string;
  description?: string;
  avatarBlobRef?: string;
  avatarKeyHex?: string;
  avatarSaltHex?: string;
  avatarSha256Hex?: string;
  avatarMimeType?: string;
  metaVersion: number;
  memberCount: number;
  currentEpoch: number;
  alreadyMember: boolean;
  groupInfoBase64: string;
}

export interface GroupsEngineOptions {
  accountId: string;
  deviceId: string;
  getAccessToken: () => Promise<string>;
  groupsApi: GroupsApi;
  keysApi: KeysApi;
  messagingApi: MessagingApi;
  mediaApi?: MediaApi;
  messageStore: MessageStore;
  mlsStateStore: MlsStateStore;
  crypto?: GroupsCrypto;
  inviteBaseUrl?: string;
  /** DI callback to drain missed Mailbox Commits before retrying `409 EPOCH_CONFLICT`. */
  syncMailbox?: () => Promise<void>;
  /** DI callback invoked whenever a group `StoredConversation` is created or updated. */
  onGroupChanged?: (conversation: StoredConversation) => void;
  /** DI callback invoked when a local MLS Commit merges and advances the group's epoch (M8 call key rotation). */
  onMlsEpochAdvanced?: (event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
  }) => Promise<void> | void;
  /** Optional DI provider returning all active device IDs of this Account (for own-device inclusion on createGroup, M9). */
  getOwnDeviceIds?: () => Promise<string[]>;
  now?: () => number;
  generateId?: () => string;
  sleep?: (ms: number) => Promise<void>;
}

function dtoMembersToStored(details: GroupDetailsDto): StoredGroupMember[] {
  return details.members.map((m) => ({
    accountId: m.accountId,
    role: m.role,
    joinedAtMs: m.joinedAtMs,
    devices: m.devices.map((d) => ({
      deviceId: d.deviceId,
      identityPublicKeyBase64: d.identityPublicKey,
    })),
  }));
}

function decodeMetadataPlaintext(bytes: Uint8Array): GroupMetadataPlaintext {
  const parsed = JSON.parse(textDecoder.decode(bytes)) as Record<string, unknown>;
  return {
    title: typeof parsed['title'] === 'string' ? parsed['title'] : '',
    ...(typeof parsed['description'] === 'string' ? { description: parsed['description'] } : {}),
    ...(typeof parsed['avatarBlobRef'] === 'string' ? { avatarBlobRef: parsed['avatarBlobRef'] } : {}),
    ...(typeof parsed['avatarKeyHex'] === 'string' ? { avatarKeyHex: parsed['avatarKeyHex'] } : {}),
    ...(typeof parsed['avatarSaltHex'] === 'string' ? { avatarSaltHex: parsed['avatarSaltHex'] } : {}),
    ...(typeof parsed['avatarSha256Hex'] === 'string' ? { avatarSha256Hex: parsed['avatarSha256Hex'] } : {}),
    ...(typeof parsed['avatarMimeType'] === 'string' ? { avatarMimeType: parsed['avatarMimeType'] } : {}),
    version: typeof parsed['version'] === 'number' ? parsed['version'] : 1,
  };
}

/**
 * Client-side Group lifecycle engine (`@wisetalk/features-groups`).
 * Sole client owner of MLS group mutations, `groupMetaKey` rotation, E2EE Group Metadata,
 * and invite-link `#fragment` handling. Never imports `@wisetalk/features-chat`.
 */
export class GroupsEngine {
  private readonly accountId: string;
  private readonly deviceId: string;
  private readonly getAccessToken: () => Promise<string>;
  private readonly groupsApi: GroupsApi;
  private readonly keysApi: KeysApi;
  private readonly messagingApi: MessagingApi;
  private readonly mediaApi?: MediaApi;
  private readonly messageStore: MessageStore;
  private readonly mlsStateStore: MlsStateStore;
  private readonly crypto: GroupsCrypto;
  private readonly inviteBaseUrl: string;
  private readonly syncMailbox?: () => Promise<void>;
  private readonly onGroupChanged?: (conversation: StoredConversation) => void;
  private readonly onMlsEpochAdvanced?: (event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
  }) => Promise<void> | void;
  private readonly getOwnDeviceIds?: () => Promise<string[]>;
  private readonly now: () => number;
  private readonly generateId: () => string;
  private readonly sleep: (ms: number) => Promise<void>;
  /**
   * The last Commit of each group; the next one waits for it, because MLS keeps only one pending Commit. `waiting`
   * resolves when that Commit, or one before it, has to be sent again.
   */
  private readonly commitQueues = new Map<string, { settled: Promise<void>; waiting: Promise<void> }>();
  /** Resolves the `waiting` of the Commit that each group is sending now. */
  private readonly signalWaiting = new Map<string, () => void>();
  /** Groups whose last Commit was sent more than once: what came after it may have reached the Mailbox too early to open. */
  private readonly repeatedCommits = new Set<string>();
  private stopped = false;

  constructor(options: GroupsEngineOptions) {
    this.accountId = options.accountId;
    this.deviceId = options.deviceId;
    this.getAccessToken = options.getAccessToken;
    this.groupsApi = options.groupsApi;
    this.keysApi = options.keysApi;
    this.messagingApi = options.messagingApi;
    this.mediaApi = options.mediaApi;
    this.messageStore = options.messageStore;
    this.mlsStateStore = options.mlsStateStore;
    this.crypto = options.crypto ?? defaultCrypto;
    this.inviteBaseUrl = options.inviteBaseUrl ?? DEFAULT_INVITE_BASE_URL;
    this.syncMailbox = options.syncMailbox;
    this.onGroupChanged = options.onGroupChanged;
    this.onMlsEpochAdvanced = options.onMlsEpochAdvanced;
    this.getOwnDeviceIds = options.getOwnDeviceIds;
    this.now = options.now ?? Date.now;
    this.generateId = options.generateId ?? defaultGenerateId;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async createGroup(input: CreateGroupInput): Promise<StoredConversation> {
    const token = await this.getAccessToken();
    const peerDevices: Array<{ accountId: string; deviceId: string }> = [];
    const seenDevices = new Set<string>([this.deviceId]);
    for (const member of input.members) {
      for (const devId of member.deviceIds) {
        if (seenDevices.has(devId)) continue;
        seenDevices.add(devId);
        peerDevices.push({ accountId: member.accountId, deviceId: devId });
      }
    }
    const ownSiblings = (await this.getOwnDeviceIds?.().catch(() => []))?.filter((id) => !seenDevices.has(id)) ?? [];
    for (const devId of ownSiblings) {
      seenDevices.add(devId);
      peerDevices.push({ accountId: this.accountId, deviceId: devId });
    }

    const keyPackages: Uint8Array[] = [];
    for (const peer of peerDevices) {
      const claimed = await this.keysApi.claim(token, peer.deviceId);
      keyPackages.push(claimed.package);
    }

    const created = await this.crypto.createGroup(keyPackages);
    await this.persistMlsState();

    const conversationId = bytesToHex(created.groupId);
    const metaKey = await this.crypto.generateGroupMetaKey();
    const metaKeyHex = bytesToHex(metaKey);
    const metaPlain: GroupMetadataPlaintext = {
      title: input.title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      version: 1,
    };
    const encryptedMetadataBytes = await this.crypto.encryptGroupMetadata(
      metaKey,
      conversationId,
      1,
      textEncoder.encode(JSON.stringify(metaPlain)),
    );

    const welcomes =
      created.welcome !== undefined
        ? peerDevices.map((peer) => ({
            envelopeId: this.generateId(),
            recipientDeviceId: peer.deviceId,
            payload: toBase64(created.welcome!),
          }))
        : [];

    const details = await this.groupsApi.createGroup(token, {
      conversationId,
      initialEpoch: created.epoch,
      members: peerDevices,
      welcomes,
      encryptedMetadata: toBase64(encryptedMetadataBytes),
      groupInfo: toBase64(created.groupInfo),
    });

    let conv = await this.persistGroupDetails(details, metaKeyHex, metaPlain);

    if (peerDevices.length > 0) {
      await this.broadcastGroupMetaKey(conversationId, metaKeyHex, 1);
      await this.broadcastSystemEvent(conversationId, {
        kind: 'created',
        actorAccountId: this.accountId,
        newTitle: input.title,
      });
    }

    if (input.avatar !== undefined) {
      conv = await this.updateMetadata(conversationId, { avatar: input.avatar });
    }

    return conv;
  }

  async addMembers(conversationId: string, members: GroupMemberInput[]): Promise<StoredConversation> {
    const groupIdBytes = hexToBytes(conversationId);
    const targetDevices: Array<{ accountId: string; deviceId: string }> = [];
    const targetAccountIds: string[] = [];
    for (const m of members) {
      targetAccountIds.push(m.accountId);
      for (const devId of m.deviceIds) {
        targetDevices.push({ accountId: m.accountId, deviceId: devId });
      }
    }
    if (targetDevices.length === 0) {
      throw new Error('groups: at least one target device is required');
    }

    await this.withEpochConflictRetry(conversationId, async () => {
      const token = await this.getAccessToken();
      const keyPackages: Uint8Array[] = [];
      for (const d of targetDevices) {
        const claimed = await this.keysApi.claim(token, d.deviceId);
        keyPackages.push(claimed.package);
      }
      const expectedEpoch = await this.crypto.groupEpoch(groupIdBytes);
      const staged = await this.crypto.stageAddMembers(groupIdBytes, keyPackages);
      const welcomes = targetDevices.map((d) => ({
        envelopeId: this.generateId(),
        recipientDeviceId: d.deviceId,
        payload: toBase64(staged.welcome),
      }));

      const request = {
        expectedEpoch,
        envelopeId: this.generateId(),
        commitPayload: toBase64(staged.commit),
        welcomes,
        addMembers: targetDevices,
        groupInfo: toBase64(staged.groupInfo),
      };
      await this.submitCommit(token, conversationId, expectedEpoch, (tok) =>
        this.groupsApi.addMembers(tok, conversationId, request),
      );

      const merged = await this.crypto.mergePendingCommit(groupIdBytes);
      await this.persistMlsState();
      await this.onMlsEpochAdvanced?.({ conversationId, newEpoch: merged.epoch, isRemoval: false });
    });

    const refreshed = await this.refreshGroup(conversationId);
    if (refreshed === null) {
      throw new Error(`groups: group not found after addMembers: ${conversationId}`);
    }
    if (refreshed.group?.groupMetaKeyHex !== undefined) {
      await this.broadcastGroupMetaKey(
        conversationId,
        refreshed.group.groupMetaKeyHex,
        refreshed.group.metaVersion,
      );
    }
    await this.broadcastSystemEvent(conversationId, {
      kind: 'members_added',
      actorAccountId: this.accountId,
      targetAccountIds,
    });
    return refreshed;
  }

  async removeMember(conversationId: string, targetAccountId: string): Promise<StoredConversation> {
    const groupIdBytes = hexToBytes(conversationId);

    await this.withEpochConflictRetry(conversationId, async () => {
      const token = await this.getAccessToken();
      const details = await this.groupsApi.getGroup(token, conversationId);
      const targetMember = details.members.find((m) => m.accountId === targetAccountId);
      if (targetMember === undefined || targetMember.devices.length === 0) {
        throw new Error(`groups: target member ${targetAccountId} has no active devices in group`);
      }

      const mlsMembers = await this.crypto.listGroupMembers(groupIdBytes);
      const leafIndices: number[] = [];
      const removeDeviceIds: string[] = [];

      for (const dev of targetMember.devices) {
        removeDeviceIds.push(dev.deviceId);
        const match = mlsMembers.find((leaf) => toBase64(leaf.identityPublicKey) === dev.identityPublicKey);
        if (match !== undefined) {
          leafIndices.push(match.leafIndex);
        }
      }

      if (leafIndices.length === 0) {
        throw new Error(`groups: could not map any MLS leafIndex for member ${targetAccountId}`);
      }

      const expectedEpoch = await this.crypto.groupEpoch(groupIdBytes);
      const staged = await this.crypto.stageRemoveMembers(groupIdBytes, leafIndices);

      const request = {
        expectedEpoch,
        envelopeId: this.generateId(),
        commitPayload: toBase64(staged.commit),
        removeDeviceIds,
        groupInfo: toBase64(staged.groupInfo),
      };
      await this.submitCommit(token, conversationId, expectedEpoch, (tok) =>
        this.groupsApi.removeMember(tok, conversationId, targetAccountId, request),
      );

      const merged = await this.crypto.mergePendingCommit(groupIdBytes);
      await this.persistMlsState();
      await this.onMlsEpochAdvanced?.({ conversationId, newEpoch: merged.epoch, isRemoval: true });
    });

    // Rotate groupMetaKey and broadcast over the post-removal epoch so the removed member cannot decrypt.
    const rotated = await this.rotateGroupMetaKey(conversationId);
    await this.broadcastSystemEvent(conversationId, {
      kind: 'member_removed',
      actorAccountId: this.accountId,
      targetAccountIds: [targetAccountId],
    });
    return rotated;
  }

  /**
   * Adds a newly linked own device to every active Group the Account belongs to (M9),
   * using `GroupsApi.addOwnDevice` (works for both ADMIN and non-admin MEMBER) without emitting system events.
   */
  async addOwnDeviceToAllGroups(targetDeviceId: string): Promise<void> {
    const allConvs = await this.messageStore.listConversations();
    const groups = allConvs.filter((c) => c.kind === 'group' && !c.group?.removed);
    for (const conv of groups) {
      const groupIdBytes = hexToBytes(conv.conversationId);
      const claimKeyPackage = async () => {
        const token = await this.getAccessToken();
        try {
          return (await this.keysApi.claim(token, targetDeviceId)).package;
        } catch (claimErr) {
          throw Object.assign(new Error('KEY_PACKAGE_NOT_READY'), { cause: claimErr, retryableKeyPackage: true });
        }
      };
      try {
        // Claimed before the change may move to the background: the caller tries again until the device is ready.
        let claimed: Uint8Array | undefined = await claimKeyPackage();
        const change = this.withEpochConflictRetry(conv.conversationId, async () => {
          const keyPackage = claimed ?? (await claimKeyPackage());
          claimed = undefined;
          const token = await this.getAccessToken();
          const expectedEpoch = await this.crypto.groupEpoch(groupIdBytes);
          const staged = await this.crypto.stageAddMembers(groupIdBytes, [keyPackage]);
          const request = {
            targetDeviceId,
            expectedEpoch,
            envelopeId: this.generateId(),
            commitPayload: toBase64(staged.commit),
            welcome: {
              envelopeId: this.generateId(),
              recipientDeviceId: targetDeviceId,
              payload: toBase64(staged.welcome),
            },
            groupInfo: toBase64(staged.groupInfo),
          };
          await this.submitCommit(token, conv.conversationId, expectedEpoch, (tok) =>
            this.groupsApi.addOwnDevice(tok, conv.conversationId, request),
          );
          const merged = await this.crypto.mergePendingCommit(groupIdBytes);
          await this.persistMlsState();
          await this.onMlsEpochAdvanced?.({ conversationId: conv.conversationId, newEpoch: merged.epoch, isRemoval: false });
        });
        await this.withoutRepeats(conv.conversationId, change);
      } catch (err) {
        if ((err as { retryableKeyPackage?: boolean })?.retryableKeyPackage === true) {
          throw err;
        }
      }
    }
  }

  /**
   * Removes a revoked own device from every active Group the Account belongs to (M9),
   * using `GroupsApi.removeOwnDevice` (works for both ADMIN and non-admin MEMBER, even after revocation).
   */
  async removeOwnDeviceFromAllGroups(targetDeviceId: string, identityPublicKey: Uint8Array): Promise<void> {
    const targetHex = bytesToHex(identityPublicKey);
    const allConvs = await this.messageStore.listConversations();
    const groups = allConvs.filter((c) => c.kind === 'group' && !c.group?.removed);
    for (const conv of groups) {
      const groupIdBytes = hexToBytes(conv.conversationId);
      try {
        const change = this.withEpochConflictRetry(conv.conversationId, async () => {
          const members = await this.crypto.listGroupMembers(groupIdBytes);
          const leaf = members.find((m) => bytesToHex(m.identityPublicKey) === targetHex);
          if (!leaf) return;
          const token = await this.getAccessToken();
          const expectedEpoch = await this.crypto.groupEpoch(groupIdBytes);
          const staged = await this.crypto.stageRemoveMembers(groupIdBytes, [leaf.leafIndex]);
          const request = {
            targetDeviceId,
            expectedEpoch,
            envelopeId: this.generateId(),
            commitPayload: toBase64(staged.commit),
            groupInfo: toBase64(staged.groupInfo),
          };
          await this.submitCommit(token, conv.conversationId, expectedEpoch, (tok) =>
            this.groupsApi.removeOwnDevice(tok, conv.conversationId, request),
          );
          const merged = await this.crypto.mergePendingCommit(groupIdBytes);
          await this.persistMlsState();
          await this.onMlsEpochAdvanced?.({ conversationId: conv.conversationId, newEpoch: merged.epoch, isRemoval: true });
        });
        await this.withoutRepeats(conv.conversationId, change);
      } catch {
        // One group that refuses the change must not keep the device in the others.
      }
    }
  }

  async leaveGroup(
    conversationId: string,
  ): Promise<{ promotedAdminAccountId: string; groupClosed: boolean }> {
    const groupIdBytes = hexToBytes(conversationId);
    let result: { promotedAdminAccountId: string; groupClosed: boolean } = {
      promotedAdminAccountId: '',
      groupClosed: false,
    };

    const existing = await this.messageStore.getConversation(conversationId);
    const hasOthers = (existing?.group?.members.filter((m) => m.accountId !== this.accountId).length ?? 0) > 0;

    if (hasOthers) {
      await this.broadcastSystemEvent(conversationId, {
        kind: 'member_left',
        actorAccountId: this.accountId,
      }).catch(() => undefined);
    }

    await this.withEpochConflictRetry(conversationId, async () => {
      const token = await this.getAccessToken();
      const details = await this.groupsApi.getGroup(token, conversationId);
      const otherMembers = details.members.filter((m) => m.accountId !== this.accountId);
      const selfMember = details.members.find((m) => m.accountId === this.accountId);
      const removeDeviceIds = selfMember?.devices.map((d) => d.deviceId) ?? [this.deviceId];
      const expectedEpoch = await this.crypto.groupEpoch(groupIdBytes);

      if (otherMembers.length > 0) {
        const staged = await this.crypto.stageSelfUpdate(groupIdBytes);
        const request = {
          expectedEpoch,
          envelopeId: this.generateId(),
          commitPayload: toBase64(staged.commit),
          removeDeviceIds,
          groupInfo: toBase64(staged.groupInfo),
        };
        const res = await this.submitCommit(token, conversationId, expectedEpoch, (tok) =>
          this.groupsApi.leaveGroup(tok, conversationId, request),
        );
        await this.crypto.mergePendingCommit(groupIdBytes);
        await this.persistMlsState();
        result = { promotedAdminAccountId: res.promotedAdminAccountId, groupClosed: res.groupClosed };
      } else {
        const res = await this.groupsApi.leaveGroup(token, conversationId, {
          expectedEpoch,
          envelopeId: this.generateId(),
          removeDeviceIds,
        });
        result = { promotedAdminAccountId: res.promotedAdminAccountId, groupClosed: res.groupClosed };
      }
    });

    const conv = await this.messageStore.getConversation(conversationId);
    if (conv !== null && conv.group !== undefined) {
      const updated: StoredConversation = {
        ...conv,
        updatedAt: this.now(),
        group: {
          ...conv.group,
          removed: true,
          closed: result.groupClosed,
        },
      };
      await this.messageStore.upsertConversation(updated);
      this.onGroupChanged?.(updated);
    }

    return result;
  }

  async setMemberRole(
    conversationId: string,
    targetAccountId: string,
    role: GroupRole,
  ): Promise<StoredConversation> {
    const token = await this.getAccessToken();
    await this.groupsApi.updateMemberRole(token, conversationId, targetAccountId, role);
    await this.broadcastSystemEvent(conversationId, {
      kind: 'role_changed',
      actorAccountId: this.accountId,
      targetAccountIds: [targetAccountId],
      newRole: role,
    });
    const refreshed = await this.refreshGroup(conversationId);
    if (refreshed === null) {
      throw new Error(`groups: group not found after setMemberRole: ${conversationId}`);
    }
    return refreshed;
  }

  async updateMetadata(
    conversationId: string,
    patch: UpdateGroupMetadataPatch,
  ): Promise<StoredConversation> {
    const existing = await this.messageStore.getConversation(conversationId);
    if (existing === null || existing.group === undefined || existing.group.groupMetaKeyHex === undefined) {
      throw new Error(`groups: missing local groupMetaKey for ${conversationId}`);
    }

    let avatarBlobRef = existing.group.avatarBlobRef;
    let avatarKeyHex = existing.group.avatarKeyHex;
    let avatarSaltHex = existing.group.avatarSaltHex;
    let avatarSha256Hex = existing.group.avatarSha256Hex;
    let avatarMimeType = existing.group.avatarMimeType;

    if (patch.avatar === null) {
      avatarBlobRef = undefined;
      avatarKeyHex = undefined;
      avatarSaltHex = undefined;
      avatarSha256Hex = undefined;
      avatarMimeType = undefined;
    } else if (patch.avatar !== undefined) {
      const uploaded = await this.uploadGroupAvatar(conversationId, patch.avatar);
      avatarBlobRef = uploaded.avatarBlobRef;
      avatarKeyHex = uploaded.avatarKeyHex;
      avatarSaltHex = uploaded.avatarSaltHex;
      avatarSha256Hex = uploaded.avatarSha256Hex;
      avatarMimeType = uploaded.avatarMimeType;
    }

    const nextVersion = existing.group.metaVersion + 1;
    const nextMeta: GroupMetadataPlaintext = {
      title: patch.title ?? existing.group.title,
      ...(patch.description !== undefined
        ? { description: patch.description }
        : existing.group.description !== undefined
          ? { description: existing.group.description }
          : {}),
      ...(avatarBlobRef !== undefined ? { avatarBlobRef } : {}),
      ...(avatarKeyHex !== undefined ? { avatarKeyHex } : {}),
      ...(avatarSaltHex !== undefined ? { avatarSaltHex } : {}),
      ...(avatarSha256Hex !== undefined ? { avatarSha256Hex } : {}),
      ...(avatarMimeType !== undefined ? { avatarMimeType } : {}),
      version: nextVersion,
    };

    const metaKey = hexToBytes(existing.group.groupMetaKeyHex);
    const encrypted = await this.crypto.encryptGroupMetadata(
      metaKey,
      conversationId,
      nextVersion,
      textEncoder.encode(JSON.stringify(nextMeta)),
    );

    const token = await this.getAccessToken();
    const res = await this.groupsApi.updateGroupMetadata(token, conversationId, {
      expectedMetaVersion: existing.group.metaVersion,
      encryptedMetadata: toBase64(encrypted),
    });

    const updated: StoredConversation = {
      ...existing,
      updatedAt: this.now(),
      group: {
        ...existing.group,
        title: nextMeta.title,
        ...(nextMeta.description !== undefined ? { description: nextMeta.description } : { description: undefined }),
        avatarBlobRef: nextMeta.avatarBlobRef,
        avatarKeyHex: nextMeta.avatarKeyHex,
        avatarSaltHex: nextMeta.avatarSaltHex,
        avatarSha256Hex: nextMeta.avatarSha256Hex,
        avatarMimeType: nextMeta.avatarMimeType,
        metaVersion: res.metaVersion,
      },
    };
    await this.messageStore.upsertConversation(updated);
    this.onGroupChanged?.(updated);

    await this.broadcastSystemEvent(conversationId, {
      kind: 'metadata_updated',
      actorAccountId: this.accountId,
      newTitle: nextMeta.title,
    });

    return updated;
  }

  async createInviteLink(
    conversationId: string,
    opts?: { expiresAtMs?: number; maxUses?: number },
  ): Promise<GroupInviteLinkResult> {
    const existing = await this.messageStore.getConversation(conversationId);
    if (existing?.group?.groupMetaKeyHex === undefined) {
      throw new Error(`groups: missing local groupMetaKey for ${conversationId}`);
    }

    const token = await this.getAccessToken();
    const created = await this.groupsApi.createInviteLink(token, conversationId, opts);
    const metaKey = hexToBytes(existing.group.groupMetaKeyHex);
    const inviteUrl = formatInviteUrl(created.token, metaKey, this.inviteBaseUrl);

    const updated: StoredConversation = {
      ...existing,
      updatedAt: this.now(),
      group: {
        ...existing.group,
        activeInviteToken: created.token,
        activeInviteId: created.inviteId,
      },
    };
    await this.messageStore.upsertConversation(updated);
    this.onGroupChanged?.(updated);

    return {
      inviteId: created.inviteId,
      token: created.token,
      inviteUrl,
      expiresAtMs: created.expiresAtMs,
      maxUses: created.maxUses,
    };
  }

  async revokeInviteLink(conversationId: string, inviteId: string): Promise<StoredConversation> {
    const token = await this.getAccessToken();
    await this.groupsApi.revokeInviteLink(token, conversationId, inviteId);

    const rotated = await this.rotateGroupMetaKey(conversationId, inviteId);
    await this.broadcastSystemEvent(conversationId, {
      kind: 'invite_revoked',
      actorAccountId: this.accountId,
    });
    return rotated;
  }

  async previewInviteLink(inviteUrl: string): Promise<GroupInvitePreview> {
    const parsed = parseInviteUrl(inviteUrl);
    if (parsed === null) {
      throw new Error('groups: invalid invite URL');
    }

    const token = await this.getAccessToken();
    // Pass ONLY `parsed.token`; `#fragment` (groupMetaKey) is never transmitted over HTTP.
    const preview = await this.groupsApi.previewInviteLink(token, parsed.token);
    const plainBytes = await this.crypto.decryptGroupMetadata(
      parsed.groupMetaKey,
      preview.conversationId,
      preview.metaVersion,
      fromBase64(preview.encryptedMetadata),
    );
    const meta = decodeMetadataPlaintext(plainBytes);

    return {
      conversationId: preview.conversationId,
      title: meta.title,
      ...(meta.description !== undefined ? { description: meta.description } : {}),
      ...(meta.avatarBlobRef !== undefined ? { avatarBlobRef: meta.avatarBlobRef } : {}),
      ...(meta.avatarKeyHex !== undefined ? { avatarKeyHex: meta.avatarKeyHex } : {}),
      ...(meta.avatarSaltHex !== undefined ? { avatarSaltHex: meta.avatarSaltHex } : {}),
      ...(meta.avatarSha256Hex !== undefined ? { avatarSha256Hex: meta.avatarSha256Hex } : {}),
      ...(meta.avatarMimeType !== undefined ? { avatarMimeType: meta.avatarMimeType } : {}),
      metaVersion: preview.metaVersion,
      memberCount: preview.memberCount,
      currentEpoch: preview.currentEpoch,
      alreadyMember: preview.alreadyMember,
      groupInfoBase64: preview.groupInfo,
    };
  }

  async joinByInviteLink(inviteUrl: string): Promise<StoredConversation> {
    const parsed = parseInviteUrl(inviteUrl);
    if (parsed === null) {
      throw new Error('groups: invalid invite URL');
    }
    const metaKeyHex = bytesToHex(parsed.groupMetaKey);

    let details: GroupDetailsDto | undefined;
    let joinedGroupId: Uint8Array | undefined;

    for (let attempt = 0; attempt <= MAX_EPOCH_CONFLICT_RETRIES; attempt += 1) {
      const token = await this.getAccessToken();
      const preview = await this.groupsApi.previewInviteLink(token, parsed.token);
      const external = await this.crypto.joinGroupByExternalCommit(fromBase64(preview.groupInfo));
      joinedGroupId = external.groupId;

      try {
        const request = {
          expectedEpoch: preview.currentEpoch,
          envelopeId: this.generateId(),
          commitPayload: toBase64(external.commit),
          groupInfo: toBase64(external.groupInfo),
        };
        details = await this.submitCommit(token, preview.conversationId, preview.currentEpoch, (tok) =>
          this.groupsApi.joinByInviteLink(tok, parsed.token, request),
          // Someone who has not joined yet may not read the group itself.
          async (tok) => (await this.groupsApi.previewInviteLink(tok, parsed.token)).currentEpoch,
        );
        await this.crypto.mergePendingCommit(external.groupId);
        await this.persistMlsState();
        break;
      } catch (err) {
        if (err instanceof CommitUnconfirmedError) throw err;
        if (isEpochConflict(err) && attempt < MAX_EPOCH_CONFLICT_RETRIES) {
          await this.crypto.clearPendingCommit(external.groupId).catch(() => undefined);
          continue;
        }
        await this.crypto.clearPendingCommit(external.groupId).catch(() => undefined);
        throw err;
      }
    }

    if (details === undefined || joinedGroupId === undefined) {
      throw new Error('groups: failed to join group via invite link');
    }

    const plainBytes = await this.crypto.decryptGroupMetadata(
      parsed.groupMetaKey,
      details.conversationId,
      details.metaVersion,
      fromBase64(details.encryptedMetadata),
    );
    const meta = decodeMetadataPlaintext(plainBytes);
    const conv = await this.persistGroupDetails(details, metaKeyHex, meta);

    await this.broadcastSystemEvent(details.conversationId, {
      kind: 'member_joined_via_invite',
      actorAccountId: this.accountId,
    }).catch(() => undefined);
    await this.syncAfterRepeat(details.conversationId);

    return conv;
  }

  /**
   * Tells whether a received Welcome belongs to a group. The server answers GROUP_NOT_FOUND for a direct chat, while
   * NOT_A_MEMBER means the group exists and this account is not recorded in it yet. Any other failure leaves the
   * answer unknown (`undefined`).
   */
  async isGroupConversation(conversationId: string): Promise<boolean | undefined> {
    try {
      await this.groupsApi.getGroup(await this.getAccessToken(), conversationId);
      return true;
    } catch (err) {
      if (isNotAMember(err)) return true;
      return err instanceof GroupsApiError && err.code === 'GROUP_NOT_FOUND' ? false : undefined;
    }
  }

  async refreshGroup(conversationId: string): Promise<StoredConversation | null> {
    let existing = await this.messageStore.getConversation(conversationId);
    const token = await this.getAccessToken();

    let details: GroupDetailsDto;
    try {
      // The server delivers a Commit or a Welcome before it records the new members and epoch, so a refresh
      // triggered by one can still read the old member list, or be refused as a non-member.
      for (let attempt = 0; ; attempt += 1) {
        const delayMs = STALE_GROUP_RETRY_DELAYS_MS[attempt];
        try {
          details = await this.groupsApi.getGroup(token, conversationId);
          if (delayMs === undefined || details.epoch >= (existing?.group?.epoch ?? 0)) break;
        } catch (err) {
          if (delayMs === undefined || !isNotAMember(err) || existing?.group?.removed === true) throw err;
        }
        await this.sleep(delayMs);
        existing = await this.messageStore.getConversation(conversationId);
      }
    } catch (err) {
      // A group without members was never loaded: the server has not recorded this account yet.
      if (isNotAMember(err) && existing?.group !== undefined && existing.group.members.length > 0) {
        const removedConv: StoredConversation = {
          ...existing,
          updatedAt: this.now(),
          group: {
            ...existing.group,
            removed: true,
          },
        };
        await this.messageStore.upsertConversation(removedConv);
        this.onGroupChanged?.(removedConv);
        return removedConv;
      }
      throw err;
    }

    const metaKeyHex = existing?.group?.groupMetaKeyHex;
    let decryptedMeta: GroupMetadataPlaintext | undefined;
    if (metaKeyHex !== undefined && details.encryptedMetadata) {
      try {
        const plain = await this.crypto.decryptGroupMetadata(
          hexToBytes(metaKeyHex),
          details.conversationId,
          details.metaVersion,
          fromBase64(details.encryptedMetadata),
        );
        decryptedMeta = decodeMetadataPlaintext(plain);
      } catch {
        // Key may arrive in a subsequent MLS group_meta_key application message.
      }
    }

    return this.persistGroupDetails(details, metaKeyHex, decryptedMeta, existing ?? undefined);
  }

  private async rotateGroupMetaKey(
    conversationId: string,
    clearedInviteId?: string,
  ): Promise<StoredConversation> {
    const refreshed = await this.refreshGroup(conversationId);
    if (refreshed === null || refreshed.group === undefined) {
      throw new Error(`groups: group not found for key rotation: ${conversationId}`);
    }

    const newKey = await this.crypto.generateGroupMetaKey();
    const newKeyHex = bytesToHex(newKey);
    const nextVersion = refreshed.group.metaVersion + 1;
    const metaPlain: GroupMetadataPlaintext = {
      title: refreshed.group.title,
      ...(refreshed.group.description !== undefined ? { description: refreshed.group.description } : {}),
      ...(refreshed.group.avatarBlobRef !== undefined ? { avatarBlobRef: refreshed.group.avatarBlobRef } : {}),
      ...(refreshed.group.avatarKeyHex !== undefined ? { avatarKeyHex: refreshed.group.avatarKeyHex } : {}),
      ...(refreshed.group.avatarSaltHex !== undefined ? { avatarSaltHex: refreshed.group.avatarSaltHex } : {}),
      ...(refreshed.group.avatarSha256Hex !== undefined ? { avatarSha256Hex: refreshed.group.avatarSha256Hex } : {}),
      ...(refreshed.group.avatarMimeType !== undefined ? { avatarMimeType: refreshed.group.avatarMimeType } : {}),
      version: nextVersion,
    };

    const encrypted = await this.crypto.encryptGroupMetadata(
      newKey,
      conversationId,
      nextVersion,
      textEncoder.encode(JSON.stringify(metaPlain)),
    );

    const token = await this.getAccessToken();
    const res = await this.groupsApi.updateGroupMetadata(token, conversationId, {
      expectedMetaVersion: refreshed.group.metaVersion,
      encryptedMetadata: toBase64(encrypted),
    });

    const clearInvite =
      clearedInviteId !== undefined && refreshed.group.activeInviteId === clearedInviteId;
    const updated: StoredConversation = {
      ...refreshed,
      updatedAt: this.now(),
      group: {
        ...refreshed.group,
        groupMetaKeyHex: newKeyHex,
        metaVersion: res.metaVersion,
        ...(clearInvite ? { activeInviteToken: undefined, activeInviteId: undefined } : {}),
      },
    };
    await this.messageStore.upsertConversation(updated);
    this.onGroupChanged?.(updated);

    await this.broadcastGroupMetaKey(conversationId, newKeyHex, res.metaVersion);
    return updated;
  }

  private async uploadGroupAvatar(
    conversationId: string,
    avatar: GroupAvatarInput,
  ): Promise<{
    avatarBlobRef: string;
    avatarKeyHex: string;
    avatarSaltHex: string;
    avatarSha256Hex: string;
    avatarMimeType: string;
  }> {
    if (this.mediaApi === undefined) {
      throw new Error('groups: mediaApi is required to upload a group avatar');
    }
    const encrypted = await this.crypto.encryptMediaBlob(avatar.bytes);
    const token = await this.getAccessToken();
    const init = await this.mediaApi.initUpload(token, {
      conversationId,
      ciphertextSizeBytes: encrypted.ciphertext.byteLength,
      mediaClass: 'small',
    });
    if (init.uploadUrl === undefined) {
      throw new Error('groups: expected single-shot uploadUrl for group avatar');
    }
    const put = await this.mediaApi.putPresignedUrl(init.uploadUrl, encrypted.ciphertext);
    await this.mediaApi.completeUpload(
      token,
      init.blobId,
      put.etag ? [{ partNumber: 1, etag: put.etag }] : [],
    );

    return {
      avatarBlobRef: init.blobId,
      avatarKeyHex: bytesToHex(encrypted.blobKey),
      avatarSaltHex: bytesToHex(encrypted.salt),
      avatarSha256Hex: bytesToHex(encrypted.ciphertextSha256),
      avatarMimeType: avatar.mimeType,
    };
  }

  /** Ends every wait for an unanswered Commit. Call it when the account signs out or the engine is replaced. */
  stop(): void {
    this.stopped = true;
  }

  /**
   * Sends a staged Commit until the server answers. A lost answer does not tell whether the Commit was taken, and the
   * server never sends a device its own Commit: dropping one that was taken would leave this device on the old epoch
   * for good. The server answers a repeat of the same `envelopeId` with its first result, so repeating is safe.
   * Resolves once the server confirms the Commit, rejects once it refuses it for good or has clearly not taken it.
   */
  private async submitCommit<T extends object>(
    firstToken: string,
    conversationId: string,
    expectedEpoch: number,
    send: (accessToken: string) => Promise<T>,
    readEpoch: (accessToken: string) => Promise<number> = async (tok) =>
      (await this.groupsApi.getGroup(tok, conversationId)).epoch,
  ): Promise<T> {
    let refusals = 0;
    this.repeatedCommits.delete(conversationId);
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) this.repeatedCommits.add(conversationId);
      let failure: unknown;
      try {
        const answer: T | undefined = await send(attempt === 0 ? firstToken : await this.getAccessToken());
        // A connection cut inside the answer leaves no body.
        if (typeof answer === 'object' && answer !== null) return answer;
      } catch (err) {
        if (attempt === 0 && !isLostAnswer(err)) throw err;
        failure = err;
      }
      if (isRefusal(failure)) {
        refusals += 1;
        if (refusals >= MAX_REFUSED_REPEATS) throw failure;
      } else {
        refusals = 0;
        const answeredWithFailure =
          failure instanceof GroupsApiError &&
          failure.status !== 0 &&
          failure.code !== 'UNAUTHENTICATED' &&
          failure.code !== 'RATE_LIMITED';
        if (answeredWithFailure && attempt >= REPEATS_BEFORE_EPOCH_CHECK && (await this.isStillAtEpoch(readEpoch, expectedEpoch))) {
          throw failure;
        }
      }
      if (this.stopped) throw new CommitUnconfirmedError();
      this.signalWaiting.get(conversationId)?.();
      await this.sleep(LOST_ANSWER_RETRY_DELAYS_MS[Math.min(attempt, LOST_ANSWER_RETRY_DELAYS_MS.length - 1)]!);
      if (this.stopped) throw new CommitUnconfirmedError();
    }
  }

  /** True only when the server says that the group has not moved past `epoch`. */
  private async isStillAtEpoch(readEpoch: (accessToken: string) => Promise<number>, epoch: number): Promise<boolean> {
    try {
      return (await readEpoch(await this.getAccessToken())) <= epoch;
    } catch {
      return false;
    }
  }

  /** Reads again what arrived while an accepted Commit was not applied yet. */
  private async syncAfterRepeat(conversationId: string): Promise<void> {
    if (!this.repeatedCommits.delete(conversationId)) return;
    await this.syncMailbox?.().catch(() => undefined);
  }

  private async withEpochConflictRetry(
    conversationId: string,
    attemptFn: () => Promise<void>,
  ): Promise<void> {
    const previous = this.commitQueues.get(conversationId);
    let signal: () => void = () => undefined;
    const ownWaiting = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const run = (previous?.settled ?? Promise.resolve()).then(() => {
      this.signalWaiting.set(conversationId, signal);
      return this.runCommitAttempts(conversationId, attemptFn);
    });
    const entry = {
      settled: run.catch(() => undefined),
      waiting: previous === undefined ? ownWaiting : Promise.race([ownWaiting, previous.waiting]),
    };
    this.commitQueues.set(conversationId, entry);
    try {
      await run;
    } finally {
      if (this.commitQueues.get(conversationId) === entry) {
        this.commitQueues.delete(conversationId);
        this.signalWaiting.delete(conversationId);
      }
    }
  }

  /**
   * Awaits a change of the group, but not the repeats of an unanswered one: those go on in the background. Revoking an
   * own device and the changes of the other groups must not depend on one group that does not answer.
   */
  private async withoutRepeats(conversationId: string, change: Promise<void>): Promise<void> {
    const waiting = this.commitQueues.get(conversationId)?.waiting;
    await (waiting === undefined ? change : Promise.race([change, waiting]));
  }

  private async runCommitAttempts(
    conversationId: string,
    attemptFn: () => Promise<void>,
  ): Promise<void> {
    const groupIdBytes = hexToBytes(conversationId);
    for (let attempt = 0; attempt <= MAX_EPOCH_CONFLICT_RETRIES; attempt += 1) {
      if (this.stopped) throw new CommitUnconfirmedError();
      try {
        await attemptFn();
        await this.syncAfterRepeat(conversationId);
        return;
      } catch (err) {
        if (err instanceof CommitUnconfirmedError) throw err;
        if (isEpochConflict(err) && attempt < MAX_EPOCH_CONFLICT_RETRIES) {
          await this.crypto.clearPendingCommit(groupIdBytes).catch(() => undefined);
          await this.syncMailbox?.();
          continue;
        }
        await this.crypto.clearPendingCommit(groupIdBytes).catch(() => undefined);
        throw err;
      }
    }
  }

  private async broadcastGroupMetaKey(
    conversationId: string,
    groupMetaKeyHex: string,
    metaVersion: number,
  ): Promise<void> {
    const payload = {
      type: 'group_meta_key',
      groupMetaKeyHex,
      metaVersion,
      senderAccountId: this.accountId,
    };
    const encrypted = await this.crypto.encryptMessage(
      hexToBytes(conversationId),
      textEncoder.encode(JSON.stringify(payload)),
    );
    await this.persistMlsState();
    const token = await this.getAccessToken();
    await this.messagingApi.sendMessageEnvelope(token, conversationId, {
      envelopeId: this.generateId(),
      payload: toBase64(encrypted.ciphertext),
      kind: 'application',
    });
  }

  private async broadcastSystemEvent(
    conversationId: string,
    systemEvent: StoredGroupSystemEvent,
  ): Promise<void> {
    const sentAt = this.now();
    const messageId = this.generateId();
    const payload = {
      type: 'group_system',
      messageId,
      systemEvent,
      sentAt,
      senderAccountId: this.accountId,
    };
    const encrypted = await this.crypto.encryptMessage(
      hexToBytes(conversationId),
      textEncoder.encode(JSON.stringify(payload)),
    );
    await this.persistMlsState();
    const token = await this.getAccessToken();
    await this.messagingApi.sendMessageEnvelope(token, conversationId, {
      envelopeId: this.generateId(),
      payload: toBase64(encrypted.ciphertext),
      kind: 'application',
    });
  }

  private async persistGroupDetails(
    details: GroupDetailsDto,
    metaKeyHex: string | undefined,
    decryptedMeta: GroupMetadataPlaintext | undefined,
    existing?: StoredConversation,
  ): Promise<StoredConversation> {
    const ts = this.now();
    const members = dtoMembersToStored(details);
    const selfMember = members.find((m) => m.accountId === this.accountId);
    const myRole: GroupRole = selfMember?.role ?? existing?.group?.myRole ?? 'MEMBER';
    const prevGroup = existing?.group;
    const stalePreRemovalSnapshot =
      prevGroup?.removed === true && details.epoch < prevGroup.epoch;
    const removed = selfMember === undefined || stalePreRemovalSnapshot;
    const hasMeta = decryptedMeta !== undefined;
    const description = hasMeta ? decryptedMeta.description : prevGroup?.description;
    const avatarBlobRef = hasMeta ? decryptedMeta.avatarBlobRef : prevGroup?.avatarBlobRef;
    const avatarKeyHex = hasMeta ? decryptedMeta.avatarKeyHex : prevGroup?.avatarKeyHex;
    const avatarSaltHex = hasMeta ? decryptedMeta.avatarSaltHex : prevGroup?.avatarSaltHex;
    const avatarSha256Hex = hasMeta ? decryptedMeta.avatarSha256Hex : prevGroup?.avatarSha256Hex;
    const avatarMimeType = hasMeta ? decryptedMeta.avatarMimeType : prevGroup?.avatarMimeType;

    const groupState: StoredGroupState = {
      title: decryptedMeta?.title ?? prevGroup?.title ?? '',
      ...(description !== undefined ? { description } : {}),
      ...(avatarBlobRef !== undefined ? { avatarBlobRef } : {}),
      ...(avatarKeyHex !== undefined ? { avatarKeyHex } : {}),
      ...(avatarSaltHex !== undefined ? { avatarSaltHex } : {}),
      ...(avatarSha256Hex !== undefined ? { avatarSha256Hex } : {}),
      ...(avatarMimeType !== undefined ? { avatarMimeType } : {}),
      metaVersion: details.metaVersion,
      ...(metaKeyHex !== undefined ? { groupMetaKeyHex: metaKeyHex } : {}),
      epoch: details.epoch,
      myRole,
      removed,
      closed: details.closed,
      members,
      ...(prevGroup?.activeInviteToken !== undefined ? { activeInviteToken: prevGroup.activeInviteToken } : {}),
      ...(prevGroup?.activeInviteId !== undefined ? { activeInviteId: prevGroup.activeInviteId } : {}),
    };

    const conv: StoredConversation = {
      conversationId: details.conversationId,
      groupId: details.conversationId,
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: existing?.lastMessageAt ?? details.createdAtMs,
      ...(existing?.lastMessagePreview !== undefined ? { lastMessagePreview: existing.lastMessagePreview } : {}),
      unreadCount: existing?.unreadCount ?? 0,
      createdAt: existing?.createdAt ?? details.createdAtMs,
      updatedAt: ts,
      group: groupState,
    };

    await this.messageStore.upsertConversation(conv);
    this.onGroupChanged?.(conv);
    return conv;
  }

  private async persistMlsState(): Promise<void> {
    const state = await this.crypto.exportDeviceState();
    await this.mlsStateStore.save(state);
  }
}
