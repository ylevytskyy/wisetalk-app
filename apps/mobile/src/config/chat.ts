import { createContactsApi, createMediaApi, createMessagingApi, createPrivacyApi } from '@wisetalk/client-api';
import { decryptMediaBlob, encryptMediaBlob } from '@wisetalk/client-crypto';
import { RealtimeClient } from '@wisetalk/client-realtime';
import {
  createMediaCache,
  createMessageStore,
  createMlsStateStore,
  createSecretStore,
  type MediaCache,
  type MediaCacheCipher,
  type MediaCacheFileSystem,
  type MessageStore,
  type MlsStateStore,
} from '@wisetalk/client-store';
import {
  ChatEngine,
  createWebMediaPreprocessor,
  type ChatEngineLike,
  type ChatEngineOptions,
  type ChatEngineSnapshot,
} from '@wisetalk/features-chat';
import { Platform } from 'react-native';

import { resolveAuthBaseUrl } from './auth-base-url';
import type { Platform as AppPlatform } from './endpoints';
import { getEndpoints } from './env';
import { createProfileNameStore } from './profile-name';

export const REALTIME_DEV_PORT = 4205;
const FALLBACK_WS_URL = `ws://127.0.0.1:${REALTIME_DEV_PORT}/v1/ws`;

export interface ChatWsUrlInput {
  platform: AppPlatform;
  dev: boolean;
  devHost?: string;
  apiUrl?: string;
  wsUrl?: string;
  /** `window.location.origin` on web, if available. */
  webOrigin?: string;
}

function httpToWs(base: string): string {
  const trimmed = base.replace(/\/+$/, '');
  const converted = trimmed.startsWith('https://')
    ? `wss://${trimmed.slice('https://'.length)}`
    : trimmed.startsWith('http://')
      ? `ws://${trimmed.slice('http://'.length)}`
      : trimmed;
  return converted.endsWith('/v1/ws') ? converted : `${converted}/v1/ws`;
}

/**
 * Resolves the `realtime` WebSocket URL.
 * Priority: `EXPO_PUBLIC_WS_URL` > `EXPO_PUBLIC_API_URL` > same-origin `/v1/ws` on web production export >
 * local dev host `:4205/v1/ws` > `ws://127.0.0.1:4205/v1/ws`.
 */
export function resolveChatWsUrl({ platform, dev, devHost, apiUrl, wsUrl, webOrigin }: ChatWsUrlInput): string {
  if (wsUrl && wsUrl.trim().length > 0) return wsUrl.trim();
  if (apiUrl && apiUrl.trim().length > 0) return httpToWs(apiUrl.trim());
  if (platform === 'web' && !dev && webOrigin && webOrigin.trim().length > 0) {
    return httpToWs(webOrigin.trim());
  }
  if (dev) {
    const host = devHost || (platform === 'android' ? '10.0.2.2' : '127.0.0.1');
    return `ws://${host}:${REALTIME_DEV_PORT}/v1/ws`;
  }
  return FALLBACK_WS_URL;
}

const IDLE_SNAPSHOT: ChatEngineSnapshot = {
  connectionState: 'disconnected',
  conversations: [],
  messagesByConversation: {},
  typingByConversation: {},
  presenceByAccount: {},
  privacySettings: { readReceipts: true, presence: 'contacts' },
  transferProgressByMessageId: {},
  profileNamesByAccount: {},
};

/** Safe inert engine used while the encrypted local MessageStore finishes opening. */
export const IDLE_CHAT_ENGINE: ChatEngineLike = {
  subscribe: () => () => undefined,
  getSnapshot: () => IDLE_SNAPSHOT,
  discoverContacts: async () => [],
  startOrGetConversation: async () => {
    throw new Error('ChatEngine is still initializing');
  },
  sendText: async () => {
    throw new Error('ChatEngine is still initializing');
  },
  sendMedia: async () => {
    throw new Error('ChatEngine is still initializing');
  },
  retryMediaUpload: async () => {
    throw new Error('ChatEngine is still initializing');
  },
  cancelMediaUpload: async () => undefined,
  downloadMedia: async () => {
    throw new Error('ChatEngine is still initializing');
  },
  getCachedMedia: async () => null,
  markRead: async () => undefined,
  sendTyping: async () => false,
  getPrivacySettings: async () => IDLE_SNAPSHOT.privacySettings,
  setPrivacySettings: async (settings) => settings,
  subscribePresence: () => false,
  getProfileName: async () => null,
  setProfileName: async () => {
    throw new Error('ChatEngine is still initializing');
  },
};

