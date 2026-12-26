import type {
  ContactsApi,
  MailboxEnvelope,
  MediaApi,
  MessagingApi,
  PrivacyApi,
  PrivacySettings,
} from '@wisetalk/client-api';
import * as defaultCrypto from '@wisetalk/client-crypto';
import {
  MEDIA_CHUNK_SIZE,
  UnknownGroupError,
  type CreatedConversation,
  type DecryptedMessage,
  type EncryptedMessage,
  type GroupMember,
  type JoinedConversation,
  type OprfBlindResult,
  type ProcessedCommit,
} from '@wisetalk/client-crypto';
import type {
  EnvelopeDeliverFrame,
  PresenceStatus,
  PresenceUpdateFrame,
  RealtimeClient,
  RealtimeConnectionState,
  TypingDeliverFrame,
} from '@wisetalk/client-realtime';
import type {
  BufferedEnvelope,
  CachedMediaEntry,
  StoredGroupSystemEvent,
  MediaCache,
  MediaTransferState,
  MessageStore,
  MlsStateStore,
  StoredCallEvent,
  StoredConversation,
  StoredMessage,
} from '@wisetalk/client-store';
import { discoverContacts, type DiscoveredContact } from './contacts';
import { bytesToHex, fromBase64, hexToBytes, toBase64 } from './encoding';
import { MediaDownloadManager, shouldAutoDownload, type MediaDecryptCrypto } from './media/download';
import { toStoredMediaAttachment, type MediaPointer } from './media/payload';
import {
  preprocessMediaDraft,
  type MediaDraft,
  type MediaPreprocessAdapter,
  type ProcessedMediaDraft,
} from './media/preprocess';
import { MediaUploadManager, type MediaEncryptCrypto } from './media/upload';
import {
  decodeChatPayload,
  encodeChatPayload,
  normalizeProfileName,
  type CallEventPayload,
  type MediaPayload,
  type TextPayload,
} from './receipts';
import { reconcileConcurrentStart } from './reconcile';

const DEFAULT_TYPING_TTL_MS = 5_000;
const DEFAULT_MAILBOX_RETRY_MS = 5_000;
const MAX_MAILBOX_RETRY_MS = 60_000;
const MAX_GROUP_RECEIPT_ACCOUNTS = 32;
const MAX_GROUP_TYPING_DEVICES = 64;
const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  readReceipts: true,
  presence: 'contacts',
};

export interface ChatCrypto {
  createConversation(peerKeyPackage: Uint8Array): Promise<CreatedConversation>;
  joinFromWelcome(welcome: Uint8Array): Promise<JoinedConversation>;
  encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<EncryptedMessage>;
  decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): Promise<DecryptedMessage>;
  processCommit?(groupId: Uint8Array, commitBytes: Uint8Array): Promise<ProcessedCommit>;
  listGroupMembers?(groupId: Uint8Array): Promise<GroupMember[]>;
  stageAddMembers?(
    groupId: Uint8Array,
    keyPackages: Uint8Array[],
  ): Promise<{ commit: Uint8Array; welcome?: Uint8Array; groupInfo: Uint8Array; newEpoch?: number; epoch?: number }>;
  stageRemoveMembers?(
    groupId: Uint8Array,
    leafIndices: number[],
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array; newEpoch?: number; epoch?: number }>;
  mergePendingCommit?(groupId: Uint8Array): Promise<{ epoch: number }>;
  clearPendingCommit?(groupId: Uint8Array): Promise<void>;
  groupEpoch?(groupId: Uint8Array): Promise<number>;
  exportDeviceState(): Promise<Uint8Array>;
  oprfBlind(inputs: string[]): Promise<OprfBlindResult>;
  oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]>;
}

export interface PeerPresence {
  accountId: string;
  status: PresenceStatus;
  lastSeen?: number;
}

export interface ChatEngineSnapshot {
  connectionState: RealtimeConnectionState;
  conversations: readonly StoredConversation[];
  messagesByConversation: Readonly<Record<string, readonly StoredMessage[]>>;
  typingByConversation: Readonly<Record<string, boolean>>;
  /** Per-sender typing expiry timestamps (`conversationId -> { senderAccountOrDeviceId: expiresAtMs }`). */
  typingSendersByConversation?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  presenceByAccount: Readonly<Record<string, PeerPresence>>;
  privacySettings: PrivacySettings;
  transferProgressByMessageId: Readonly<Record<string, number>>;
  /** Profile names received inside E2EE payloads, keyed by sender account ID. */
  profileNamesByAccount: Readonly<Record<string, string>>;
  /** The signed-in account, so screens can name it "You" instead of looking it up as a peer. */
  selfAccountId?: string;
}

/** Device-local persistence port for the user's own profile name (mobile wires it to secure storage). */
export interface ProfileNameStore {
  get(): Promise<string | null>;
  set(name: string | null): Promise<void>;
}

export interface ChatEngineOptions {
  accountId: string;
  deviceId: string;
  getAccessToken: () => Promise<string>;
  contactsApi: ContactsApi;
  messagingApi: MessagingApi;
  privacyApi: PrivacyApi;
  realtime: RealtimeClient;
  messageStore: MessageStore;
  mlsStateStore: MlsStateStore;
  /** Optional Media API for encrypted media blob uploads/downloads. */
  mediaApi?: MediaApi;
  /** Optional app-layer encrypted local MediaCache. */
  mediaCache?: MediaCache;
  /** Optional platform adapter for image/video/voice preprocessing. */
  mediaPreprocessAdapter?: MediaPreprocessAdapter;
  /** Optional media AEAD crypto adapter (defaults to `@wisetalk/client-crypto`). */
  mediaCrypto?: MediaEncryptCrypto & MediaDecryptCrypto;
  /** Optional crypto adapter (defaults to `@wisetalk/client-crypto`). */
  crypto?: ChatCrypto;
  /** Auto-clear TTL for incoming typing indicators (default 5000 ms). */
  typingTtlMs?: number;
  /** Optional DI hook invoked after an incoming group Commit is processed (e.g., to refresh `GroupsEngine`). */
  onGroupCommitProcessed?: (conversationId: string, result: ProcessedCommit) => Promise<void> | void;
  /** Optional DI hook invoked after a `group_meta_key` MLS application message is stored. */
  onGroupMetaKeyReceived?: (
    conversationId: string,
    groupMetaKeyHex: string,
    metaVersion: number,
  ) => Promise<void> | void;
  /** Optional DI hook invoked after joining a group via an incoming Welcome. */
  onGroupWelcomeReceived?: (conversationId: string) => Promise<void> | void;
  /** Optional DI hook invoked after an incoming `group_system` event is persisted (e.g. metadata/role change). */
  onGroupSystemEventReceived?: (conversationId: string, event: StoredGroupSystemEvent) => Promise<void> | void;
  /** Optional DI hook invoked when an incoming group Commit advances the MLS epoch (M8 call key rotation). */
  onMlsEpochAdvanced?: (event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
    removedSelf?: boolean;
  }) => Promise<void> | void;
  /**
   * Optional DI predicate to disambiguate a group Welcome from a 1:1 Welcome. `undefined` or a rejection means
   * "cannot tell now": the Welcome then waits in the Mailbox and is never taken for a 1:1 chat.
   */
  isGroupConversation?: (conversationId: string) => Promise<boolean | undefined> | boolean | undefined;
  /** First delay before reading the Mailbox again for envelopes that could not be finished; doubles up to a minute. */
  mailboxRetryMs?: number;
  /** Optional persistence for the own profile name. Without it the name only lives for this engine instance. */
  profileNameStore?: ProfileNameStore;
  /** Optional DI provider returning all active device IDs of this Account (for multi-device DM creation & own-device sync, M9). */
  getOwnDeviceIds?: () => Promise<string[]>;
  now?: () => number;
  generateId?: () => string;
}

/** The envelope itself could not be opened: time alone does not help, and its content was not seen. */
class UnopenableEnvelopeError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'UnopenableEnvelopeError';
  }
}

