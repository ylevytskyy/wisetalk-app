import { createGroupsApi, createKeysApi, createMediaApi, createMessagingApi } from '@wisetalk/client-api';
import {
  createSecretStore,
  type MessageStore,
  type MlsStateStore,
  type StoredConversation,
} from '@wisetalk/client-store';
import { DEFAULT_INVITE_BASE_URL, GroupsEngine, type GroupsEngineLike } from '@wisetalk/features-groups';
import { Platform } from 'react-native';

import { resolveAuthBaseUrl } from './auth-base-url';
import { getEndpoints } from './env';

/** Safe inert groups engine used while the session / chat engine finishes initializing. */
export const IDLE_GROUPS_ENGINE: GroupsEngineLike = {
  createGroup: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  addMembers: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  removeMember: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  leaveGroup: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  setMemberRole: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  updateMetadata: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  createInviteLink: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  revokeInviteLink: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  previewInviteLink: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  joinByInviteLink: async () => {
    throw new Error('GroupsEngine is still initializing');
  },
  refreshGroup: async () => null,
};

let groupsEngineOverride: GroupsEngineLike | undefined;

/** Replaces the mobile GroupsEngine for route tests. Pass `undefined` to restore default construction. */
export function overrideGroupsEngine(engine: GroupsEngineLike | undefined): void {
  groupsEngineOverride = engine;
}

export function getGroupsEngineOverride(): GroupsEngineLike | undefined {
  return groupsEngineOverride;
}

function resolveInviteBaseUrl(): string {
  if (
    Platform.OS === 'web' &&
    typeof globalThis !== 'undefined' &&
    'location' in globalThis
  ) {
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
    if (origin && origin.startsWith('http')) return origin;
  }
  return DEFAULT_INVITE_BASE_URL;
}

export function createMobileGroupsEngine(params: {
  accountId: string;
  deviceId: string;
  getAccessToken: () => Promise<string>;
  messageStore: MessageStore;
  mlsStateStore: MlsStateStore;
  syncMailbox: () => Promise<void>;
  onGroupChanged: (conversation: StoredConversation) => void;
  onMlsEpochAdvanced?: (event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
  }) => Promise<void> | void;
  getOwnDeviceIds?: () => Promise<string[]>;
}): GroupsEngine {
  const baseUrl = resolveAuthBaseUrl({
    platform: Platform.OS,
    restBaseUrl: () => getEndpoints().restBaseUrl,
    webApiOrigin: process.env.EXPO_PUBLIC_WEB_API_ORIGIN,
    dev: __DEV__,
  });
  const secrets = createSecretStore();
  const http = {
    baseUrl,
    clientType: Platform.OS === 'web' ? ('web' as const) : ('native' as const),
    fingerprint: async () => (await secrets.get('install-id')) ?? params.deviceId,
  };

  return new GroupsEngine({
    accountId: params.accountId,
    deviceId: params.deviceId,
    getAccessToken: params.getAccessToken,
    groupsApi: createGroupsApi(http),
    keysApi: createKeysApi(http),
    messagingApi: createMessagingApi(http),
    mediaApi: createMediaApi(http),
    messageStore: params.messageStore,
    mlsStateStore: params.mlsStateStore,
    inviteBaseUrl: resolveInviteBaseUrl(),
    syncMailbox: params.syncMailbox,
    onGroupChanged: params.onGroupChanged,
    ...(params.onMlsEpochAdvanced !== undefined ? { onMlsEpochAdvanced: params.onMlsEpochAdvanced } : {}),
    ...(params.getOwnDeviceIds !== undefined ? { getOwnDeviceIds: params.getOwnDeviceIds } : {}),
  });
}