let engineOverride: ChatEngineLike | undefined;

/** Replaces the mobile ChatEngine for route tests. Pass `undefined` to restore default construction. */
export function overrideChatEngine(engine: ChatEngineLike | undefined): void {
  engineOverride = engine;
}

export function getChatEngineOverride(): ChatEngineLike | undefined {
  return engineOverride;
}

function createNativeMediaCipher(): MediaCacheCipher {
  const HEADER_LEN = 32 + 16 + 32; // blobKey (32) + salt (16) + ciphertextSha256 (32)
  return {
    async encrypt(plaintext: Uint8Array): Promise<Uint8Array> {
      const enc = await encryptMediaBlob(plaintext);
      const out = new Uint8Array(HEADER_LEN + enc.ciphertext.length);
      out.set(enc.blobKey, 0);
      out.set(enc.salt, 32);
      out.set(enc.ciphertextSha256, 48);
      out.set(enc.ciphertext, HEADER_LEN);
      return out;
    },
    async decrypt(sealed: Uint8Array): Promise<Uint8Array> {
      if (sealed.length < HEADER_LEN) {
        throw new Error('native-media-cache: truncated sealed entry');
      }
      const blobKey = sealed.subarray(0, 32);
      const salt = sealed.subarray(32, 48);
      const sha256 = sealed.subarray(48, HEADER_LEN);
      const ciphertext = sealed.subarray(HEADER_LEN);
      return decryptMediaBlob(ciphertext, blobKey, salt, sha256);
    },
  };
}

function createMemoryMediaFs(): MediaCacheFileSystem {
  const files = new Map<string, Uint8Array>();
  return {
    async readFile(filePath: string): Promise<Uint8Array | null> {
      return files.get(filePath) ?? null;
    },
    async writeFile(filePath: string, data: Uint8Array): Promise<void> {
      files.set(filePath, new Uint8Array(data));
    },
    async deleteFile(filePath: string): Promise<void> {
      files.delete(filePath);
    },
    async listDir(dir: string): Promise<string[]> {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const names: string[] = [];
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) {
          names.push(key.slice(prefix.length));
        }
      }
      return names;
    },
    async makeDir(): Promise<void> {
      // No-op for in-memory encrypted store.
    },
    async deleteDir(dir: string): Promise<void> {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      for (const key of Array.from(files.keys())) {
        if (key.startsWith(prefix)) files.delete(key);
      }
    },
  };
}

export function createMobileRealtimeClient(getAccessToken: () => Promise<string>): RealtimeClient {
  const webOrigin =
    typeof globalThis !== 'undefined' && 'location' in globalThis
      ? (globalThis as { location?: { origin?: string } }).location?.origin
      : undefined;
  const wsUrl = resolveChatWsUrl({
    platform: Platform.OS,
    dev: __DEV__,
    devHost: process.env.EXPO_PUBLIC_DEV_HOST,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    wsUrl: process.env.EXPO_PUBLIC_WS_URL,
    webOrigin,
  });
  return new RealtimeClient({
    url: wsUrl,
    getAccessToken,
    refreshAccessToken: getAccessToken,
  });
}

export function createMobileMediaCache(): Promise<MediaCache> {
  return Platform.OS === 'web'
    ? createMediaCache()
    : createMediaCache({ cipher: createNativeMediaCipher(), fs: createMemoryMediaFs() });
}

