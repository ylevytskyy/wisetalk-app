import { createDevicesApi, createTransfersApi, type DevicesApi, type TransfersApi } from '@wisetalk/client-api';
import type { RealtimeClient } from '@wisetalk/client-realtime';
import type { MediaCache, MessageStore } from '@wisetalk/client-store';
import { DevicesEngine, type ConversationSyncDelegate } from '@wisetalk/features-devices';
import { Platform } from 'react-native';

import { resolveAuthBaseUrl } from './auth-base-url';
import { getEndpoints } from './env';

const CLIENT_TYPE = Platform.OS === 'web' ? 'web' : 'native';
const edgeBaseUrl = () =>
  resolveAuthBaseUrl({
    platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web',
    restBaseUrl: () => getEndpoints().restBaseUrl,
    webApiOrigin: process.env['EXPO_PUBLIC_WEB_API_ORIGIN'],
    dev: typeof __DEV__ !== 'undefined' ? __DEV__ : false,
  });

let pendingLinkHistory: { sessionId: string; linkSecret: Uint8Array } | undefined;

export function setPendingLinkHistory(session: { sessionId: string; linkSecret: Uint8Array } | undefined): void {
  pendingLinkHistory = session;
}

export function consumePendingLinkHistory(): { sessionId: string; linkSecret: Uint8Array } | undefined {
  const current = pendingLinkHistory;
  pendingLinkHistory = undefined;
  return current;
}

export function createMobileDevicesApi() {
  return createDevicesApi({ baseUrl: edgeBaseUrl(), clientType: CLIENT_TYPE });
}

export function createMobileTransfersApi() {
  return createTransfersApi({ baseUrl: edgeBaseUrl(), clientType: CLIENT_TYPE });
}

export function createMobileDevicesEngine(deps: {
  getAccessToken: () => Promise<string>;
  messageStore: MessageStore;
  mediaCache?: MediaCache;
  realtime?: RealtimeClient;
  syncDelegate: ConversationSyncDelegate;
}): DevicesEngine {
  return new DevicesEngine({
    devicesApi: createMobileDevicesApi(),
    transfersApi: createMobileTransfersApi(),
    getAccessToken: deps.getAccessToken,
    messageStore: deps.messageStore,
    ...(deps.mediaCache !== undefined ? { mediaCache: deps.mediaCache } : {}),
    realtime: deps.realtime,
    syncDelegate: deps.syncDelegate,
  });
}

const IDLE_DEVICES_API: DevicesApi = {
  listDevices: async () => ({ devices: [] }),
  revokeDevice: async () => ({ revoked: true }),
  createLinkSession: async () => {
    throw new Error('DevicesEngine is still initializing');
  },
  approveLinkSession: async () => {
    throw new Error('DevicesEngine is still initializing');
  },
  completeLinkSession: async () => ({ status: 'pending' }),
  publishHistoryReady: async () => ({ expiresAtMs: 0 }),
  getHistoryReady: async () => ({ ready: false }),
};

const IDLE_TRANSFERS_API: TransfersApi = {
  initTransferUpload: async () => {
    throw new Error('DevicesEngine is still initializing');
  },
  getTransferDownloadUrl: async () => {
    throw new Error('DevicesEngine is still initializing');
  },
  ackTransferBlob: async () => ({ deleted: true }),
  uploadCiphertext: async () => undefined,
  downloadCiphertext: async () => new Uint8Array(),
};

export const IDLE_DEVICES_ENGINE = new DevicesEngine({
  devicesApi: IDLE_DEVICES_API,
  transfersApi: IDLE_TRANSFERS_API,
  getAccessToken: async () => '',
  messageStore: {
    upsertConversation: async () => undefined,
    listConversations: async () => [],
    getConversation: async () => null,
    saveMessage: async () => undefined,
    getMessage: async () => null,
    listMessages: async () => [],
    updateReceipt: async () => undefined,
    updateMediaTransferState: async () => undefined,
    bufferPreWelcome: async () => undefined,
    drainPreWelcome: async () => [],
    exportHistoryWindow: async () => ({ conversations: [], messages: [] }),
    importHistoryBatch: async () => ({ importedConversations: 0, importedMessages: 0 }),
    clearAll: async () => undefined,
  },
  syncDelegate: {
    addOwnDevice: async () => undefined,
    removeOwnDevice: async () => undefined,
    reloadAllConversations: async () => undefined,
    adoptLinkedSession: async () => undefined,
    clearAuthSession: async () => undefined,
  },
});