/** The server answered and will answer the same again, unlike a network failure or an overloaded server. */
function isRefusedForGood(err: unknown): boolean {
  const status = (err as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}

function isUnknownGroupError(err: unknown): boolean {
  if (typeof UnknownGroupError === 'function' && err instanceof UnknownGroupError) {
    return true;
  }
  return err instanceof Error && (err.name === 'UnknownGroupError' || err.message.startsWith('UnknownGroupError:'));
}

function defaultGenerateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sortConversations(list: StoredConversation[]): StoredConversation[] {
  return list.slice().sort((a, b) => {
    if (b.lastMessageAt !== a.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0;
  });
}

function sortMessages(list: StoredMessage[]): StoredMessage[] {
  return list.slice().sort((a, b) => {
    if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt;
    return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
  });
}

const RECEIPT_RANK: Record<StoredMessage['receiptStatus'], number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/**
 * 1:1 E2EE Chat domain engine orchestrating `client-crypto` (MLS + OPRF), `MessageStore`,
 * `MlsStateStore`, `client-api`, and `RealtimeClient`.
 * Exposes a `useSyncExternalStore`-compatible `subscribe` / `getSnapshot` API for UI layers.
 */
export class ChatEngine {
  private readonly accountId: string;
  private readonly deviceId: string;
  private readonly getAccessToken: () => Promise<string>;
  private readonly contactsApi: ContactsApi;
  private readonly messagingApi: MessagingApi;
  private readonly privacyApi: PrivacyApi;
  private readonly realtime: RealtimeClient;
  private readonly messageStore: MessageStore;
  private readonly mlsStateStore: MlsStateStore;
  private readonly mediaCache?: MediaCache;
  private readonly profileNameStore?: ProfileNameStore;
  private readonly mediaPreprocessAdapter?: MediaPreprocessAdapter;
  private readonly uploadManager?: MediaUploadManager;
  private readonly downloadManager?: MediaDownloadManager;
  private readonly crypto: ChatCrypto;
  private readonly typingTtlMs: number;
  private readonly onGroupCommitProcessed?: (conversationId: string, result: ProcessedCommit) => Promise<void> | void;
  private readonly onGroupMetaKeyReceived?: (
    conversationId: string,
    groupMetaKeyHex: string,
    metaVersion: number,
  ) => Promise<void> | void;
  private readonly onGroupWelcomeReceived?: (conversationId: string) => Promise<void> | void;
  private readonly onGroupSystemEventReceived?: (
    conversationId: string,
    event: StoredGroupSystemEvent,
  ) => Promise<void> | void;
  private readonly onMlsEpochAdvanced?: (event: {
    conversationId: string;
    newEpoch: number;
    isRemoval: boolean;
    removedSelf?: boolean;
  }) => Promise<void> | void;
  private readonly isGroupConversation?: (conversationId: string) => Promise<boolean | undefined> | boolean | undefined;
  private readonly mailboxRetryMs: number;
  private readonly getOwnDeviceIds?: () => Promise<string[]>;
  private readonly now: () => number;
  private readonly generateId: () => string;

  private readonly listeners = new Set<() => void>();
  private readonly conversations = new Map<string, StoredConversation>();
  private readonly messagesByConversation = new Map<string, StoredMessage[]>();
  /** Maps any MLS `groupId` (canonical or superseded during reconciliation) -> local `conversationId`. */
  private readonly groupIdToConversationId = new Map<string, string>();
  /** Maps known `peerDeviceId` -> `peerAccountId` (from discovery or conversations). */
  private readonly deviceToAccount = new Map<string, string>();
  /**
   * Maps device id -> account id from sources the sender cannot influence (contact discovery, a chat the user
   * started). Unlike `deviceToAccount`, payload claims never write here.
   */
  private readonly trustedDeviceToAccount = new Map<string, string>();
  private readonly processedEnvelopeIds = new Set<string>();
  /** What MLS gave for envelopes that are not finished yet: it opens each one only once. */
  private readonly openedEnvelopes = new Map<string, unknown>();
  /**
   * Groups whose messages kept until their Welcome are not all finished, by group id. Those are no longer in the
   * Mailbox. After a start every known group is listed once, because the last run may have left some in the store.
   */
  private readonly unfinishedBuffered = new Map<string, { senderDeviceId: string; items: BufferedEnvelope[] }>();
  /** Messages still to be re-sent into the group that won a concurrent start, by group id. */
  private readonly unfinishedResends = new Map<string, StoredMessage[]>();
  /**
   * Conversations whose Welcome waits in the Mailbox because its kind is unknown. Their later envelopes wait too:
   * a Commit processed before the Welcome would be lost.
   */
  private readonly heldConversationIds = new Set<string>();
  /** Held conversations whose Welcome the running drain has not opened yet; held again if the drain fails. */
  private readonly unreachedHeldIds = new Set<string>();
  private mailboxRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private mailboxRetryCount = 0;
  private readonly typingByConversation = new Map<string, boolean>();
  private readonly typingSendersByConversation = new Map<string, Map<string, number>>();
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly presenceByAccount = new Map<string, PeerPresence>();
  private ownProfileName: string | null = null;
  private ownProfileNameLoaded = false;
  /** Profile names received over E2EE, by sender account ID. Never includes the own account. */
  private readonly profileNames = new Map<string, string>();
  private readonly transferProgressByMessageId = new Map<string, number>();
  private readonly pendingMediaSends = new Map<
    string,
    { conversationId: string; envelopeId: string; sentAt: number; draft: ProcessedMediaDraft }
  >();

  private connectionState: RealtimeConnectionState = 'disconnected';
  private privacySettings: PrivacySettings = { ...DEFAULT_PRIVACY_SETTINGS };
  private snapshot: ChatEngineSnapshot;
  private started = false;
  /** Serializes MLS crypto + store mutations so WS frames and Mailbox drain never race. */
  private queue: Promise<void> = Promise.resolve();

  constructor(options: ChatEngineOptions) {
    this.accountId = options.accountId;
    this.deviceId = options.deviceId;
    this.getAccessToken = options.getAccessToken;
    this.contactsApi = options.contactsApi;
    this.messagingApi = options.messagingApi;
    this.privacyApi = options.privacyApi;
    this.realtime = options.realtime;
    this.messageStore = options.messageStore;
    this.mlsStateStore = options.mlsStateStore;
    this.mediaCache = options.mediaCache;
    this.profileNameStore = options.profileNameStore;
    this.mediaPreprocessAdapter = options.mediaPreprocessAdapter;
    const mediaCrypto = options.mediaCrypto ?? defaultCrypto;
    if (options.mediaApi !== undefined) {
      this.uploadManager = new MediaUploadManager({
        mediaApi: options.mediaApi,
        getAccessToken: options.getAccessToken,
        crypto: mediaCrypto,
      });
      if (options.mediaCache !== undefined) {
        this.downloadManager = new MediaDownloadManager({
          mediaApi: options.mediaApi,
          mediaCache: options.mediaCache,
          getAccessToken: options.getAccessToken,
          crypto: mediaCrypto,
        });
      }
    }
    this.crypto = options.crypto ?? defaultCrypto;
    this.typingTtlMs = options.typingTtlMs ?? DEFAULT_TYPING_TTL_MS;
    this.onGroupCommitProcessed = options.onGroupCommitProcessed;
    this.onGroupMetaKeyReceived = options.onGroupMetaKeyReceived;
    this.onGroupWelcomeReceived = options.onGroupWelcomeReceived;
    this.onGroupSystemEventReceived = options.onGroupSystemEventReceived;
    this.onMlsEpochAdvanced = options.onMlsEpochAdvanced;
    this.isGroupConversation = options.isGroupConversation;
    this.mailboxRetryMs = options.mailboxRetryMs ?? DEFAULT_MAILBOX_RETRY_MS;
    this.getOwnDeviceIds = options.getOwnDeviceIds;
    this.now = options.now ?? Date.now;
    this.generateId = options.generateId ?? defaultGenerateId;
    this.snapshot = this.buildSnapshot();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): ChatEngineSnapshot {
    return this.snapshot;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    await this.hydrateFromStore();
    for (const conv of this.conversations.values()) {
      if (this.unfinishedBuffered.has(conv.groupId)) continue;
      this.unfinishedBuffered.set(conv.groupId, { senderDeviceId: conv.peerDeviceId, items: [] });
    }

    try {
      const token = await this.getAccessToken();
      this.privacySettings = await this.privacyApi.getPrivacySettings(token);
      this.emit();
    } catch {
      // Keep default privacy settings if offline at startup.
    }

    this.realtime.setHandlers({
      onStateChange: (state) => {
        this.connectionState = state;
        this.emit();
      },
      onConnected: () => {
        void this.enqueue(() => this.drainMailboxInternal());
      },
      onEnvelope: (frame) => {
        void this.enqueue(() => this.handleIncomingEnvelope(frame, 'ws'));
      },
      onTyping: (frame) => {
        void this.enqueue(() => this.handleIncomingTyping(frame));
      },
      onPresence: (frame) => {
        this.handleIncomingPresence(frame);
      },
    });

    this.realtime.connect();
    await this.drainMailbox();
  }

  stop(): void {
    this.started = false;
    clearTimeout(this.mailboxRetryTimer);
    this.mailboxRetryTimer = undefined;
    this.mailboxRetryCount = 0;
    for (const timer of this.typingTimers.values()) {
      clearTimeout(timer);
    }
    this.typingTimers.clear();
    this.typingByConversation.clear();
    this.typingSendersByConversation.clear();
    this.realtime.disconnect();
    this.connectionState = this.realtime.getState();
    this.emit();
  }

  async discoverContacts(phones: readonly string[]): Promise<DiscoveredContact[]> {
    const found = await discoverContacts(phones, {
      contactsApi: this.contactsApi,
      getAccessToken: this.getAccessToken,
      crypto: this.crypto,
    });
    for (const contact of found) {
      for (const devId of contact.deviceIds) {
        this.deviceToAccount.set(devId, contact.accountId);
        this.trustedDeviceToAccount.set(devId, contact.accountId);
      }
    }
    return found;
  }

  async startOrGetConversation(
    peerAccountId: string,
    peerDeviceId: string,
    peerLabel?: string,
    allPeerDeviceIds?: string[],
  ): Promise<StoredConversation> {
    return this.enqueue(async () => {
      const peerDeviceIds = [...new Set([peerDeviceId, ...(allPeerDeviceIds ?? [])].filter(Boolean))];
      for (const id of peerDeviceIds) {
        this.deviceToAccount.set(id, peerAccountId);
        this.trustedDeviceToAccount.set(id, peerAccountId);
      }
      const existing = this.findConversationByPeer(peerAccountId, peerDeviceId);
      if (existing !== undefined) {
        const mergedPeerIds = [...new Set([...(existing.peerDeviceIds ?? [existing.peerDeviceId]), ...peerDeviceIds])];
        if ((peerLabel !== undefined && existing.peerDisplayName !== peerLabel) || mergedPeerIds.length !== (existing.peerDeviceIds?.length ?? 0)) {
          const updated: StoredConversation = {
            ...existing,
            peerDeviceIds: mergedPeerIds,
            ...(peerLabel !== undefined ? { peerDisplayName: peerLabel } : {}),
            updatedAt: this.now(),
          };
          await this.saveConversation(updated);
          return updated;
        }
        return existing;
      }

      const token = await this.getAccessToken();
      const claimed = await this.contactsApi.claimKeyPackage(token, peerDeviceId);
      const created = await this.crypto.createConversation(claimed.package);
      await this.persistMlsState();

      const groupIdHex = bytesToHex(created.groupId);
      const welcomeEnvelopeId = this.generateId();
      await this.messagingApi.createConversation(token, {
        conversationId: groupIdHex,
        members: [
          { accountId: this.accountId, deviceId: this.deviceId },
          { accountId: peerAccountId, deviceId: peerDeviceId },
        ],
        welcomes: [
          {
            envelopeId: welcomeEnvelopeId,
            recipientDeviceId: peerDeviceId,
            payload: toBase64(created.welcome),
          },
        ],
      });

      // Add any extra peer devices and own sibling devices into the newly created DM (M9).
      const ownSiblings = (await this.getOwnDeviceIds?.().catch(() => []))?.filter((id) => id !== this.deviceId) ?? [];
      const extraTargets: { accountId: string; deviceId: string }[] = [
        ...peerDeviceIds.filter((id) => id !== peerDeviceId).map((id) => ({ accountId: peerAccountId, deviceId: id })),
        ...ownSiblings.map((id) => ({ accountId: this.accountId, deviceId: id })),
      ];
      if (extraTargets.length > 0 && this.crypto.stageAddMembers && this.crypto.mergePendingCommit) {
        for (const target of extraTargets) {
          try {
            const kp = await this.contactsApi.claimKeyPackage(token, target.deviceId);
            // DM conversations are initialized at server epoch 0 (M4 compat) while OpenMLS starts at epoch 1 after adding the initial peer.
            const expectedEpoch = this.crypto.groupEpoch
              ? Math.max(0, (await this.crypto.groupEpoch(created.groupId)) - 1)
              : 0;
            const staged = await this.crypto.stageAddMembers(created.groupId, [kp.package]);
            await this.messagingApi.submitCommit(token, groupIdHex, {
              expectedEpoch,
              envelopeId: this.generateId(),
              commitPayload: toBase64(staged.commit),
              addMembers: [target],
              welcomes: staged.welcome
                ? [{ envelopeId: this.generateId(), recipientDeviceId: target.deviceId, payload: toBase64(staged.welcome) }]
                : [],
            });
            await this.crypto.mergePendingCommit(created.groupId);
            await this.persistMlsState();
          } catch {
            await this.crypto.clearPendingCommit?.(created.groupId).catch(() => undefined);
          }
        }
      }

      const ts = this.now();
      const conv: StoredConversation = {
        conversationId: groupIdHex,
        groupId: groupIdHex,
        kind: 'dm',
        peerAccountId,
        peerDeviceId,
        peerDeviceIds,
        ...(peerLabel !== undefined ? { peerDisplayName: peerLabel } : {}),
        lastMessageAt: 0,
        unreadCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      await this.saveConversation(conv);
      await this.shareProfileName(conv);
      return conv;
    });
  }

  /** Own profile name, or null when none is set. */
  async getProfileName(): Promise<string | null> {
    await this.loadOwnProfileName();
    return this.ownProfileName;
  }

  /**
   * Sets (or, with null or blank, clears) the own profile name and shares it with every conversation.
   * Throws when the name is longer than 40 characters or contains control characters.
   */
  async setProfileName(name: string | null): Promise<string | null> {
    const trimmed = name === null ? '' : name.trim();
    const next = trimmed.length === 0 ? null : normalizeProfileName(trimmed);
    if (trimmed.length > 0 && next === null) {
      throw new Error('Invalid profile name');
    }
    return this.enqueue(async () => {
      await this.profileNameStore?.set(next);
      this.ownProfileName = next;
      this.ownProfileNameLoaded = true;
      for (const conv of this.conversations.values()) {
        await this.shareProfileName(conv);
      }
      return next;
    });
  }

  async sendText(conversationId: string, body: string): Promise<StoredMessage> {
    return this.enqueue(async () => {
      const conv = this.resolveConversation(conversationId);
      if (conv === undefined) {
        throw new Error(`Conversation not found: ${conversationId}`);
      }
      if (conv.kind === 'group' && conv.group?.removed) {
        throw new Error('Cannot send to a group you have been removed from');
      }
      const messageId = this.generateId();
      const sentAt = this.now();
      const envelopeId = this.generateId();

      const optimistic: StoredMessage = {
        messageId,
        conversationId: conv.conversationId,
        senderAccountId: this.accountId,
        senderDeviceId: this.deviceId,
        body,
        sentAt,
        receivedAt: sentAt,
        receiptStatus: 'sending',
        isOutgoing: true,
        envelopeId,
      };
      await this.saveMessageInternal(optimistic);

      const payload: TextPayload = {
        type: 'text',
        messageId,
        body,
        sentAt,
        senderAccountId: this.accountId,
        ...(this.ownProfileName !== null ? { senderName: this.ownProfileName } : {}),
      };
      const encrypted = await this.crypto.encryptMessage(hexToBytes(conv.groupId), encodeChatPayload(payload));
      await this.persistMlsState();

      const token = await this.getAccessToken();
      await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
        envelopeId,
        payload: toBase64(encrypted.ciphertext),
        kind: 'application',
      });

      await this.updateReceiptInternal(conv.conversationId, messageId, 'sent');
      await this.saveConversation({
        ...conv,
        lastMessageAt: Math.max(conv.lastMessageAt, sentAt),
        lastMessagePreview: body,
        updatedAt: sentAt,
      });

      const list = this.messagesByConversation.get(conv.conversationId) ?? [];
      return list.find((m) => m.messageId === messageId) ?? { ...optimistic, receiptStatus: 'sent' };
    });
  }

  /**
   * Sends and persists an E2EE `call_event` timeline row, deduplicated by `callEvent.callId`.
   */
  async sendCallEvent(conversationId: string, callEvent: StoredCallEvent): Promise<StoredMessage> {
    return this.enqueue(async () => {
      const conv = this.resolveConversation(conversationId);
      if (conv === undefined) {
        throw new Error(`Conversation not found: ${conversationId}`);
      }
      if (conv.kind === 'group' && conv.group?.removed) {
        throw new Error('Cannot send to a group you have been removed from');
      }
      const existingMsgs = this.messagesByConversation.get(conv.conversationId) ?? [];
      const existing = existingMsgs.find((m) => m.callEvent?.callId === callEvent.callId);
      if (existing !== undefined) {
        return existing;
      }

      const messageId = `call-${callEvent.callId}`;
      const sentAt = this.now();
      const envelopeId = this.generateId();

      const optimistic: StoredMessage = {
        messageId,
        conversationId: conv.conversationId,
        senderAccountId: this.accountId,
        senderDeviceId: this.deviceId,
        body: '',
        sentAt,
        receivedAt: sentAt,
        receiptStatus: 'sending',
        isOutgoing: true,
        envelopeId,
        callEvent,
      };
      await this.saveMessageInternal(optimistic);

      const payload: CallEventPayload = {
        type: 'call_event',
        messageId,
        callEvent,
        sentAt,
        senderAccountId: this.accountId,
      };
      const encrypted = await this.crypto.encryptMessage(hexToBytes(conv.groupId), encodeChatPayload(payload));
      await this.persistMlsState();

      const token = await this.getAccessToken();
      await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
        envelopeId,
        payload: toBase64(encrypted.ciphertext),
        kind: 'application',
      });

      await this.updateReceiptInternal(conv.conversationId, messageId, 'sent');
      await this.saveConversation({
        ...conv,
        lastMessageAt: Math.max(conv.lastMessageAt, sentAt),
        updatedAt: sentAt,
      });

      const list = this.messagesByConversation.get(conv.conversationId) ?? [];
      return list.find((m) => m.messageId === messageId) ?? { ...optimistic, receiptStatus: 'sent' };
    });
  }

  /**
   * Preprocesses, encrypts, and uploads a media blob OUTSIDE `this.enqueue(...)` so
   * large S3 transfers never head-of-line block text sends, receipts, or incoming WS frames.
   * Only fast `MessageStore` mutations and MLS pointer encryption are serialized via `enqueue`.
   */
  async sendMedia(conversationId: string, draft: MediaDraft): Promise<StoredMessage> {
    if (this.uploadManager === undefined) {
      throw new Error('ChatEngine: mediaApi is required for sendMedia');
    }

    const conv = this.resolveConversation(conversationId);
    if (conv === undefined) {
      throw new Error(`Conversation not found: ${conversationId}`);
    }
    if (conv.kind === 'group' && conv.group?.removed) {
      throw new Error('Cannot send to a group you have been removed from');
    }

    const processed = await preprocessMediaDraft(draft, this.mediaPreprocessAdapter);
    const messageId = this.generateId();
    const sentAt = this.now();
    const envelopeId = this.generateId();

    this.pendingMediaSends.set(messageId, {
      conversationId: conv.conversationId,
      envelopeId,
      sentAt,
      draft: processed,
    });

    const optimistic: StoredMessage = {
      messageId,
      conversationId: conv.conversationId,
      senderAccountId: this.accountId,
      senderDeviceId: this.deviceId,
      body: processed.caption ?? '',
      sentAt,
      receivedAt: sentAt,
      receiptStatus: 'sending',
      isOutgoing: true,
      envelopeId,
      media: {
        mediaKind: processed.mediaKind,
        blobId: '',
        blobKeyBase64: '',
        saltBase64: '',
        ciphertextSha256Hex: '',
        ciphertextSize: 0,
        chunkSize: MEDIA_CHUNK_SIZE,
        mimeType: processed.mimeType,
        fileName: processed.fileName,
        byteSize: processed.byteSize,
        ...(processed.width !== undefined ? { width: processed.width } : {}),
        ...(processed.height !== undefined ? { height: processed.height } : {}),
        ...(processed.durationMs !== undefined ? { durationMs: processed.durationMs } : {}),
        ...(processed.waveform !== undefined ? { waveform: [...processed.waveform] } : {}),
        ...(processed.thumbnailBase64 !== undefined ? { thumbnailBase64: processed.thumbnailBase64 } : {}),
        transferState: 'uploading',
      },
    };
    await this.enqueue(() => this.saveMessageInternal(optimistic));
    this.setTransferProgress(messageId, 0);

    let pointer: MediaPointer;
    try {
      // CRITICAL: Run S3 upload outside `enqueue` and use canonical `conv.groupId` for `CheckMembership`.
      pointer = await this.uploadManager.startUpload({
        messageId,
        conversationId: conv.groupId,
        draft: processed,
        onProgress: (p) => this.setTransferProgress(messageId, p),
      });
    } catch (err) {
      this.clearTransferProgress(messageId);
      const pendingPointer = this.uploadManager.getPendingPointer(messageId);
      await this.enqueue(async () => {
        if (pendingPointer !== undefined) {
          await this.saveMessageInternal({
            ...optimistic,
            media: toStoredMediaAttachment(pendingPointer, 'failed'),
          });
        } else {
          await this.updateMediaTransferStateInternal(conv.conversationId, messageId, 'failed');
        }
      });
      throw err;
    }

    if (this.mediaCache !== undefined) {
      await this.mediaCache.put(pointer.blobId, pointer.mimeType, processed.bytes);
    }
    this.clearTransferProgress(messageId);
    this.pendingMediaSends.delete(messageId);

    return this.enqueue(() =>
      this.finalizeMediaSend(conv.conversationId, messageId, envelopeId, sentAt, processed, pointer),
    );
  }

  async retryMediaUpload(messageId: string): Promise<void> {
    if (this.uploadManager === undefined) {
      throw new Error('ChatEngine: mediaApi is required for retryMediaUpload');
    }
    const pending = this.pendingMediaSends.get(messageId);
    if (pending === undefined) {
      throw new Error(`No pending media upload for message ${messageId}`);
    }

    await this.enqueue(() => this.updateMediaTransferStateInternal(pending.conversationId, messageId, 'uploading'));
    this.setTransferProgress(messageId, 0);

    let pointer: MediaPointer;
    try {
      if (this.uploadManager.hasPendingUpload(messageId)) {
        pointer = await this.uploadManager.retryUpload(messageId, (p) => this.setTransferProgress(messageId, p));
      } else {
        const conv = this.conversations.get(pending.conversationId);
        if (conv === undefined) {
          throw new Error(`Conversation ${pending.conversationId} not found`);
        }
        pointer = await this.uploadManager.startUpload({
          messageId,
          conversationId: conv.groupId,
          draft: pending.draft,
          onProgress: (p: number) => this.setTransferProgress(messageId, p),
        });
      }
    } catch (err) {
      this.clearTransferProgress(messageId);
      await this.enqueue(() => this.updateMediaTransferStateInternal(pending.conversationId, messageId, 'failed'));
      throw err;
    }

    if (this.mediaCache !== undefined) {
      await this.mediaCache.put(pointer.blobId, pointer.mimeType, pending.draft.bytes);
    }
    this.clearTransferProgress(messageId);
    this.pendingMediaSends.delete(messageId);

    await this.enqueue(() =>
      this.finalizeMediaSend(
        pending.conversationId,
        messageId,
        pending.envelopeId,
        pending.sentAt,
        pending.draft,
        pointer,
      ),
    );
  }

  async cancelMediaUpload(messageId: string): Promise<void> {
    const pending = this.pendingMediaSends.get(messageId);
    this.pendingMediaSends.delete(messageId);
    this.clearTransferProgress(messageId);
    if (this.uploadManager !== undefined) {
      await this.uploadManager.cancelUpload(messageId);
    }
    await this.enqueue(() => this.updateMediaTransferStateInternal(pending?.conversationId, messageId, 'failed'));
  }

  async downloadMedia(messageId: string): Promise<void> {
    if (this.downloadManager === undefined || this.mediaCache === undefined) {
      throw new Error('ChatEngine: mediaApi and mediaCache are required for downloadMedia');
    }
    const msg = this.findMessageById(messageId) ?? (await this.messageStore.getMessage(messageId));
    if (msg === null || msg.media === undefined) return;

    const cached = await this.mediaCache.get(msg.media.blobId);
    if (cached !== null) {
      await this.enqueue(() => this.updateMediaTransferStateInternal(msg.conversationId, messageId, 'ready'));
      return;
    }

    await this.enqueue(() => this.updateMediaTransferStateInternal(msg.conversationId, messageId, 'downloading'));
    this.setTransferProgress(messageId, 0);

    try {
      // CRITICAL: Run S3 download & AEAD decrypt outside `enqueue` to prevent head-of-line blocking.
      await this.downloadManager.downloadMedia({
        messageId,
        media: msg.media,
        onProgress: (p) => this.setTransferProgress(messageId, p),
      });
    } catch (err) {
      this.clearTransferProgress(messageId);
      await this.enqueue(() => this.updateMediaTransferStateInternal(msg.conversationId, messageId, 'failed'));
      throw err;
    }

    this.clearTransferProgress(messageId);
    await this.enqueue(() => this.updateMediaTransferStateInternal(msg.conversationId, messageId, 'ready'));
  }

  async getCachedMedia(blobId: string): Promise<CachedMediaEntry | null> {
    if (this.mediaCache === undefined) return null;
    return this.mediaCache.get(blobId);
  }

  async markRead(conversationId: string, messageIds: readonly string[]): Promise<void> {
    if (messageIds.length === 0) return;
    await this.enqueue(async () => {
      const conv = this.resolveConversation(conversationId);
      if (conv === undefined) return;

      const uniqueIds = [...new Set(messageIds)];
      for (const id of uniqueIds) {
        await this.updateReceiptInternal(conv.conversationId, id, 'read');
      }

      if (conv.unreadCount > 0) {
        await this.saveConversation({ ...conv, unreadCount: 0, updatedAt: this.now() });
      }

      // Sync read state to own sibling devices even when peer readReceipts are disabled (M9).
      const ownSiblings = (await this.getOwnDeviceIds?.().catch(() => []))?.filter((id) => id !== this.deviceId) ?? [];
      if (ownSiblings.length > 0 && uniqueIds.length > 0) {
        try {
          const token = await this.getAccessToken();
          const encrypted = await this.crypto.encryptMessage(
            hexToBytes(conv.groupId),
            encodeChatPayload({ type: 'self_read_sync', messageIds: uniqueIds, senderAccountId: this.accountId }),
          );
          await this.persistMlsState();
          await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
            envelopeId: this.generateId(),
            payload: toBase64(encrypted.ciphertext),
            recipientDeviceIds: ownSiblings,
          });
        } catch {
          // Best-effort self read sync.
        }
      }

      if (!this.privacySettings.readReceipts) return;

      await this.sendReceiptEnvelope(conv, 'read', uniqueIds);
    });
  }

  async sendTyping(conversationId: string, state: 'typing' | 'stopped' = 'typing'): Promise<boolean> {
    return this.enqueue(async () => {
      const conv = this.resolveConversation(conversationId);
      if (conv === undefined) return false;
      let recipientDeviceIds: string[];
      if (conv.kind === 'group') {
        if (conv.group?.removed) return false;
        const allDevices = (conv.group?.members ?? []).flatMap((m) => m.devices.map((d) => d.deviceId));
        if (allDevices.length > MAX_GROUP_TYPING_DEVICES) return false;
        recipientDeviceIds = allDevices.filter((id) => id !== this.deviceId);
        if (recipientDeviceIds.length === 0) return false;
      } else {
        recipientDeviceIds =
          conv.peerDeviceIds && conv.peerDeviceIds.length > 0 ? conv.peerDeviceIds : [conv.peerDeviceId];
      }
      const encrypted = await this.crypto.encryptMessage(
        hexToBytes(conv.groupId),
        encodeChatPayload({ type: 'typing', state }),
      );
      await this.persistMlsState();
      return this.realtime.sendTyping(conv.groupId, recipientDeviceIds, toBase64(encrypted.ciphertext));
    });
  }

  /** Reloads a single conversation from `MessageStore` into memory (e.g., after `GroupsEngine` updates it). */
  async reloadConversation(conversationId: string): Promise<void> {
    await this.enqueue(() => this.reloadConversationInternal(conversationId));
  }

  /** Reloads all conversations and messages from `MessageStore` into memory (e.g., after M9 history import). */
  async reloadAllConversations(): Promise<void> {
    await this.enqueue(async () => {
      const storedConvs = await this.messageStore.listConversations();
      this.conversations.clear();
      this.messagesByConversation.clear();
      this.groupIdToConversationId.clear();
      for (const conv of storedConvs) {
        this.conversations.set(conv.conversationId, conv);
        this.groupIdToConversationId.set(conv.groupId, conv.conversationId);
        this.indexConversationDevices(conv);
        const msgs = await this.messageStore.listMessages(conv.conversationId);
        this.messagesByConversation.set(conv.conversationId, sortMessages(msgs));
      }
      this.emit();
    });
  }

  /**
   * Adds a newly linked own device to every active 1:1 DM MLS group (M9), with bounded EPOCH_CONFLICT retry.
   */
  async addOwnDeviceToDms(targetDeviceId: string): Promise<void> {
    if (!this.crypto.stageAddMembers || !this.crypto.mergePendingCommit) return;
    const dms = [...this.conversations.values()].filter((c) => c.kind !== 'group');
    for (const conv of dms) {
      const groupIdBytes = hexToBytes(conv.groupId);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await this.enqueue(async () => {
            const token = await this.getAccessToken();
            let kp: { package: Uint8Array };
            try {
              kp = await this.contactsApi.claimKeyPackage(token, targetDeviceId);
            } catch (claimErr) {
              throw Object.assign(new Error('KEY_PACKAGE_NOT_READY'), { cause: claimErr, retryableKeyPackage: true });
            }
            // DM conversations are initialized at server epoch 0 (M4 compat) while OpenMLS starts at epoch 1 after adding the initial peer.
            const expectedEpoch = this.crypto.groupEpoch
              ? Math.max(0, (await this.crypto.groupEpoch(groupIdBytes)) - 1)
              : 0;
            const staged = await this.crypto.stageAddMembers!(groupIdBytes, [kp.package]);
            await this.messagingApi.submitCommit(token, conv.groupId, {
              expectedEpoch,
              envelopeId: this.generateId(),
              commitPayload: toBase64(staged.commit),
              addMembers: [{ accountId: this.accountId, deviceId: targetDeviceId }],
              welcomes: staged.welcome
                ? [
                    {
                      envelopeId: this.generateId(),
                      recipientDeviceId: targetDeviceId,
                      payload: toBase64(staged.welcome),
                    },
                  ]
                : [],
            });
            await this.crypto.mergePendingCommit!(groupIdBytes);
            await this.persistMlsState();
          });
          break;
        } catch (err) {
          await this.crypto.clearPendingCommit?.(groupIdBytes).catch(() => undefined);
          if ((err as { retryableKeyPackage?: boolean })?.retryableKeyPackage === true) {
            throw err;
          }
          const code = (err as { code?: unknown })?.code;
          if (code === 'EPOCH_CONFLICT' && attempt < 2) {
            await this.enqueue(() => this.drainMailboxInternal()).catch(() => undefined);
            continue;
          }
          break;
        }
      }
    }
  }

  /**
   * Commits an MLS Remove for a revoked own device's leaf across every active 1:1 DM (M9).
   */
  async removeOwnDeviceFromDms(targetDeviceId: string, identityPublicKey: Uint8Array): Promise<void> {
    if (!this.crypto.listGroupMembers || !this.crypto.stageRemoveMembers || !this.crypto.mergePendingCommit) return;
    const targetHex = bytesToHex(identityPublicKey);
    const dms = [...this.conversations.values()].filter((c) => c.kind !== 'group');
    for (const conv of dms) {
      const groupIdBytes = hexToBytes(conv.groupId);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await this.enqueue(async () => {
            const members = await this.crypto.listGroupMembers!(groupIdBytes);
            const leaf = members.find((m) => bytesToHex(m.identityPublicKey) === targetHex);
            if (!leaf) return;
            const token = await this.getAccessToken();
            // DM conversations are initialized at server epoch 0 (M4 compat) while OpenMLS starts at epoch 1 after adding the initial peer.
            const expectedEpoch = this.crypto.groupEpoch
              ? Math.max(0, (await this.crypto.groupEpoch(groupIdBytes)) - 1)
              : 0;
            const staged = await this.crypto.stageRemoveMembers!(groupIdBytes, [leaf.leafIndex]);
            await this.messagingApi.submitCommit(token, conv.groupId, {
              expectedEpoch,
              envelopeId: this.generateId(),
              commitPayload: toBase64(staged.commit),
              removeDeviceIds: [targetDeviceId],
            });
            await this.crypto.mergePendingCommit!(groupIdBytes);
            await this.persistMlsState();
          });
          break;
        } catch (err) {
          await this.crypto.clearPendingCommit?.(groupIdBytes).catch(() => undefined);
          const code = (err as { code?: unknown })?.code;
          if (code === 'EPOCH_CONFLICT' && attempt < 2) {
            await this.enqueue(() => this.drainMailboxInternal()).catch(() => undefined);
            continue;
          }
          break;
        }
      }
    }
  }

  private async reloadConversationInternal(conversationId: string): Promise<void> {
    const conv = await this.messageStore.getConversation(conversationId);
    if (conv === null) return;
    this.conversations.set(conv.conversationId, conv);
    this.groupIdToConversationId.set(conv.groupId, conv.conversationId);
    this.indexConversationDevices(conv);
    this.emit();
  }

  async getPrivacySettings(): Promise<PrivacySettings> {
    const token = await this.getAccessToken();
    const settings = await this.privacyApi.getPrivacySettings(token);
    this.privacySettings = settings;
    this.emit();
    return settings;
  }

  async setPrivacySettings(settings: PrivacySettings): Promise<PrivacySettings> {
    const token = await this.getAccessToken();
    const saved = await this.privacyApi.updatePrivacySettings(token, settings);
    this.privacySettings = saved;
    this.emit();
    return saved;
  }

  subscribePresence(accountIds: string[]): boolean {
    return this.realtime.subscribePresence(accountIds);
  }

  async drainMailbox(): Promise<void> {
    await this.enqueue(() => this.drainMailboxInternal());
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async hydrateFromStore(): Promise<void> {
    const list = await this.messageStore.listConversations();
    this.conversations.clear();
    this.messagesByConversation.clear();
    this.groupIdToConversationId.clear();

    await this.loadOwnProfileName();
    this.profileNames.clear();
    for (const stored of await this.messageStore.listProfileNames()) {
      if (stored.accountId !== this.accountId) this.profileNames.set(stored.accountId, stored.name);
    }

    for (const conv of list) {
      this.conversations.set(conv.conversationId, conv);
      this.groupIdToConversationId.set(conv.groupId, conv.conversationId);
      this.indexConversationDevices(conv);
      const msgs = await this.messageStore.listMessages(conv.conversationId);
      this.messagesByConversation.set(conv.conversationId, sortMessages(msgs));
    }
    this.emit();
  }

  private async loadOwnProfileName(): Promise<void> {
    if (this.ownProfileNameLoaded) return;
    try {
      this.ownProfileName = normalizeProfileName(await this.profileNameStore?.get());
    } catch {
      this.ownProfileName = null;
    }
    this.ownProfileNameLoaded = true;
  }

  /** Best effort: sends the own profile name into one conversation; a failure never blocks the caller. */
  private async shareProfileName(conv: StoredConversation | undefined): Promise<void> {
    const name = this.ownProfileName;
    if (name === null || conv === undefined) return;
    if (conv.kind === 'group' && conv.group?.removed) return;
    try {
      const encrypted = await this.crypto.encryptMessage(
        hexToBytes(conv.groupId),
        encodeChatPayload({ type: 'profile', senderAccountId: this.accountId, name }),
      );
      await this.persistMlsState();
      const token = await this.getAccessToken();
      await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
        envelopeId: this.generateId(),
        payload: toBase64(encrypted.ciphertext),
        kind: 'application',
      });
    } catch {
      // The name still travels with every text and media message.
    }
  }

  /** True while a 1:1 conversation's peer account is not known yet (it is still a device or conversation id). */
  private isPeerAccountUnknown(conv: StoredConversation): boolean {
    return (
      conv.peerAccountId.length === 0 || conv.peerAccountId === conv.peerDeviceId || conv.peerAccountId === conv.conversationId
    );
  }

  /** The peer devices of a saved 1:1 conversation whose peer account is known, else none. */
  private knownDmPeerDevices(conv: StoredConversation): string[] {
    if (conv.kind === 'group' || this.isPeerAccountUnknown(conv) || conv.peerAccountId === this.accountId) return [];
    return conv.peerDeviceIds !== undefined && conv.peerDeviceIds.length > 0 ? conv.peerDeviceIds : [conv.peerDeviceId];
  }

  /**
   * The account that discovery, a chat the user started, a saved DM with a known peer or a group's member list ties
   * to this device, if any. Saved DMs keep this true after a restart, before discovery runs again.
   */
  private trustedAccountOfDevice(deviceId: string): string | undefined {
    const trusted = this.trustedDeviceToAccount.get(deviceId);
    if (trusted !== undefined) return trusted;
    for (const other of this.conversations.values()) {
      if (this.knownDmPeerDevices(other).includes(deviceId)) return other.peerAccountId;
    }
    for (const other of this.conversations.values()) {
      for (const member of other.group?.members ?? []) {
        if (member.devices.some((dev) => dev.deviceId === deviceId)) return member.accountId;
      }
    }
    return undefined;
  }

  /** True when a trustworthy source already ties at least one device to the account. */
  private accountHasTrustedDevices(accountId: string): boolean {
    for (const acc of this.trustedDeviceToAccount.values()) {
      if (acc === accountId) return true;
    }
    for (const other of this.conversations.values()) {
      if (other.peerAccountId === accountId && this.knownDmPeerDevices(other).length > 0) return true;
    }
    for (const other of this.conversations.values()) {
      for (const member of other.group?.members ?? []) {
        if (member.accountId === accountId && member.devices.length > 0) return true;
      }
    }
    return false;
  }

  /**
   * Whether device `senderDeviceId`, authenticated by the server, may name `accountId`. `conv` is the conversation
   * as it was BEFORE this payload's own account claim was applied (undefined when the payload creates it).
   * The own account is never accepted here (own devices are checked separately). A group needs the account as a
   * member that owns the device; a group whose member list is not loaded yet is treated like an unknown DM peer. A DM needs the device to be a peer device and
   * the account to be the peer; a DM whose peer is still unknown accepts the claim unless a trustworthy source
   * ties that account to other devices (or the device to another account).
   */
  private mayNameAccount(conv: StoredConversation | undefined, senderDeviceId: string, accountId: string): boolean {
    if (accountId === this.accountId) return false;
    const members = conv?.group?.members ?? [];
    if (conv?.kind === 'group' && members.length > 0) {
      return members.some(
        (member) => member.accountId === accountId && member.devices.some((dev) => dev.deviceId === senderDeviceId),
      );
    }
    if (conv !== undefined && conv.kind !== 'group') {
      const peerDevices = conv.peerDeviceIds !== undefined && conv.peerDeviceIds.length > 0 ? conv.peerDeviceIds : [conv.peerDeviceId];
      if (!peerDevices.includes(senderDeviceId)) return false;
      if (!this.isPeerAccountUnknown(conv)) return conv.peerAccountId === accountId;
    }
    const deviceOwner = this.trustedAccountOfDevice(senderDeviceId);
    if (deviceOwner !== undefined) return deviceOwner === accountId;
    return !this.accountHasTrustedDevices(accountId);
  }

  /**
   * The account a 1:1 payload from `senderDeviceId` belongs to. The payload's `senderAccountId` is only the sender's
   * claim: it is taken when `mayNameAccount` accepts it, or, for the own account, when the device is one of the own
   * devices. Otherwise the account comes from a trustworthy source or the conversation, else the device id stands in.
   * `conv` is the conversation as it was BEFORE this payload. Accepted claims are remembered for the device.
   */
  private async resolveSenderAccount(
    conv: StoredConversation | undefined,
    senderDeviceId: string,
    claim: string | undefined,
  ): Promise<string> {
    if (claim !== undefined) {
      const accepted =
        claim === this.accountId ? await this.isOwnDevice(senderDeviceId) : this.mayNameAccount(conv, senderDeviceId, claim);
      if (accepted) {
        this.deviceToAccount.set(senderDeviceId, claim);
        return claim;
      }
    }
    const trusted = this.trustedAccountOfDevice(senderDeviceId);
    if (trusted !== undefined) return trusted;
    if (conv !== undefined && this.knownDmPeerDevices(conv).includes(senderDeviceId)) return conv.peerAccountId;
    if (claim === undefined) return this.deviceToAccount.get(senderDeviceId) ?? senderDeviceId;
    return senderDeviceId;
  }

  private async isOwnDevice(deviceId: string): Promise<boolean> {
    if (deviceId === this.deviceId || this.deviceToAccount.get(deviceId) === this.accountId) return true;
    const ownDevices: string[] = (await this.getOwnDeviceIds?.().catch(() => [] as string[])) ?? [];
    return ownDevices.includes(deviceId);
  }

  /** Stores a peer's profile name from an E2EE payload; invalid names and the own account are ignored. */
  private async recordProfileName(accountId: string | undefined, raw: string | undefined): Promise<void> {
    const name = normalizeProfileName(raw);
    if (name === null || accountId === undefined || accountId.length === 0) return;
    if (accountId === this.accountId || this.profileNames.get(accountId) === name) return;
    this.profileNames.set(accountId, name);
    try {
      await this.messageStore.saveProfileName(accountId, name, this.now());
    } catch {
      // Persisting a name must never cost a message; the name stays in memory and returns with the next payload.
    }
    this.emit();
  }

  private async drainMailboxInternal(): Promise<void> {
    this.unreachedHeldIds.clear();
    let allFinished: boolean;
    try {
      let bufferedFinished = true;
      for (const [groupIdHex, { senderDeviceId }] of [...this.unfinishedBuffered]) {
        bufferedFinished = (await this.finishBuffered(groupIdHex, senderDeviceId)) && bufferedFinished;
      }
      allFinished = (await this.drainMailboxPages()) && bufferedFinished;
    } catch (err) {
      for (const id of this.unreachedHeldIds) this.heldConversationIds.add(id);
      this.scheduleMailboxRetry();
      throw err;
    }
    if (!allFinished) this.scheduleMailboxRetry();
    else if (this.heldConversationIds.size === 0) this.mailboxRetryCount = 0;
  }

  /** Resolves to false when an envelope was left for a retry. Rejects only when the Mailbox itself cannot be read. */
  private async drainMailboxPages(): Promise<boolean> {
    let afterSeq = 0;
    let hasMore = true;
    let allFinished = true;

    while (hasMore) {
      const token = await this.getAccessToken();
      const page = await this.messagingApi.fetchMailbox(token, { afterSeq });
      // The first page starts from the oldest envelope, so every held Welcome is seen again before what follows it.
      if (afterSeq === 0) {
        for (const id of this.heldConversationIds) this.unreachedHeldIds.add(id);
        this.heldConversationIds.clear();
      }
      const toAck: string[] = [];
      for (const envelope of page.envelopes) {
        afterSeq = Math.max(afterSeq, envelope.seq);
        try {
          if (await this.processEnvelope(envelope)) toAck.push(envelope.envelopeId);
        } catch (err) {
          // It stays in the Mailbox and never holds back the envelopes after it.
          if (!(err instanceof UnopenableEnvelopeError)) allFinished = false;
        }
      }
      if (toAck.length > 0) {
        await this.messagingApi.ackMailbox(await this.getAccessToken(), toAck);
      }
      hasMore = page.hasMore && page.envelopes.length > 0;
    }
    return allFinished;
  }

  /** MLS opens an envelope only once, so a retry gets the first result instead of opening it again. */
  private async openOnce<T>(envelopeId: string, open: () => Promise<T>): Promise<T> {
    if (this.openedEnvelopes.has(envelopeId)) return this.openedEnvelopes.get(envelopeId) as T;
    let opened: T;
    try {
      opened = await open();
    } catch (err) {
      throw isUnknownGroupError(err) ? err : new UnopenableEnvelopeError(err);
    }
    this.openedEnvelopes.set(envelopeId, opened);
    return opened;
  }

  private markProcessed(envelopeId: string): void {
    this.processedEnvelopeIds.add(envelopeId);
    this.openedEnvelopes.delete(envelopeId);
  }

  /** Nothing else drains the Mailbox while the socket stays open, so what was left in it needs its own retry. */
  private scheduleMailboxRetry(): void {
    if (!this.started || this.mailboxRetryTimer !== undefined) return;
    const delayMs = Math.min(this.mailboxRetryMs * 2 ** this.mailboxRetryCount, MAX_MAILBOX_RETRY_MS);
    this.mailboxRetryCount += 1;
    this.mailboxRetryTimer = setTimeout(() => {
      this.mailboxRetryTimer = undefined;
      // A failed drain schedules the next try itself.
      this.drainMailbox().catch(() => undefined);
    }, delayMs);
  }

  /** `undefined` when it cannot be told now whether the conversation is a group. */
  private async askIsGroup(conversationId: string): Promise<boolean | undefined> {
    if (this.conversations.get(conversationId)?.kind === 'group') return true;
    try {
      return await this.isGroupConversation?.(conversationId);
    } catch {
      return undefined;
    }
  }

  private async handleIncomingEnvelope(frame: EnvelopeDeliverFrame, source: 'ws'): Promise<void> {
    let handled: boolean;
    try {
      handled = await this.processEnvelope(frame);
    } catch (err) {
      if (!(err instanceof UnopenableEnvelopeError)) this.scheduleMailboxRetry();
      return;
    }
    if (!handled) return;
    if (source === 'ws') {
      const sent = this.realtime.ackEnvelopes([frame.envelopeId]);
      if (!sent) {
        const token = await this.getAccessToken();
        await this.messagingApi.ackMailbox(token, [frame.envelopeId]);
      }
    }
  }

  private async processEnvelope(envelope: MailboxEnvelope | EnvelopeDeliverFrame): Promise<boolean> {
    if (this.processedEnvelopeIds.has(envelope.envelopeId)) {
      return true;
    }
    if (this.heldConversationIds.has(envelope.conversationId)) {
      return false;
    }

    const rawBytes = fromBase64(envelope.payload);

    if (envelope.kind === 'welcome') {
      // Asked before joining: a Welcome can be opened only once, so it must stay unopened to be held.
      const isGroup = await this.askIsGroup(envelope.conversationId);
      if (isGroup === undefined && this.isGroupConversation !== undefined) {
        this.heldConversationIds.add(envelope.conversationId);
        this.scheduleMailboxRetry();
        return false;
      }
      let joinedGroupId: string;
      try {
        joinedGroupId = await this.processWelcome(envelope, rawBytes, isGroup);
      } catch (err) {
        // Without its chat, the next message would open a second one: it waits for the retry of this Welcome.
        const joined = this.openedEnvelopes.get(envelope.envelopeId) as JoinedConversation | undefined;
        if (joined !== undefined && this.resolveConversation(bytesToHex(joined.groupId)) === undefined) {
          this.heldConversationIds.add(envelope.conversationId);
        }
        throw err;
      }
      await this.shareProfileName(this.resolveConversation(joinedGroupId));
      this.markProcessed(envelope.envelopeId);
      return true;
    }

    if (envelope.kind === 'application') {
      await this.processApplicationEnvelope(envelope.conversationId, envelope.senderDeviceId, envelope.envelopeId, rawBytes, envelope.createdAtMs);
      this.markProcessed(envelope.envelopeId);
      return true;
    }

    if (envelope.kind === 'commit') {
      await this.processCommitEnvelope(envelope, rawBytes);
      this.markProcessed(envelope.envelopeId);
      return true;
    }

    this.markProcessed(envelope.envelopeId);
    return true;
  }

  private async processCommitEnvelope(
    envelope: MailboxEnvelope | EnvelopeDeliverFrame,
    commitBytes: Uint8Array,
  ): Promise<void> {
    if (this.crypto.processCommit === undefined) return;
    const groupIdHex = envelope.conversationId;
    let result: ProcessedCommit;
    try {
      result = await this.openOnce(envelope.envelopeId, () => this.crypto.processCommit!(hexToBytes(groupIdHex), commitBytes));
    } catch (err) {
      if (isUnknownGroupError(err)) {
        return;
      }
      throw err;
    }
    await this.persistMlsState();

    const localConvId = this.groupIdToConversationId.get(groupIdHex) ?? groupIdHex;
    const existing = this.conversations.get(localConvId);
    if (existing !== undefined && existing.group !== undefined) {
      const updated: StoredConversation = {
        ...existing,
        updatedAt: this.now(),
        group: {
          ...existing.group,
          // A repeated older commit must not take the epoch back.
          epoch: Math.max(existing.group.epoch, result.epoch),
          removed: existing.group.removed || result.removedSelf,
        },
      };
      await this.saveConversation(updated);
    }

    await this.onGroupCommitProcessed?.(localConvId, result);
    await this.onMlsEpochAdvanced?.({
      conversationId: localConvId,
      newEpoch: result.epoch,
      isRemoval: result.removedLeafIndices.length > 0,
      removedSelf: result.removedSelf,
    });
    await this.reloadConversationInternal(localConvId);
  }

  private async processWelcome(
    envelope: MailboxEnvelope | EnvelopeDeliverFrame,
    welcomeBytes: Uint8Array,
    envelopeIsGroup: boolean | undefined,
  ): Promise<string> {
    const isRetry = this.openedEnvelopes.has(envelope.envelopeId);
    const joined = await this.openOnce(envelope.envelopeId, () => this.crypto.joinFromWelcome(welcomeBytes));
    this.unreachedHeldIds.delete(envelope.conversationId);
    await this.persistMlsState();

    const incomingGroupId = bytesToHex(joined.groupId);
    if (this.unfinishedResends.has(incomingGroupId)) {
      await this.finishResends(incomingGroupId);
      return incomingGroupId;
    }
    const existingById = this.conversations.get(incomingGroupId);
    const mlsMembers =
      this.isGroupConversation === undefined && this.crypto.listGroupMembers !== undefined
        ? await this.crypto.listGroupMembers(joined.groupId).catch(() => [])
        : [];
    // The sender picks the envelope's conversation id. If the Welcome opens another group, ask about that one, and
    // take "cannot tell" for a group: a direct chat's messages are never re-sent into a group.
    const askedIsGroup =
      incomingGroupId === envelope.conversationId ? envelopeIsGroup : ((await this.askIsGroup(incomingGroupId)) ?? true);
    const isGroup =
      existingById?.kind === 'group' ||
      (this.isGroupConversation !== undefined ? askedIsGroup === true : mlsMembers.length > 2);

    if (isGroup) {
      const ts = this.now();
      const conv: StoredConversation = existingById
        ? {
            ...existingById,
            kind: 'group',
            updatedAt: ts,
            group: {
              ...(existingById.group ?? {
                title: '',
                metaVersion: 0,
                epoch: joined.epoch,
                myRole: 'MEMBER',
                removed: false,
                members: [],
              }),
              epoch: joined.epoch,
              removed: false,
            },
          }
        : {
            conversationId: incomingGroupId,
            groupId: incomingGroupId,
            kind: 'group',
            peerAccountId: '',
            peerDeviceId: '',
            lastMessageAt: 0,
            unreadCount: 0,
            createdAt: ts,
            updatedAt: ts,
            group: {
              title: '',
              metaVersion: 0,
              epoch: joined.epoch,
              myRole: 'MEMBER',
              removed: false,
              members: [],
            },
          };
      // A repeated Welcome must not undo the changes that came after it.
      const alreadySaved = isRetry && existingById?.group !== undefined && existingById.group.epoch >= joined.epoch;
      if (!alreadySaved) await this.saveConversation(conv);
      await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
      await this.onGroupWelcomeReceived?.(incomingGroupId);
      await this.reloadConversationInternal(incomingGroupId);
      return incomingGroupId;
    }

    // When an own sibling device (e.g. Primary) adds this Linked Device to an existing DM,
    // never match/reconcile by `envelope.senderDeviceId` (which is Primary for EVERY DM!).
    const ownDevices: string[] = (await this.getOwnDeviceIds?.().catch(() => [] as string[])) ?? [];
    const isFromOwnDevice =
      this.deviceToAccount.get(envelope.senderDeviceId) === this.accountId ||
      ownDevices.includes(envelope.senderDeviceId);

    if (isFromOwnDevice) {
      this.deviceToAccount.set(envelope.senderDeviceId, this.accountId);
      if (existingById !== undefined) {
        this.groupIdToConversationId.set(incomingGroupId, existingById.conversationId);
        await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
        return incomingGroupId;
      }
      const ts = this.now();
      const conv: StoredConversation = {
        conversationId: incomingGroupId,
        groupId: incomingGroupId,
        kind: 'dm',
        peerAccountId: incomingGroupId,
        peerDeviceId: '',
        lastMessageAt: 0,
        unreadCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      await this.saveConversation(conv);
      await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
      return incomingGroupId;
    }

    const knownPeerAccountId = this.deviceToAccount.get(envelope.senderDeviceId);
    const existing = this.findConversationByPeer(knownPeerAccountId, envelope.senderDeviceId);

    if (existing !== undefined && existing.groupId !== incomingGroupId) {
      const localMessages = this.messagesByConversation.get(existing.conversationId) ?? [];
      const plan = reconcileConcurrentStart({
        myAccountId: this.accountId,
        peerAccountId: existing.peerAccountId,
        localGroupId: existing.groupId,
        incomingGroupId,
        localMessages,
      });

      // Map BOTH group IDs to the single canonical local conversation thread so zero messages are lost.
      this.groupIdToConversationId.set(incomingGroupId, existing.conversationId);
      this.groupIdToConversationId.set(existing.groupId, existing.conversationId);

      if (plan.action === 'switch-to-incoming') {
        const updatedConv: StoredConversation = {
          ...existing,
          groupId: incomingGroupId,
          updatedAt: this.now(),
        };
        await this.saveConversation(updatedConv);
        await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
        this.unfinishedResends.set(incomingGroupId, [...plan.messagesToResend]);
        await this.finishResends(incomingGroupId);
      } else {
        await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
      }
      return incomingGroupId;
    }

    if (existing !== undefined) {
      this.groupIdToConversationId.set(incomingGroupId, existing.conversationId);
      await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
      return incomingGroupId;
    }

    const ts = this.now();
    const conv: StoredConversation = {
      conversationId: incomingGroupId,
      groupId: incomingGroupId,
      peerAccountId: knownPeerAccountId ?? envelope.senderDeviceId,
      peerDeviceId: envelope.senderDeviceId,
      lastMessageAt: 0,
      unreadCount: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    await this.saveConversation(conv);
    await this.drainPreWelcomeBuffer(incomingGroupId, envelope.senderDeviceId);
    return incomingGroupId;
  }

  private async drainPreWelcomeBuffer(groupIdHex: string, fallbackSenderDeviceId: string): Promise<void> {
    if (!(await this.finishBuffered(groupIdHex, fallbackSenderDeviceId))) this.scheduleMailboxRetry();
  }

  /** Resolves to false when a message was kept for a retry. One that cannot be opened is dropped. */
  private async finishBuffered(groupIdHex: string, senderDeviceId: string): Promise<boolean> {
    const items = this.unfinishedBuffered.get(groupIdHex)?.items ?? [];
    const unfinished: BufferedEnvelope[] = [];
    const stillWaiting: BufferedEnvelope[] = [];
    try {
      for (const item of await this.messageStore.drainPreWelcome(groupIdHex)) {
        if (!items.some((known) => known.envelopeId === item.envelopeId)) items.push(item);
      }
    } catch {
      this.unfinishedBuffered.set(groupIdHex, { senderDeviceId, items });
      return false;
    }
    // Reading them removed them from the store. They stay there until all are done, in case the app dies meanwhile.
    await this.bufferAgain(groupIdHex, items);
    for (const item of items) {
      try {
        const opened = await this.processApplicationEnvelope(groupIdHex, senderDeviceId, item.envelopeId, item.ciphertext, item.receivedAt);
        if (opened) this.markProcessed(item.envelopeId);
        else stillWaiting.push(item);
      } catch (err) {
        if (!(err instanceof UnopenableEnvelopeError)) unfinished.push(item);
      }
    }
    if (items.length > 0) {
      await this.messageStore.drainPreWelcome(groupIdHex).catch(() => undefined);
      await this.bufferAgain(groupIdHex, [...stillWaiting, ...unfinished]);
    }
    if (unfinished.length === 0) this.unfinishedBuffered.delete(groupIdHex);
    else this.unfinishedBuffered.set(groupIdHex, { senderDeviceId, items: unfinished });
    return unfinished.length === 0;
  }

  private async bufferAgain(groupIdHex: string, items: readonly BufferedEnvelope[]): Promise<void> {
    for (const item of items) await this.messageStore.bufferPreWelcome(groupIdHex, item).catch(() => undefined);
  }

  private async finishResends(groupIdHex: string): Promise<void> {
    const conv = this.resolveConversation(groupIdHex);
    const messages = this.unfinishedResends.get(groupIdHex) ?? [];
    while (conv !== undefined && messages.length > 0) {
      try {
        await this.resendMessageIntoGroup(conv, messages[0]!);
      } catch (err) {
        if (!isRefusedForGood(err)) throw err;
      }
      messages.shift();
    }
    this.unfinishedResends.delete(groupIdHex);
  }

  private async resendMessageIntoGroup(conv: StoredConversation, msg: StoredMessage): Promise<void> {
    const payload: TextPayload | MediaPayload =
      msg.media !== undefined
        ? {
            type: 'media',
            messageId: msg.messageId,
            media: {
              mediaKind: msg.media.mediaKind,
              blobId: msg.media.blobId,
              blobKeyBase64: msg.media.blobKeyBase64,
              saltBase64: msg.media.saltBase64,
              ciphertextSha256Hex: msg.media.ciphertextSha256Hex,
              ciphertextSize: msg.media.ciphertextSize,
              chunkSize: msg.media.chunkSize,
              mimeType: msg.media.mimeType,
              fileName: msg.media.fileName,
              byteSize: msg.media.byteSize,
              ...(msg.media.width !== undefined ? { width: msg.media.width } : {}),
              ...(msg.media.height !== undefined ? { height: msg.media.height } : {}),
              ...(msg.media.durationMs !== undefined ? { durationMs: msg.media.durationMs } : {}),
              ...(msg.media.waveform !== undefined ? { waveform: msg.media.waveform } : {}),
              ...(msg.media.thumbnailBase64 !== undefined ? { thumbnailBase64: msg.media.thumbnailBase64 } : {}),
            },
            ...(msg.body.length > 0 ? { caption: msg.body } : {}),
            sentAt: msg.sentAt,
            senderAccountId: this.accountId,
          }
        : {
            type: 'text',
            messageId: msg.messageId,
            body: msg.body,
            sentAt: msg.sentAt,
            senderAccountId: this.accountId,
          };
    const encrypted = await this.crypto.encryptMessage(hexToBytes(conv.groupId), encodeChatPayload(payload));
    await this.persistMlsState();

    const token = await this.getAccessToken();
    await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
      envelopeId: this.generateId(),
      payload: toBase64(encrypted.ciphertext),
      kind: 'application',
    });
    await this.updateReceiptInternal(conv.conversationId, msg.messageId, 'sent');
  }

  /** Resolves to false when the message was only kept until its Welcome. */
  private async processApplicationEnvelope(
    groupIdHex: string,
    senderDeviceId: string,
    envelopeId: string,
    ciphertext: Uint8Array,
    receivedAt: number,
  ): Promise<boolean> {
    const saved = this.findSavedByEnvelope(groupIdHex, envelopeId);
    if (saved !== undefined) {
      if (saved.systemEvent !== undefined) {
        await this.onGroupSystemEventReceived?.(saved.conversationId, saved.systemEvent);
        await this.reloadConversationInternal(saved.conversationId);
      }
      await this.sendDeliveredReceipt(saved);
      return true;
    }

    let decrypted: DecryptedMessage;
    try {
      decrypted = await this.openOnce(envelopeId, () => this.crypto.decryptMessage(hexToBytes(groupIdHex), ciphertext));
    } catch (err) {
      if (isUnknownGroupError(err)) {
        await this.messageStore.bufferPreWelcome(groupIdHex, {
          envelopeId,
          groupId: groupIdHex,
          conversationId: groupIdHex,
          ciphertext,
          receivedAt,
        });
        return false;
      }
      throw err;
    }

    await this.handleDecryptedMessage(groupIdHex, senderDeviceId, envelopeId, decrypted, receivedAt);
    // Saved after the message: if the app dies in between, the envelope can still be decrypted again.
    await this.persistMlsState();
    return true;
  }

  /** The message this envelope already brought, when only what follows saving it was left unfinished. */
  private findSavedByEnvelope(groupIdHex: string, envelopeId: string): StoredMessage | undefined {
    const conv = this.resolveConversation(groupIdHex);
    // After a restart nothing tells which chat the losing group of a concurrent start was merged into.
    const lists = conv === undefined ? [...this.messagesByConversation.values()] : [this.messagesByConversation.get(conv.conversationId) ?? []];
    for (const list of lists) {
      const saved = list.find((m) => m.envelopeId === envelopeId);
      if (saved !== undefined) return saved;
    }
    return undefined;
  }

  /** Only other people's messages get a receipt, and one the server refuses for good is not worth a retry. */
  private async sendDeliveredReceipt(message: StoredMessage): Promise<void> {
    const conv = this.conversations.get(message.conversationId);
    if (conv === undefined || message.isOutgoing || message.systemEvent !== undefined || message.callEvent !== undefined) return;
    try {
      await this.sendReceiptEnvelope(conv, 'delivered', [message.messageId]);
    } catch (err) {
      if (!isRefusedForGood(err)) throw err;
    }
  }

  private async handleDecryptedMessage(
    groupIdHex: string,
    senderDeviceId: string,
    envelopeId: string,
    decrypted: DecryptedMessage,
    receivedAt: number,
  ): Promise<void> {
    const payload = decodeChatPayload(decrypted.plaintext);
    if (payload === null) return;

    const localConvId = this.groupIdToConversationId.get(groupIdHex) ?? groupIdHex;
    let conv = this.conversations.get(localConvId);

    if (payload.type === 'profile') {
      if (conv === undefined || !this.mayNameAccount(conv, senderDeviceId, payload.senderAccountId)) return;
      if (conv.kind !== 'group' && this.isPeerAccountUnknown(conv)) {
        conv = { ...conv, peerAccountId: payload.senderAccountId, updatedAt: this.now() };
        await this.saveConversation(conv);
      }
      await this.recordProfileName(payload.senderAccountId, payload.name);
      return;
    }

    if (payload.type === 'text') {
      const convBeforeClaim = conv;
      const peerAccountId = await this.resolveSenderAccount(convBeforeClaim, senderDeviceId, payload.senderAccountId);
      const acceptedClaim = payload.senderAccountId !== undefined && peerAccountId === payload.senderAccountId ? peerAccountId : undefined;

      if (conv === undefined) {
        const ts = this.now();
        conv = {
          conversationId: localConvId,
          groupId: groupIdHex,
          peerAccountId,
          peerDeviceId: senderDeviceId,
          lastMessageAt: payload.sentAt,
          lastMessagePreview: payload.body,
          unreadCount: 0,
          createdAt: ts,
          updatedAt: ts,
        };
        await this.saveConversation(conv);
      } else if (conv.peerAccountId === conv.peerDeviceId && acceptedClaim !== undefined) {
        conv = { ...conv, peerAccountId: acceptedClaim, updatedAt: this.now() };
        await this.saveConversation(conv);
      }

      const existingMsgs = this.messagesByConversation.get(conv.conversationId) ?? [];
      if (existingMsgs.some((m) => m.messageId === payload.messageId)) {
        return;
      }
      if (acceptedClaim !== undefined && this.mayNameAccount(convBeforeClaim, senderDeviceId, acceptedClaim)) {
        await this.recordProfileName(acceptedClaim, payload.senderName);
      }

      const isOwnEcho = peerAccountId === this.accountId;
      const stored: StoredMessage = {
        messageId: payload.messageId,
        conversationId: conv.conversationId,
        senderAccountId: peerAccountId,
        senderDeviceId,
        body: payload.body,
        sentAt: payload.sentAt,
        receivedAt,
        receiptStatus: isOwnEcho ? 'sent' : 'delivered',
        isOutgoing: isOwnEcho,
        envelopeId,
      };
      await this.saveMessageInternal(stored);

      const updatedConv: StoredConversation = {
        ...conv,
        ...(!isOwnEcho && (conv.peerAccountId === conv.conversationId || conv.peerAccountId === conv.peerDeviceId)
          ? { peerAccountId, peerDeviceId: senderDeviceId }
          : {}),
        lastMessageAt: Math.max(conv.lastMessageAt, payload.sentAt),
        lastMessagePreview: payload.body,
        unreadCount: isOwnEcho ? conv.unreadCount : conv.unreadCount + 1,
        updatedAt: this.now(),
      };
      await this.saveConversation(updatedConv);

      await this.sendDeliveredReceipt(stored);
      return;
    }

    if (payload.type === 'media') {
      const convBeforeClaim = conv;
      const peerAccountId = await this.resolveSenderAccount(convBeforeClaim, senderDeviceId, payload.senderAccountId);
      const acceptedClaim = payload.senderAccountId !== undefined && peerAccountId === payload.senderAccountId ? peerAccountId : undefined;

      const preview = payload.caption ?? payload.media.fileName;
      const isOwnEcho = peerAccountId === this.accountId;
      if (conv === undefined) {
        const ts = this.now();
        conv = {
          conversationId: localConvId,
          groupId: groupIdHex,
          peerAccountId: isOwnEcho ? localConvId : peerAccountId,
          peerDeviceId: isOwnEcho ? '' : senderDeviceId,
          lastMessageAt: payload.sentAt,
          lastMessagePreview: preview,
          unreadCount: 0,
          createdAt: ts,
          updatedAt: ts,
        };
        await this.saveConversation(conv);
      } else if (!isOwnEcho && (conv.peerAccountId === conv.peerDeviceId || conv.peerAccountId === conv.conversationId) && acceptedClaim !== undefined) {
        conv = { ...conv, peerAccountId: acceptedClaim, peerDeviceId: senderDeviceId, updatedAt: this.now() };
        await this.saveConversation(conv);
      }

      const existingMsgs = this.messagesByConversation.get(conv.conversationId) ?? [];
      if (existingMsgs.some((m) => m.messageId === payload.messageId)) {
        return;
      }
      if (acceptedClaim !== undefined && this.mayNameAccount(convBeforeClaim, senderDeviceId, acceptedClaim)) {
        await this.recordProfileName(acceptedClaim, payload.senderName);
      }

      const stored: StoredMessage = {
        messageId: payload.messageId,
        conversationId: conv.conversationId,
        senderAccountId: peerAccountId,
        senderDeviceId,
        body: payload.caption ?? '',
        sentAt: payload.sentAt,
        receivedAt,
        receiptStatus: isOwnEcho ? 'sent' : 'delivered',
        isOutgoing: isOwnEcho,
        envelopeId,
        media: toStoredMediaAttachment(payload.media, 'pending_download'),
      };
      await this.saveMessageInternal(stored);

      const updatedConv: StoredConversation = {
        ...conv,
        lastMessageAt: Math.max(conv.lastMessageAt, payload.sentAt),
        lastMessagePreview: preview,
        unreadCount: isOwnEcho ? conv.unreadCount : conv.unreadCount + 1,
        updatedAt: this.now(),
      };
      await this.saveConversation(updatedConv);

      // Kick off smart auto-download in the background (non-blocking).
      if (shouldAutoDownload(payload.media) && this.downloadManager !== undefined && this.mediaCache !== undefined) {
        void this.downloadMedia(payload.messageId).catch(() => undefined);
      }
      await this.sendDeliveredReceipt(stored);
      return;
    }

    if (payload.type === 'self_read_sync') {
      if (conv === undefined || payload.senderAccountId !== this.accountId) return;
      for (const messageId of payload.messageIds) {
        await this.updateReceiptInternal(conv.conversationId, messageId, 'read');
      }
      if (conv.unreadCount > 0) {
        await this.saveConversation({ ...conv, unreadCount: 0, updatedAt: this.now() });
      }
      return;
    }

    if (payload.type === 'receipt') {
      if (conv === undefined) return;
      for (const messageId of payload.messageIds) {
        await this.updateReceiptInternal(conv.conversationId, messageId, payload.kind);
      }
      if (payload.kind === 'read' && this.deviceToAccount.get(senderDeviceId) === this.accountId && conv.unreadCount > 0) {
        await this.saveConversation({ ...conv, unreadCount: 0, updatedAt: this.now() });
      }
      return;
    }

    if (payload.type === 'typing' && conv !== undefined) {
      const senderKey = this.deviceToAccount.get(senderDeviceId) ?? senderDeviceId;
      this.applyTypingState(conv.conversationId, senderKey, payload.state === 'typing');
      return;
    }

    if (payload.type === 'group_meta_key') {
      const ts = this.now();
      const baseConv: StoredConversation = conv ?? {
        conversationId: localConvId,
        groupId: groupIdHex,
        kind: 'group',
        peerAccountId: '',
        peerDeviceId: '',
        lastMessageAt: 0,
        unreadCount: 0,
        createdAt: ts,
        updatedAt: ts,
        group: {
          title: '',
          metaVersion: payload.metaVersion,
          groupMetaKeyHex: payload.groupMetaKeyHex,
          epoch: decrypted.epoch,
          myRole: 'MEMBER',
          removed: false,
          members: [],
        },
      };
      const updatedConv: StoredConversation = {
        ...baseConv,
        kind: 'group',
        updatedAt: ts,
        group: {
          ...(baseConv.group ?? {
            title: '',
            metaVersion: payload.metaVersion,
            epoch: decrypted.epoch,
            myRole: 'MEMBER',
            removed: false,
            members: [],
          }),
          groupMetaKeyHex: payload.groupMetaKeyHex,
          metaVersion: Math.max(baseConv.group?.metaVersion ?? 0, payload.metaVersion),
        },
      };
      await this.saveConversation(updatedConv);
      await this.onGroupMetaKeyReceived?.(updatedConv.conversationId, payload.groupMetaKeyHex, payload.metaVersion);
      await this.reloadConversationInternal(updatedConv.conversationId);
      return;
    }

    if (payload.type === 'group_system') {
      const actorAccountId =
        payload.senderAccountId ??
        payload.systemEvent.actorAccountId ??
        this.deviceToAccount.get(senderDeviceId) ??
        senderDeviceId;
      if (conv === undefined) {
        const ts = this.now();
        conv = {
          conversationId: localConvId,
          groupId: groupIdHex,
          kind: 'group',
          peerAccountId: '',
          peerDeviceId: '',
          lastMessageAt: payload.sentAt,
          unreadCount: 0,
          createdAt: ts,
          updatedAt: ts,
          group: {
            title: payload.systemEvent.newTitle ?? '',
            metaVersion: 0,
            epoch: decrypted.epoch,
            myRole: 'MEMBER',
            removed: false,
            members: [],
          },
        };
        await this.saveConversation(conv);
      }

      const existingMsgs = this.messagesByConversation.get(conv.conversationId) ?? [];
      if (existingMsgs.some((m) => m.messageId === payload.messageId)) {
        return;
      }

      const stored: StoredMessage = {
        messageId: payload.messageId,
        conversationId: conv.conversationId,
        senderAccountId: actorAccountId,
        senderDeviceId,
        body: '',
        sentAt: payload.sentAt,
        receivedAt,
        receiptStatus: 'delivered',
        isOutgoing: actorAccountId === this.accountId,
        envelopeId,
        systemEvent: payload.systemEvent,
      };
      await this.saveMessageInternal(stored);
      await this.saveConversation({
        ...conv,
        lastMessageAt: Math.max(conv.lastMessageAt, payload.sentAt),
        updatedAt: this.now(),
      });
      await this.onGroupSystemEventReceived?.(conv.conversationId, payload.systemEvent);
      await this.reloadConversationInternal(conv.conversationId);
      return;
    }

    if (payload.type === 'call_event') {
      const peerAccountId = await this.resolveSenderAccount(conv, senderDeviceId, payload.senderAccountId);
      const acceptedClaim = payload.senderAccountId !== undefined && peerAccountId === payload.senderAccountId ? peerAccountId : undefined;

      if (conv === undefined) {
        const ts = this.now();
        conv = {
          conversationId: localConvId,
          groupId: groupIdHex,
          peerAccountId,
          peerDeviceId: senderDeviceId,
          lastMessageAt: payload.sentAt,
          unreadCount: 0,
          createdAt: ts,
          updatedAt: ts,
        };
        await this.saveConversation(conv);
      } else if (conv.peerAccountId === conv.peerDeviceId && acceptedClaim !== undefined) {
        conv = { ...conv, peerAccountId: acceptedClaim, updatedAt: this.now() };
        await this.saveConversation(conv);
      }

      const existingMsgs = this.messagesByConversation.get(conv.conversationId) ?? [];
      if (
        existingMsgs.some(
          (m) => m.messageId === payload.messageId || m.callEvent?.callId === payload.callEvent.callId,
        )
      ) {
        return;
      }

      const stored: StoredMessage = {
        messageId: payload.messageId,
        conversationId: conv.conversationId,
        senderAccountId: peerAccountId,
        senderDeviceId,
        body: '',
        sentAt: payload.sentAt,
        receivedAt,
        receiptStatus: 'delivered',
        isOutgoing: false,
        envelopeId,
        callEvent: payload.callEvent,
      };
      await this.saveMessageInternal(stored);
      await this.saveConversation({
        ...conv,
        lastMessageAt: Math.max(conv.lastMessageAt, payload.sentAt),
        updatedAt: this.now(),
      });
    }
  }

  private async handleIncomingTyping(frame: TypingDeliverFrame): Promise<void> {
    let decrypted: DecryptedMessage;
    try {
      decrypted = await this.crypto.decryptMessage(hexToBytes(frame.conversationId), fromBase64(frame.payload));
    } catch {
      // Ephemeral typing for unknown/unjoined group is safely ignored.
      return;
    }
    await this.persistMlsState();
    const payload = decodeChatPayload(decrypted.plaintext);
    if (payload === null || payload.type !== 'typing') return;

    const localConvId = this.groupIdToConversationId.get(frame.conversationId) ?? frame.conversationId;
    const senderKey = this.deviceToAccount.get(frame.senderDeviceId) ?? frame.senderDeviceId;
    this.applyTypingState(localConvId, senderKey, payload.state === 'typing');
  }

  private applyTypingState(conversationId: string, senderKey: string, isTyping: boolean): void {
    const timerKey = `${conversationId}:${senderKey}`;
    const existingTimer = this.typingTimers.get(timerKey);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      this.typingTimers.delete(timerKey);
    }

    let senders = this.typingSendersByConversation.get(conversationId);
    if (isTyping) {
      if (senders === undefined) {
        senders = new Map<string, number>();
        this.typingSendersByConversation.set(conversationId, senders);
      }
      senders.set(senderKey, this.now() + this.typingTtlMs);
      this.typingByConversation.set(conversationId, true);

      const timer = setTimeout(() => {
        this.typingTimers.delete(timerKey);
        const currentSenders = this.typingSendersByConversation.get(conversationId);
        currentSenders?.delete(senderKey);
        if (currentSenders === undefined || currentSenders.size === 0) {
          this.typingSendersByConversation.delete(conversationId);
          this.typingByConversation.set(conversationId, false);
        }
        this.emit();
      }, this.typingTtlMs);
      this.typingTimers.set(timerKey, timer);
    } else {
      senders?.delete(senderKey);
      if (senders === undefined || senders.size === 0) {
        this.typingSendersByConversation.delete(conversationId);
        this.typingByConversation.set(conversationId, false);
      }
    }
    this.emit();
  }

  private handleIncomingPresence(frame: PresenceUpdateFrame): void {
    const entry: PeerPresence =
      frame.lastSeen === undefined
        ? { accountId: frame.accountId, status: frame.status }
        : { accountId: frame.accountId, status: frame.status, lastSeen: frame.lastSeen };
    this.presenceByAccount.set(frame.accountId, entry);
    this.emit();
  }

  private async sendReceiptEnvelope(
    conv: StoredConversation,
    kind: 'delivered' | 'read',
    messageIds: string[],
  ): Promise<void> {
    if (conv.kind === 'group') {
      if (conv.group?.removed) return;
      if ((conv.group?.members.length ?? 0) > MAX_GROUP_RECEIPT_ACCOUNTS) return;
    }
    const encrypted = await this.crypto.encryptMessage(
      hexToBytes(conv.groupId),
      encodeChatPayload({ type: 'receipt', kind, messageIds }),
    );
    await this.persistMlsState();
    const token = await this.getAccessToken();
    await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
      envelopeId: this.generateId(),
      payload: toBase64(encrypted.ciphertext),
      kind: 'application',
    });
  }

  private async persistMlsState(): Promise<void> {
    const blob = await this.crypto.exportDeviceState();
    await this.mlsStateStore.save(blob);
  }

  private resolveConversation(idOrGroupId: string): StoredConversation | undefined {
    const direct = this.conversations.get(idOrGroupId);
    if (direct !== undefined) return direct;
    const mapped = this.groupIdToConversationId.get(idOrGroupId);
    return mapped === undefined ? undefined : this.conversations.get(mapped);
  }

  private findConversationByPeer(peerAccountId: string | undefined, peerDeviceId: string): StoredConversation | undefined {
    for (const conv of this.conversations.values()) {
      if (conv.kind === 'group') continue;
      if (peerAccountId !== undefined && conv.peerAccountId === peerAccountId) return conv;
      if (conv.peerDeviceId === peerDeviceId) return conv;
    }
    return undefined;
  }

  private indexConversationDevices(conv: StoredConversation): void {
    // A DM peer is never the own account: own devices are learned only from own-device sources.
    if (conv.peerDeviceId && conv.peerAccountId && conv.peerAccountId !== this.accountId) {
      this.deviceToAccount.set(conv.peerDeviceId, conv.peerAccountId);
    }
    if (conv.group?.members !== undefined) {
      for (const member of conv.group.members) {
        for (const dev of member.devices) {
          this.deviceToAccount.set(dev.deviceId, member.accountId);
        }
      }
    }
  }

  private async saveConversation(conv: StoredConversation): Promise<void> {
    await this.messageStore.upsertConversation(conv);
    this.conversations.set(conv.conversationId, conv);
    this.groupIdToConversationId.set(conv.groupId, conv.conversationId);
    this.indexConversationDevices(conv);
    this.emit();
  }

  private async saveMessageInternal(msg: StoredMessage): Promise<void> {
    await this.messageStore.saveMessage(msg);
    const list = this.messagesByConversation.get(msg.conversationId) ?? [];
    const idx = list.findIndex((m) => m.messageId === msg.messageId);
    const next = idx === -1 ? [...list, msg] : list.map((m, i) => (i === idx ? msg : m));
    this.messagesByConversation.set(msg.conversationId, sortMessages(next));
    this.emit();
  }

  private async updateReceiptInternal(
    conversationId: string,
    messageId: string,
    status: StoredMessage['receiptStatus'],
  ): Promise<void> {
    await this.messageStore.updateReceipt(messageId, status);
    const list = this.messagesByConversation.get(conversationId);
    if (list === undefined) return;
    let changed = false;
    const next = list.map((m) => {
      if (m.messageId !== messageId) return m;
      if (RECEIPT_RANK[status] <= RECEIPT_RANK[m.receiptStatus]) return m;
      changed = true;
      return { ...m, receiptStatus: status };
    });
    if (changed) {
      this.messagesByConversation.set(conversationId, next);
      this.emit();
    }
  }

  private async finalizeMediaSend(
    conversationId: string,
    messageId: string,
    envelopeId: string,
    sentAt: number,
    processed: ProcessedMediaDraft,
    pointer: MediaPointer,
  ): Promise<StoredMessage> {
    const conv = this.resolveConversation(conversationId);
    if (conv === undefined) {
      throw new Error(`Conversation not found: ${conversationId}`);
    }

    const stored: StoredMessage = {
      messageId,
      conversationId: conv.conversationId,
      senderAccountId: this.accountId,
      senderDeviceId: this.deviceId,
      body: processed.caption ?? '',
      sentAt,
      receivedAt: sentAt,
      receiptStatus: 'sending',
      isOutgoing: true,
      envelopeId,
      media: toStoredMediaAttachment(pointer, this.mediaCache !== undefined ? 'ready' : 'uploaded'),
    };
    await this.saveMessageInternal(stored);

    const payload: MediaPayload = {
      type: 'media',
      messageId,
      media: pointer,
      sentAt,
      senderAccountId: this.accountId,
      ...(this.ownProfileName !== null ? { senderName: this.ownProfileName } : {}),
      ...(processed.caption !== undefined && processed.caption.length > 0 ? { caption: processed.caption } : {}),
    };
    const encrypted = await this.crypto.encryptMessage(hexToBytes(conv.groupId), encodeChatPayload(payload));
    await this.persistMlsState();

    const token = await this.getAccessToken();
    await this.messagingApi.sendMessageEnvelope(token, conv.groupId, {
      envelopeId,
      payload: toBase64(encrypted.ciphertext),
      kind: 'application',
    });

    await this.updateReceiptInternal(conv.conversationId, messageId, 'sent');
    await this.saveConversation({
      ...conv,
      lastMessageAt: Math.max(conv.lastMessageAt, sentAt),
      lastMessagePreview: processed.caption || processed.fileName,
      updatedAt: sentAt,
    });

    const list = this.messagesByConversation.get(conv.conversationId) ?? [];
    return list.find((m) => m.messageId === messageId) ?? { ...stored, receiptStatus: 'sent' };
  }

  private findMessageById(messageId: string): StoredMessage | null {
    for (const msgs of this.messagesByConversation.values()) {
      const found = msgs.find((m) => m.messageId === messageId);
      if (found !== undefined) return found;
    }
    return null;
  }

  private async updateMediaTransferStateInternal(
    conversationId: string | undefined,
    messageId: string,
    transferState: MediaTransferState,
  ): Promise<void> {
    await this.messageStore.updateMediaTransferState(messageId, transferState);
    const convIds = conversationId !== undefined ? [conversationId] : [...this.messagesByConversation.keys()];
    for (const convId of convIds) {
      const list = this.messagesByConversation.get(convId);
      if (list === undefined) continue;
      let changed = false;
      const next = list.map((m) => {
        if (m.messageId !== messageId || m.media === undefined) return m;
        if (m.media.transferState === transferState) return m;
        changed = true;
        return { ...m, media: { ...m.media, transferState } };
      });
      if (changed) {
        this.messagesByConversation.set(convId, next);
        this.emit();
        return;
      }
    }
  }

  private setTransferProgress(messageId: string, progress: number): void {
    const clamped = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
    if (this.transferProgressByMessageId.get(messageId) === clamped) return;
    this.transferProgressByMessageId.set(messageId, clamped);
    this.emit();
  }

  private clearTransferProgress(messageId: string): void {
    if (!this.transferProgressByMessageId.has(messageId)) return;
    this.transferProgressByMessageId.delete(messageId);
    this.emit();
  }

  private buildSnapshot(): ChatEngineSnapshot {
    const messagesRecord: Record<string, readonly StoredMessage[]> = {};
    for (const [convId, msgs] of this.messagesByConversation.entries()) {
      messagesRecord[convId] = msgs;
    }
    const typingRecord: Record<string, boolean> = {};
    for (const [convId, active] of this.typingByConversation.entries()) {
      typingRecord[convId] = active;
    }
    const typingSendersRecord: Record<string, Readonly<Record<string, number>>> = {};
    for (const [convId, senders] of this.typingSendersByConversation.entries()) {
      const inner: Record<string, number> = {};
      for (const [senderKey, expiresAt] of senders.entries()) {
        inner[senderKey] = expiresAt;
      }
      typingSendersRecord[convId] = inner;
    }
    const presenceRecord: Record<string, PeerPresence> = {};
    for (const [accountId, p] of this.presenceByAccount.entries()) {
      presenceRecord[accountId] = p;
    }
    const progressRecord: Record<string, number> = {};
    for (const [messageId, ratio] of this.transferProgressByMessageId.entries()) {
      progressRecord[messageId] = ratio;
    }
    return {
      connectionState: this.connectionState,
      conversations: sortConversations([...this.conversations.values()]),
      messagesByConversation: messagesRecord,
      typingByConversation: typingRecord,
      typingSendersByConversation: typingSendersRecord,
      presenceByAccount: presenceRecord,
      privacySettings: { ...this.privacySettings },
      transferProgressByMessageId: progressRecord,
      profileNamesByAccount: Object.fromEntries(this.profileNames),
      selfAccountId: this.accountId,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}