export async function createMobileChatEngine(params: {
  accountId: string;
  deviceId: string;
  getAccessToken: () => Promise<string>;
  /** Optional shared `RealtimeClient` lifted so `ChatEngine` and `CallEngine` share one WS connection. */
  realtime?: RealtimeClient;
  /** Optional shared `MessageStore` lifted so `ChatEngine` and `GroupsEngine` share one local store. */
  messageStore?: MessageStore;
  /** Optional shared `MlsStateStore` lifted so `ChatEngine` and `GroupsEngine` share MLS persistence. */
  mlsStateStore?: MlsStateStore;
  /** Optional shared `MediaCache` lifted so `DevicesEngine` can wipe it on revocation. */
  mediaCache?: MediaCache;
  onGroupCommitProcessed?: ChatEngineOptions['onGroupCommitProcessed'];
  onGroupMetaKeyReceived?: ChatEngineOptions['onGroupMetaKeyReceived'];
  onGroupWelcomeReceived?: ChatEngineOptions['onGroupWelcomeReceived'];
  onGroupSystemEventReceived?: ChatEngineOptions['onGroupSystemEventReceived'];
  onMlsEpochAdvanced?: ChatEngineOptions['onMlsEpochAdvanced'];
  isGroupConversation?: ChatEngineOptions['isGroupConversation'];
  getOwnDeviceIds?: ChatEngineOptions['getOwnDeviceIds'];
}): Promise<ChatEngine> {
  const baseUrl = resolveAuthBaseUrl({
    platform: Platform.OS,
    restBaseUrl: () => getEndpoints().restBaseUrl,
    webApiOrigin: process.env.EXPO_PUBLIC_WEB_API_ORIGIN,
    dev: __DEV__,
  });

  const [messageStore, mediaCache] = await Promise.all([
    params.messageStore !== undefined ? Promise.resolve(params.messageStore) : createMessageStore(),
    params.mediaCache !== undefined ? Promise.resolve(params.mediaCache) : createMobileMediaCache(),
  ]);
  const secrets = createSecretStore();
  const mlsStateStore = params.mlsStateStore ?? createMlsStateStore();
  const http = {
    baseUrl,
    clientType: Platform.OS === 'web' ? ('web' as const) : ('native' as const),
    fingerprint: async () => (await secrets.get('install-id')) ?? params.deviceId,
  };
  const realtime = params.realtime ?? createMobileRealtimeClient(params.getAccessToken);

  return new ChatEngine({
    accountId: params.accountId,
    deviceId: params.deviceId,
    getAccessToken: params.getAccessToken,
    contactsApi: createContactsApi(http),
    messagingApi: createMessagingApi(http),
    privacyApi: createPrivacyApi(http),
    mediaApi: createMediaApi(http),
    realtime,
    messageStore,
    mlsStateStore,
    mediaCache,
    profileNameStore: createProfileNameStore(secrets, params.accountId),
    ...(params.onGroupCommitProcessed !== undefined ? { onGroupCommitProcessed: params.onGroupCommitProcessed } : {}),
    ...(params.onGroupMetaKeyReceived !== undefined ? { onGroupMetaKeyReceived: params.onGroupMetaKeyReceived } : {}),
    ...(params.onGroupWelcomeReceived !== undefined ? { onGroupWelcomeReceived: params.onGroupWelcomeReceived } : {}),
    ...(params.onGroupSystemEventReceived !== undefined
      ? { onGroupSystemEventReceived: params.onGroupSystemEventReceived }
      : {}),
    ...(params.onMlsEpochAdvanced !== undefined ? { onMlsEpochAdvanced: params.onMlsEpochAdvanced } : {}),
    ...(params.isGroupConversation !== undefined ? { isGroupConversation: params.isGroupConversation } : {}),
    ...(params.getOwnDeviceIds !== undefined ? { getOwnDeviceIds: params.getOwnDeviceIds } : {}),
    ...(Platform.OS === 'web' ? { mediaPreprocessAdapter: createWebMediaPreprocessor() } : {}),
  });
}
