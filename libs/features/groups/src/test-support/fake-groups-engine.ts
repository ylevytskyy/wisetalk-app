import type { GroupRole, StoredConversation } from '@wisetalk/client-store';

import type { GroupsEngineLike } from '../context';
import type {
  CreateGroupInput,
  GroupInviteLinkResult,
  GroupInvitePreview,
  GroupMemberInput,
  UpdateGroupMetadataPatch,
} from '../engine';

export interface FakeGroupsEngine extends GroupsEngineLike {
  calls: {
    createGroup: CreateGroupInput[];
    addMembers: Array<{ conversationId: string; members: GroupMemberInput[] }>;
    removeMember: Array<{ conversationId: string; targetAccountId: string }>;
    leaveGroup: string[];
    setMemberRole: Array<{ conversationId: string; targetAccountId: string; role: GroupRole }>;
    updateMetadata: Array<{ conversationId: string; patch: UpdateGroupMetadataPatch }>;
    createInviteLink: string[];
    revokeInviteLink: Array<{ conversationId: string; inviteId: string }>;
    previewInviteLink: string[];
    joinByInviteLink: string[];
    refreshGroup: string[];
  };
}

export function createSampleGroupConversation(overrides: Partial<StoredConversation> = {}): StoredConversation {
  return {
    conversationId: 'grp-1',
    groupId: 'grp-1',
    kind: 'group',
    peerAccountId: '',
    peerDeviceId: '',
    lastMessageAt: 1_700_000_000_000,
    unreadCount: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    group: {
      title: 'Weekend Trip',
      description: 'Carpathians hiking',
      metaVersion: 1,
      groupMetaKeyHex: '11'.repeat(32),
      epoch: 1,
      myRole: 'ADMIN',
      removed: false,
      closed: false,
      members: [
        {
          accountId: 'acc-alice',
          role: 'ADMIN',
          joinedAtMs: 1_700_000_000_000,
          devices: [{ deviceId: 'dev-alice', identityPublicKeyBase64: 'YWxpY2U=' }],
        },
        {
          accountId: 'acc-bob',
          role: 'MEMBER',
          joinedAtMs: 1_700_000_000_100,
          devices: [{ deviceId: 'dev-bob', identityPublicKeyBase64: 'Ym9i' }],
        },
      ],
    },
    ...overrides,
  };
}

export function createFakeGroupsEngine(overrides: Partial<GroupsEngineLike> = {}): FakeGroupsEngine {
  const calls: FakeGroupsEngine['calls'] = {
    createGroup: [],
    addMembers: [],
    removeMember: [],
    leaveGroup: [],
    setMemberRole: [],
    updateMetadata: [],
    createInviteLink: [],
    revokeInviteLink: [],
    previewInviteLink: [],
    joinByInviteLink: [],
    refreshGroup: [],
  };

  return {
    calls,
    async createGroup(input): Promise<StoredConversation> {
      calls.createGroup.push(input);
      return createSampleGroupConversation({
        group: {
          ...createSampleGroupConversation().group!,
          title: input.title,
          description: input.description,
        },
      });
    },
    async addMembers(conversationId, members): Promise<StoredConversation> {
      calls.addMembers.push({ conversationId, members });
      return createSampleGroupConversation({ conversationId });
    },
    async removeMember(conversationId, targetAccountId): Promise<StoredConversation> {
      calls.removeMember.push({ conversationId, targetAccountId });
      return createSampleGroupConversation({ conversationId });
    },
    async leaveGroup(conversationId) {
      calls.leaveGroup.push(conversationId);
      return { promotedAdminAccountId: 'acc-bob', groupClosed: false };
    },
    async setMemberRole(conversationId, targetAccountId, role): Promise<StoredConversation> {
      calls.setMemberRole.push({ conversationId, targetAccountId, role });
      return createSampleGroupConversation({ conversationId });
    },
    async updateMetadata(conversationId, patch): Promise<StoredConversation> {
      calls.updateMetadata.push({ conversationId, patch });
      return createSampleGroupConversation({ conversationId });
    },
    async createInviteLink(conversationId): Promise<GroupInviteLinkResult> {
      calls.createInviteLink.push(conversationId);
      return {
        inviteId: 'inv-1',
        token: 'tok-123',
        inviteUrl: 'https://wisetalk.wiseland.dev/g/tok-123#ERERERERERERERERERERERERERERERERERERERERERE',
        expiresAtMs: 0,
        maxUses: 0,
      };
    },
    async revokeInviteLink(conversationId, inviteId): Promise<StoredConversation> {
      calls.revokeInviteLink.push({ conversationId, inviteId });
      return createSampleGroupConversation({ conversationId });
    },
    async previewInviteLink(inviteUrl): Promise<GroupInvitePreview> {
      calls.previewInviteLink.push(inviteUrl);
      return {
        conversationId: 'grp-1',
        title: 'Weekend Trip',
        description: 'Carpathians hiking',
        metaVersion: 1,
        memberCount: 3,
        currentEpoch: 2,
        alreadyMember: false,
        groupInfoBase64: 'Z3JvdXBpbmZv',
      };
    },
    async joinByInviteLink(inviteUrl): Promise<StoredConversation> {
      calls.joinByInviteLink.push(inviteUrl);
      return createSampleGroupConversation({ conversationId: 'grp-1' });
    },
    async refreshGroup(conversationId): Promise<StoredConversation | null> {
      calls.refreshGroup.push(conversationId);
      return createSampleGroupConversation({ conversationId });
    },
    ...overrides,
  };
}
