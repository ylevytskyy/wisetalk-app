/**
 * Platform files are picked by the bundler (`message-store.native.ts`, `message-store.web.ts`);
 * this file holds the shared contract and the fallback used where neither applies.
 * Platform files must only `import type` from this file to avoid self-import cycles in Metro.
 */

export type MessageReceiptStatus = 'sending' | 'sent' | 'delivered' | 'read';

export type MediaKind = 'image' | 'voice' | 'video' | 'file';

export type MediaTransferState =
  | 'uploading'
  | 'uploaded'
  | 'pending_download'
  | 'downloading'
  | 'ready'
  | 'failed';

export interface StoredMediaAttachment {
  mediaKind: MediaKind;
  blobId: string;
  mimeType: string;
  fileName: string;
  byteSize: number;
  ciphertextSize: number;
  chunkSize: number;
  blobKeyBase64: string;
  saltBase64: string;
  ciphertextSha256Hex: string;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  thumbnailBase64?: string;
  transferState: MediaTransferState;
}

export type CallEventType = 'audio' | 'video';

export type CallEventOutcome = 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy';

export interface StoredCallEvent {
  callId: string;
  callType: CallEventType;
  outcome: CallEventOutcome;
  durationMs?: number;
}

export type ConversationKind = 'dm' | 'group';

export type GroupRole = 'ADMIN' | 'MEMBER';

export interface StoredGroupMemberDevice {
  deviceId: string;
  /** Base64-encoded 32-byte Ed25519 identity public key (matches OpenMLS BasicCredential). */
  identityPublicKeyBase64: string;
}

export interface StoredGroupMember {
  accountId: string;
  role: GroupRole;
  joinedAtMs: number;
  devices: StoredGroupMemberDevice[];
}

export interface StoredGroupState {
  title: string;
  description?: string;
  avatarBlobRef?: string;
  avatarKeyHex?: string;
  avatarSaltHex?: string;
  avatarSha256Hex?: string;
  avatarMimeType?: string;
  metaVersion: number;
  groupMetaKeyHex?: string;
  epoch: number;
  myRole: GroupRole;
  removed: boolean;
  closed?: boolean;
  members: StoredGroupMember[];
  activeInviteToken?: string;
  activeInviteId?: string;
}

export type GroupSystemEventKind =
  | 'created'
  | 'members_added'
  | 'member_removed'
  | 'member_left'
  | 'member_joined_via_invite'
  | 'role_changed'
  | 'metadata_updated'
  | 'invite_revoked';

export interface StoredGroupSystemEvent {
  kind: GroupSystemEventKind;
  actorAccountId: string;
  targetAccountIds?: string[];
  newRole?: GroupRole;
  newTitle?: string;
}

export interface StoredConversation {
  conversationId: string;
  groupId: string;
  /** Defaults to `'dm'` when omitted (legacy M4–M6 rows). */
  kind?: ConversationKind;
  peerAccountId: string;
  peerDeviceId: string;
  /** All known device IDs of the peer in a 1:1 DM (M9 multi-device). Falls back to `[peerDeviceId]`. */
  peerDeviceIds?: string[];
  peerDisplayName?: string;
  lastMessageAt: number;
  lastMessagePreview?: string;
  unreadCount: number;
  createdAt: number;
  updatedAt: number;
  /** Present when `kind === 'group'`. */
  group?: StoredGroupState;
}

/** A person's self-chosen profile name, received inside an E2EE payload. */
export interface StoredProfileName {
  accountId: string;
  name: string;
  updatedAt: number;
}

export interface StoredMessage {
  messageId: string;
  conversationId: string;
  senderAccountId: string;
  senderDeviceId: string;
  body: string;
  sentAt: number;
  receivedAt: number;
  receiptStatus: MessageReceiptStatus;
  isOutgoing: boolean;
  envelopeId?: string;
  media?: StoredMediaAttachment;
  callEvent?: StoredCallEvent;
  systemEvent?: StoredGroupSystemEvent;
}

export interface BufferedEnvelope {
  envelopeId: string;
  groupId: string;
  conversationId?: string;
  ciphertext: Uint8Array;
  receivedAt: number;
}

export interface MessageStore {
  upsertConversation(c: StoredConversation): Promise<void>;
  /** Ordered deterministically: `lastMessageAt DESC, updatedAt DESC, conversationId ASC`. */
  listConversations(): Promise<StoredConversation[]>;
  getConversation(conversationId: string): Promise<StoredConversation | null>;
  saveMessage(m: StoredMessage): Promise<void>;
  getMessage(messageId: string): Promise<StoredMessage | null>;
  /**
   * Ordered deterministically: `sentAt ASC, messageId ASC`.
   * When `cursor` (a `messageId`) is given, returns messages strictly after it in that order.
   */
  listMessages(conversationId: string, cursor?: string, limit?: number): Promise<StoredMessage[]>;
  /** Monotonic upgrade: never downgrades `read` -> `delivered` -> `sent` -> `sending`. */
  updateReceipt(messageId: string, status: MessageReceiptStatus): Promise<void>;
  /** Updates the `media.transferState` of a media message; safe no-op if missing or text-only. */
  updateMediaTransferState(messageId: string, transferState: MediaTransferState): Promise<void>;
  bufferPreWelcome(groupId: string, envelope: BufferedEnvelope): Promise<void>;
  /** Returns all buffered envelopes for `groupId` in arrival order and removes them. */
  drainPreWelcome(groupId: string): Promise<BufferedEnvelope[]>;
  /** Exports all conversations and messages with `sentAt >= sinceMs` (e.g. 30-day history transfer window, M9). */
  exportHistoryWindow(sinceMs: number): Promise<{ conversations: StoredConversation[]; messages: StoredMessage[] }>;
  /** Atomically and idempotently imports transferred conversations & messages without clobbering newer live data (M9). */
  importHistoryBatch(
    conversations: StoredConversation[],
    messages: StoredMessage[],
  ): Promise<{ importedConversations: number; importedMessages: number }>;
  /** Keeps one name per account; a later save replaces the earlier one. */
  saveProfileName(accountId: string, name: string, updatedAt: number): Promise<void>;
  /** Ordered by `accountId ASC`. */
  listProfileNames(): Promise<StoredProfileName[]>;
  clearAll(): Promise<void>;
}

export async function createMessageStore(): Promise<MessageStore> {
  throw new Error('client-store: no platform implementation (expected .native or .web)');
}
