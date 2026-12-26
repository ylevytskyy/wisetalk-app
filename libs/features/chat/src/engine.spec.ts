import type {
  ContactsApi,
  CreateConversationRequest,
  MailboxEnvelope,
  MediaApi,
  MessagingApi,
  PrivacyApi,
  PrivacySettings,
  SendMessageEnvelopeRequest,
} from '@wisetalk/client-api';
import { MediaApiError } from '@wisetalk/client-api';
import { RealtimeClient, type WebSocketLike } from '@wisetalk/client-realtime';
import type {
  BufferedEnvelope,
  CachedMediaEntry,
  MediaCache,
  MessageReceiptStatus,
  MessageStore,
  MlsStateStore,
  StoredConversation,
  StoredMessage,
  StoredProfileName,
} from '@wisetalk/client-store';
import * as webCrypto from '@wisetalk/client-crypto';
import { MediaIntegrityError, oprfEvaluate, oprfHashDirect, type DeviceKeys } from '@wisetalk/client-crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tokenPrefixHex } from './contacts';
import { fromBase64, toBase64 } from './encoding';
import { resolvePersonName } from './person-name';
import { encodeChatPayload } from './receipts';
import { ChatEngine, type ChatCrypto, type ProfileNameStore } from './engine';

// --- Isolated real-WASM per-device crypto adapter (serializes active WASM device state) ---

let cryptoMutex: Promise<void> = Promise.resolve();
function withCryptoLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = cryptoMutex.then(fn, fn);
  cryptoMutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

interface RealWasmDevice {
  keys: DeviceKeys;
  state: Uint8Array;
  keyPackage: Uint8Array;
  crypto: ChatCrypto;
  run: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** With `restored`, the device continues from a saved state, like the app after a restart. */
async function createRealWasmDevice(restored?: { device: RealWasmDevice; state: Uint8Array }): Promise<RealWasmDevice> {
  return withCryptoLock(async () => {
    const keys = restored?.device.keys ?? (await webCrypto.generateDevice());
    const keyPackage = restored?.device.keyPackage ?? (await webCrypto.createKeyPackages(1))[0]!.bytes;
    let state = restored?.state ?? (await webCrypto.exportDeviceState());

    const runWithDevice = <T>(fn: () => Promise<T>): Promise<T> =>
      withCryptoLock(async () => {
        await webCrypto.restoreDeviceState(keys, state);
        try {
          const out = await fn();
          state = await webCrypto.exportDeviceState();
          return out;
        } catch (err) {
          state = await webCrypto.exportDeviceState();
          throw err;
        }
      });

    const crypto: ChatCrypto = {
      createConversation: (peerKp) => runWithDevice(() => webCrypto.createConversation(peerKp)),
      joinFromWelcome: (welcome) => runWithDevice(() => webCrypto.joinFromWelcome(welcome)),
      encryptMessage: (groupId, plaintext) => runWithDevice(() => webCrypto.encryptMessage(groupId, plaintext)),
      decryptMessage: (groupId, ciphertext) => runWithDevice(() => webCrypto.decryptMessage(groupId, ciphertext)),
      processCommit: (groupId, commitBytes) => runWithDevice(() => webCrypto.processCommit(groupId, commitBytes)),
      listGroupMembers: (groupId) => runWithDevice(() => webCrypto.listGroupMembers(groupId)),
      exportDeviceState: () => withCryptoLock(async () => Uint8Array.from(state)),
      oprfBlind: (inputs) => webCrypto.oprfBlind(inputs),
      oprfFinalize: (states, evaluated) => webCrypto.oprfFinalize(states, evaluated),
    };

    return { keys, state, keyPackage, crypto, run: runWithDevice };
  });
}

// --- In-memory MessageStore & MlsStateStore (strict contract compliance) ---

const RECEIPT_RANK: Record<MessageReceiptStatus, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

function createMemoryMessageStore(): MessageStore {
  const conversations = new Map<string, StoredConversation>();
  const messages = new Map<string, StoredMessage>();
  const preWelcome = new Map<string, BufferedEnvelope[]>();
  const profileNames = new Map<string, StoredProfileName>();

  return {
    async upsertConversation(c) {
      conversations.set(c.conversationId, { ...c });
    },
    async listConversations() {
      return [...conversations.values()].sort(
        (a, b) =>
          b.lastMessageAt - a.lastMessageAt ||
          b.updatedAt - a.updatedAt ||
          (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0),
      );
    },
    async getConversation(id) {
      return conversations.get(id) ?? null;
    },
    async saveMessage(m) {
      const existing = messages.get(m.messageId);
      if (existing && RECEIPT_RANK[m.receiptStatus] < RECEIPT_RANK[existing.receiptStatus]) {
        messages.set(m.messageId, { ...m, receiptStatus: existing.receiptStatus });
      } else {
        messages.set(m.messageId, { ...m });
      }
    },
    async getMessage(messageId) {
      return messages.get(messageId) ?? null;
    },
    async listMessages(conversationId, cursor, limit) {
      const sorted = [...messages.values()]
        .filter((m) => m.conversationId === conversationId)
        .sort((a, b) => a.sentAt - b.sentAt || (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0));
      let start = 0;
      if (cursor !== undefined) {
        const idx = sorted.findIndex((m) => m.messageId === cursor);
        if (idx === -1) return [];
        start = idx + 1;
      }
      return limit === undefined ? sorted.slice(start) : sorted.slice(start, start + limit);
    },
    async updateReceipt(messageId, status) {
      const existing = messages.get(messageId);
      if (!existing) return;
      if (RECEIPT_RANK[status] > RECEIPT_RANK[existing.receiptStatus]) {
        messages.set(messageId, { ...existing, receiptStatus: status });
      }
    },
    async updateMediaTransferState(messageId, transferState) {
      const existing = messages.get(messageId);
      if (!existing || !existing.media) return;
      messages.set(messageId, { ...existing, media: { ...existing.media, transferState } });
    },
    async bufferPreWelcome(groupId, envelope) {
      const list = preWelcome.get(groupId) ?? [];
      list.push({ ...envelope, ciphertext: Uint8Array.from(envelope.ciphertext) });
      preWelcome.set(groupId, list);
    },
    async drainPreWelcome(groupId) {
      const list = preWelcome.get(groupId) ?? [];
      preWelcome.delete(groupId);
      return list;
    },
    async saveProfileName(accountId, name, updatedAt) {
      profileNames.set(accountId, { accountId, name, updatedAt });
    },
    async listProfileNames() {
      return [...profileNames.values()].sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
    },
    async clearAll() {
      conversations.clear();
      messages.clear();
      preWelcome.clear();
      profileNames.clear();
    },
  };
}

function createMemoryMlsStateStore(): MlsStateStore {
  let blob: Uint8Array | null = null;
  return {
    async save(next) {
      blob = Uint8Array.from(next);
    },
    async load() {
      return blob ? Uint8Array.from(blob) : null;
    },
  };
}

function createMemoryMediaCache(): MediaCache {
  const entries = new Map<string, CachedMediaEntry>();
  return {
    async put(blobId, mimeType, plaintext) {
      entries.set(blobId, { mimeType, bytes: Uint8Array.from(plaintext) });
    },
    async get(blobId) {
      const found = entries.get(blobId);
      return found ? { mimeType: found.mimeType, bytes: Uint8Array.from(found.bytes) } : null;
    },
    async has(blobId) {
      return entries.has(blobId);
    },
    async delete(blobId) {
      entries.delete(blobId);
    },
    async purgeTempFiles() {
      return undefined;
    },
    async clearAll() {
      entries.clear();
    },
  };
}

// --- In-process realistic backend harness (svc-messaging + realtime WS + svc-contacts + privacy) ---

class InMemoryWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(private readonly onClientFrame: (frame: Record<string, unknown>, socket: InMemoryWebSocket) => void) {
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  send(data: string): void {
    this.onClientFrame(JSON.parse(data) as Record<string, unknown>, this);
  }

  push(frame: object): void {
    if (this.readyState !== 1) return;
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

class InMemoryBackend {
  private seq = 0;
  readonly serverOprfKey = new Uint8Array(32).fill(0x7c);
  readonly keyPackages = new Map<string, Uint8Array>();
  readonly directory: { prefix: string; token: string; accountId: string; deviceIds: string[] }[] = [];
  readonly conversations = new Map<string, { members: { accountId: string; deviceId: string }[]; epoch: number }>();
  readonly mailboxes = new Map<string, MailboxEnvelope[]>();
  readonly privacy = new Map<string, PrivacySettings>();
  readonly activeSockets = new Map<string, { accountId: string; deviceId: string; socket: InMemoryWebSocket }>();
  /** When true, envelopes are queued in Mailbox but NOT pushed live over WS (simulates in-flight / offline). */
  pausePushForDevices = new Set<string>();

  async registerContact(phone: string, accountId: string, deviceIds: string[]): Promise<void> {
    const token = await oprfHashDirect(this.serverOprfKey, phone);
    this.directory.push({
      prefix: tokenPrefixHex(token),
      token: toBase64(token),
      accountId,
      deviceIds,
    });
  }

  getMailboxCount(deviceId: string): number {
    return (this.mailboxes.get(deviceId) ?? []).length;
  }

  private enqueueForDevice(deviceId: string, envelope: Omit<MailboxEnvelope, 'seq'>): void {
    const list = this.mailboxes.get(deviceId) ?? [];
    if (list.some((e) => e.envelopeId === envelope.envelopeId)) return;
    this.seq += 1;
    const stored: MailboxEnvelope = { ...envelope, seq: this.seq };
    list.push(stored);
    this.mailboxes.set(deviceId, list);

    if (!this.pausePushForDevices.has(deviceId)) {
      const active = this.activeSockets.get(deviceId);
      active?.socket.push({ type: 'envelope.deliver', ...stored });
    }
  }

  private ackForDevice(deviceId: string, envelopeIds: string[]): number {
    const list = this.mailboxes.get(deviceId) ?? [];
    const set = new Set(envelopeIds);
    const remaining = list.filter((e) => !set.has(e.envelopeId));
    const deleted = list.length - remaining.length;
    this.mailboxes.set(deviceId, remaining);
    return deleted;
  }

  createClientApis(accountId: string, deviceId: string): {
    contactsApi: ContactsApi;
    messagingApi: MessagingApi;
    privacyApi: PrivacyApi;
    realtime: RealtimeClient;
  } {
    const contactsApi: ContactsApi = {
      evaluateOprf: async (_tok, blindedElements) => {
        const evaluated = await oprfEvaluate(this.serverOprfKey, blindedElements.map(fromBase64));
        return { evaluatedElements: evaluated.map(toBase64) };
      },
      lookupContactBuckets: async (_tok, prefixes) => {
        const set = new Set(prefixes);
        return {
          matches: this.directory
            .filter((d) => set.has(d.prefix))
            .map(({ token, accountId: acc, deviceIds }) => ({ token, accountId: acc, deviceIds })),
        };
      },
      claimKeyPackage: async (_tok, targetDeviceId) => {
        const pkg = this.keyPackages.get(targetDeviceId);
        if (!pkg) throw new Error(`No key package for ${targetDeviceId}`);
        return { package: Uint8Array.from(pkg), lastResort: false };
      },
    };

    const messagingApi: MessagingApi = {
      createConversation: async (_tok, req: CreateConversationRequest) => {
        this.conversations.set(req.conversationId, { members: req.members, epoch: 0 });
        for (const w of req.welcomes ?? []) {
          this.enqueueForDevice(w.recipientDeviceId, {
            envelopeId: w.envelopeId,
            conversationId: req.conversationId,
            senderDeviceId: deviceId,
            kind: 'welcome',
            payload: w.payload,
            createdAtMs: Date.now(),
            expiresAtMs: Date.now() + 86_400_000,
          });
        }
        return { conversationId: req.conversationId, epoch: 0 };
      },
      submitCommit: async (_tok, conversationId, req) => {
        const conv = this.conversations.get(conversationId);
        if (!conv) throw new Error('CONVERSATION_NOT_FOUND');
        conv.epoch = req.expectedEpoch + 1;
        return { conversationId, epoch: conv.epoch, deliveredCount: 1 };
      },
      sendMessageEnvelope: async (_tok, conversationId, req: SendMessageEnvelopeRequest) => {
        const conv = this.conversations.get(conversationId);
        if (!conv) throw new Error('CONVERSATION_NOT_FOUND');
        const recipients =
          req.recipientDeviceIds && req.recipientDeviceIds.length > 0
            ? req.recipientDeviceIds
            : conv.members.map((m) => m.deviceId).filter((d) => d !== deviceId);
        for (const target of recipients) {
          this.enqueueForDevice(target, {
            envelopeId: req.envelopeId,
            conversationId,
            senderDeviceId: deviceId,
            kind: req.kind ?? 'application',
            payload: req.payload,
            createdAtMs: Date.now(),
            expiresAtMs: Date.now() + 86_400_000,
          });
        }
        return { envelopeId: req.envelopeId, deliveredCount: recipients.length };
      },
      fetchMailbox: async (_tok, opts) => {
        const afterSeq = opts?.afterSeq ?? 0;
        const limit = opts?.limit ?? 100;
        const all = (this.mailboxes.get(deviceId) ?? []).filter((e) => e.seq > afterSeq);
        const slice = all.slice(0, limit);
        return { envelopes: slice, hasMore: all.length > limit };
      },
      ackMailbox: async (_tok, envelopeIds) => ({
        deletedCount: this.ackForDevice(deviceId, envelopeIds),
      }),
    };

    const privacyApi: PrivacyApi = {
      getPrivacySettings: async () => this.privacy.get(accountId) ?? { readReceipts: true, presence: 'contacts' },
      updatePrivacySettings: async (_tok, settings) => {
        this.privacy.set(accountId, { ...settings });
        return { ...settings };
      },
    };

    const realtime = new RealtimeClient({
      url: 'ws://in-memory/v1/ws',
      getAccessToken: async () => `jwt:${accountId}:${deviceId}`,
      webSocketFactory: () => {
        const ws = new InMemoryWebSocket((frame, sock) => {
          if (frame['type'] === 'auth') {
            this.activeSockets.set(deviceId, { accountId, deviceId, socket: sock });
            sock.push({
              type: 'auth.ok',
              accountId,
              deviceId,
              expiresAt: Math.floor(Date.now() / 1000) + 900,
            });
            return;
          }
          if (frame['type'] === 'envelope.ack') {
            const ids = frame['envelopeIds'] as string[];
            const deletedCount = this.ackForDevice(deviceId, ids);
            sock.push({ type: 'envelope.ack.ok', envelopeIds: ids, deletedCount });
            return;
          }
          if (frame['type'] === 'typing.send') {
            const targets = frame['recipientDeviceIds'] as string[];
            for (const target of targets) {
              const peerSock = this.activeSockets.get(target)?.socket;
              peerSock?.push({
                type: 'typing.deliver',
                conversationId: frame['conversationId'],
                senderDeviceId: deviceId,
                payload: frame['payload'],
                sentAtMs: Date.now(),
              });
            }
            return;
          }
          if (frame['type'] === 'presence.subscribe') {
            const accIds = frame['accountIds'] as string[];
            for (const targetAcc of accIds) {
              const isOnline = [...this.activeSockets.values()].some((s) => s.accountId === targetAcc);
              const settings = this.privacy.get(targetAcc) ?? { readReceipts: true, presence: 'contacts' };
              sock.push({
                type: 'presence.update',
                accountId: targetAcc,
                status: settings.presence === 'nobody' ? 'hidden' : isOnline ? 'online' : 'offline',
              });
            }
          }
        });
        const origClose = ws.close.bind(ws);
        ws.close = (code?: number, reason?: string) => {
          if (this.activeSockets.get(deviceId)?.socket === ws) {
            this.activeSockets.delete(deviceId);
          }
          origClose(code, reason);
        };
        return ws;
      },
    });

    return { contactsApi, messagingApi, privacyApi, realtime };
  }

  /**
   * Simulates `svc-media` + SeaweedFS S3 with real conversation membership checks
   * (`this.conversations.get(conversationId)`) and configurable fault injection.
   */
  createMediaHarness(opts?: { multipartThresholdBytes?: number; partSizeBytes?: number }) {
    const multipartThreshold = opts?.multipartThresholdBytes ?? 5 * 1024 * 1024;
    const partSizeBytes = opts?.partSizeBytes ?? 5 * 1024 * 1024;
    let blobSeq = 0;

    interface BlobRecord {
      blobId: string;
      conversationId: string;
      ownerDeviceId: string;
      uploadMode: 'single' | 'multipart';
      uploadState: 'uploading' | 'ready' | 'aborted' | 'failed';
      parts: Map<number, { etag: string; bytes: Uint8Array }>;
      data?: Uint8Array;
    }

    const blobs = new Map<string, BlobRecord>();
    const initConversationIds: string[] = [];
    const abortedBlobIds: string[] = [];
    const requestedPartUrls: Array<{ blobId: string; partNumbers: number[] }> = [];
    let failPart2Once = false;
    let tamperNextDownload = false;
    let putDelayGate: Promise<void> | null = null;

    const createMediaApiForDevice = (deviceId: string): MediaApi => ({
      initUpload: async (_tok, req) => {
        initConversationIds.push(req.conversationId);
        const conv = this.conversations.get(req.conversationId);
        if (!conv || !conv.members.some((m) => m.deviceId === deviceId)) {
          throw new MediaApiError('NOT_A_MEMBER', 403);
        }
        const blobId = `blob-${++blobSeq}`;
        const uploadMode = req.ciphertextSizeBytes > multipartThreshold ? 'multipart' : 'single';
        blobs.set(blobId, {
          blobId,
          conversationId: req.conversationId,
          ownerDeviceId: deviceId,
          uploadMode,
          uploadState: 'uploading',
          parts: new Map(),
        });
        return {
          blobId,
          uploadMode,
          ...(uploadMode === 'single'
            ? { uploadUrl: `s3://put/${blobId}` }
            : { partSizeBytes, partCount: Math.ceil(req.ciphertextSizeBytes / partSizeBytes) }),
          expiresAt: '2026-12-01T00:00:00.000Z',
        };
      },
      getUploadPartUrls: async (_tok, blobId, partNumbers) => {
        const rec = blobs.get(blobId);
        if (!rec) throw new MediaApiError('BLOB_NOT_FOUND', 404);
        if (rec.ownerDeviceId !== deviceId) throw new MediaApiError('FORBIDDEN', 403);
        requestedPartUrls.push({ blobId, partNumbers: [...partNumbers] });
        return {
          urls: partNumbers.map((partNumber) => ({
            partNumber,
            url: `s3://mp/${blobId}/${partNumber}`,
            expiresAt: '2026-12-01T00:00:00.000Z',
          })),
        };
      },
      getUploadStatus: async (_tok, blobId) => {
        const rec = blobs.get(blobId);
        if (!rec) throw new MediaApiError('BLOB_NOT_FOUND', 404);
        if (rec.ownerDeviceId !== deviceId) throw new MediaApiError('FORBIDDEN', 403);
        return {
          blobId,
          uploadState: rec.uploadState,
          uploadMode: rec.uploadMode,
          uploadedParts: [...rec.parts.entries()].map(([partNumber, p]) => ({
            partNumber,
            etag: p.etag,
            sizeBytes: p.bytes.byteLength,
          })),
        };
      },
      completeUpload: async (_tok, blobId, parts = []) => {
        const rec = blobs.get(blobId);
        if (!rec) throw new MediaApiError('BLOB_NOT_FOUND', 404);
        if (rec.ownerDeviceId !== deviceId) throw new MediaApiError('FORBIDDEN', 403);
        if (rec.uploadMode === 'multipart') {
          const ordered = parts.slice().sort((a, b) => a.partNumber - b.partNumber);
          const chunks = ordered.map((p) => rec.parts.get(p.partNumber)!.bytes);
          const total = chunks.reduce((s, c) => s + c.byteLength, 0);
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          rec.data = merged;
        }
        rec.uploadState = 'ready';
        return { blobId, expiresAt: '2026-12-24T00:00:00.000Z' };
      },
      abortUpload: async (_tok, blobId) => {
        const rec = blobs.get(blobId);
        if (!rec) throw new MediaApiError('BLOB_NOT_FOUND', 404);
        if (rec.ownerDeviceId !== deviceId) throw new MediaApiError('FORBIDDEN', 403);
        rec.uploadState = 'aborted';
        rec.parts.clear();
        abortedBlobIds.push(blobId);
      },
      getDownloadUrl: async (_tok, blobId) => {
        const rec = blobs.get(blobId);
        if (!rec || !rec.data) throw new MediaApiError('BLOB_NOT_FOUND', 404);
        const conv = this.conversations.get(rec.conversationId);
        if (!conv || !conv.members.some((m) => m.deviceId === deviceId)) {
          throw new MediaApiError('NOT_A_MEMBER', 403);
        }
        return {
          downloadUrl: `s3://get/${blobId}`,
          ciphertextSizeBytes: rec.data.byteLength,
          expiresAt: '2026-12-01T00:00:00.000Z',
        };
      },
      putPresignedUrl: async (url, body, transferOpts) => {
        if (putDelayGate) {
          await putDelayGate;
        }
        if (url.startsWith('s3://put/')) {
          const blobId = url.slice('s3://put/'.length);
          const rec = blobs.get(blobId)!;
          rec.data = Uint8Array.from(body);
          transferOpts?.onProgress?.(body.byteLength, body.byteLength);
          return { etag: `"single-${blobId}"` };
        }
        const [, , , blobId, partStr] = url.split('/');
        const partNumber = Number(partStr);
        if (partNumber === 2 && failPart2Once) {
          failPart2Once = false;
          throw new Error('simulated multipart part 2 drop');
        }
        const rec = blobs.get(blobId)!;
        const etag = `"mp-${blobId}-p${partNumber}"`;
        rec.parts.set(partNumber, { etag, bytes: Uint8Array.from(body) });
        transferOpts?.onProgress?.(body.byteLength, body.byteLength);
        return { etag };
      },
      getPresignedUrl: async (url, transferOpts) => {
        const blobId = url.slice('s3://get/'.length);
        const rec = blobs.get(blobId)!;
        const out = Uint8Array.from(rec.data!);
        if (tamperNextDownload) {
          tamperNextDownload = false;
          out[0] ^= 0xff;
        }
        transferOpts?.onProgress?.(out.byteLength, out.byteLength);
        return out;
      },
    });

    return {
      createMediaApiForDevice,
      initConversationIds,
      abortedBlobIds,
      requestedPartUrls,
      setFailPart2Once: (v: boolean) => {
        failPart2Once = v;
      },
      setTamperNextDownload: (v: boolean) => {
        tamperNextDownload = v;
      },
      setPutDelayGate: (gate: Promise<void> | null) => {
        putDelayGate = gate;
      },
    };
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('ChatEngine end-to-end (real MLS + OPRF WASM)', () => {
  const enginesToStop: ChatEngine[] = [];

  afterEach(() => {
    while (enginesToStop.length > 0) {
      enginesToStop.pop()?.stop();
    }
  });

  async function setupPair(
    backend: InMemoryBackend,
    opts?: {
      typingTtlMs?: number;
      mailboxRetryMs?: number;
      isGroupConversation?: () => Promise<boolean | undefined>;
      onGroupCommitProcessed?: () => Promise<void>;
      bobAccountId?: string;
    },
  ) {
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const aliceApis = backend.createClientApis('acc-alice', 'dev-alice');
    const bobAccountId = opts?.bobAccountId ?? 'acc-bob';
    const bobApis = backend.createClientApis(bobAccountId, 'dev-bob');

    const aliceStore = createMemoryMessageStore();
    const bobStore = createMemoryMessageStore();
    // Two messages never share a millisecond, so their order does not depend on their random ids.
    let lastNow = 0;
    const now = () => (lastNow = Math.max(lastNow + 1, Date.now()));

    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'jwt-alice',
      ...aliceApis,
      messageStore: aliceStore,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
      typingTtlMs: opts?.typingTtlMs,
      now,
    });
    const bobMlsStateStore = createMemoryMlsStateStore();
    const createBob = (crypto: ChatCrypto = bobWasm.crypto) => {
      const engine = new ChatEngine({
        accountId: bobAccountId,
        deviceId: 'dev-bob',
        getAccessToken: async () => 'jwt-bob',
        ...bobApis,
        messageStore: bobStore,
        mlsStateStore: bobMlsStateStore,
        crypto,
        now,
        ...opts,
      });
      enginesToStop.push(engine);
      return engine;
    };
    const bob = createBob();
    enginesToStop.push(alice);
    /** Bob's app after a restart: only what was saved is left, the MLS state included. */
    const restartBob = async () => {
      enginesToStop.forEach((engine) => engine !== alice && engine.stop());
      const state = await bobMlsStateStore.load();
      const device = state === null ? bobWasm : await createRealWasmDevice({ device: bobWasm, state });
      return createBob(device.crypto);
    };
    return { alice, bob, aliceStore, bobStore, bobApis, bobMlsStateStore, restartBob };
  }

  it('delivers online & offline messages in order, sends Delivered/Read receipts respecting privacy toggle, and acks Mailbox to 0', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob, bobStore } = await setupPair(backend);

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );

    // 1. Online delivery
    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob', 'Bob');
    const msg1 = await alice.sendText(conv.conversationId, 'Hello Bob online!');

    await waitFor(() => (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).length === 1);
    const bobMsgs1 = bob.getSnapshot().messagesByConversation[conv.conversationId];
    expect(bobMsgs1[0].body).toBe('Hello Bob online!');
    expect(bobMsgs1[0].isOutgoing).toBe(false);

    // Alice receives Delivered receipt and both mailboxes are acked to 0.
    await waitFor(
      () =>
        alice.getSnapshot().messagesByConversation[conv.conversationId]?.[0]?.receiptStatus === 'delivered' &&
        backend.getMailboxCount('dev-bob') === 0 &&
        backend.getMailboxCount('dev-alice') === 0,
    );

    // Bob marks message read -> Alice receives Read receipt (readReceipts default true).
    await bob.markRead(conv.conversationId, [msg1.messageId]);
    await waitFor(
      () =>
        alice.getSnapshot().messagesByConversation[conv.conversationId]?.[0]?.receiptStatus === 'read' &&
        backend.getMailboxCount('dev-alice') === 0,
    );

    // 2. Offline Mailbox drain on reconnect + Read Receipts suppressed when readReceipts=false
    bob.stop();
    await bob.setPrivacySettings({ readReceipts: false, presence: 'contacts' });

    const msg2 = await alice.sendText(conv.conversationId, 'Message while Bob is offline #1');
    const msg3 = await alice.sendText(conv.conversationId, 'Message while Bob is offline #2');
    expect(backend.getMailboxCount('dev-bob')).toBe(2);

    await bob.start();
    await waitFor(() => (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).length === 3);

    const allBobMsgs = await bobStore.listMessages(conv.conversationId);
    expect(allBobMsgs.map((m) => m.body)).toEqual([
      'Hello Bob online!',
      'Message while Bob is offline #1',
      'Message while Bob is offline #2',
    ]);
    expect(backend.getMailboxCount('dev-bob')).toBe(0);

    // Alice gets Delivered receipts for msg2 and msg3
    await waitFor(() => {
      const msgs = alice.getSnapshot().messagesByConversation[conv.conversationId] ?? [];
      return (
        msgs.find((m) => m.messageId === msg2.messageId)?.receiptStatus === 'delivered' &&
        msgs.find((m) => m.messageId === msg3.messageId)?.receiptStatus === 'delivered'
      );
    });

    // Bob marks msg2 read with readReceipts=false -> Alice must NOT advance to 'read'
    await bob.markRead(conv.conversationId, [msg2.messageId]);
    await new Promise((r) => setTimeout(r, 80));
    const aliceMsg2 = alice.getSnapshot().messagesByConversation[conv.conversationId]?.find((m) => m.messageId === msg2.messageId);
    expect(aliceMsg2?.receiptStatus).toBe('delivered');
  });

  it('converges deterministically on lower accountId MLS group during concurrent 1:1 start with zero lost messages', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob } = await setupPair(backend);

    // Pause live push so Alice and Bob both start and send BEFORE receiving each other's Welcome.
    backend.pausePushForDevices.add('dev-alice');
    backend.pausePushForDevices.add('dev-bob');

    await alice.start();
    await bob.start();

    const aliceConv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    const bobConv = await bob.startOrGetConversation('acc-alice', 'dev-alice');
    expect(aliceConv.groupId).not.toBe(bobConv.groupId);

    await alice.sendText(aliceConv.conversationId, 'From Alice concurrently');
    await bob.sendText(bobConv.conversationId, 'From Bob concurrently');

    // Resume live delivery and drain both Mailboxes.
    backend.pausePushForDevices.clear();
    await bob.drainMailbox();
    await alice.drainMailbox();
    await bob.drainMailbox();

    // Lower accountId ('acc-alice' < 'acc-bob') wins!
    const winningGroupId = aliceConv.groupId;

    await waitFor(() => {
      const aliceConvs = alice.getSnapshot().conversations;
      const bobConvs = bob.getSnapshot().conversations;
      const aliceMsgs = alice.getSnapshot().messagesByConversation[aliceConvs[0]?.conversationId ?? ''] ?? [];
      const bobMsgs = bob.getSnapshot().messagesByConversation[bobConvs[0]?.conversationId ?? ''] ?? [];
      return aliceConvs.length === 1 && bobConvs.length === 1 && aliceMsgs.length === 2 && bobMsgs.length === 2;
    });

    const aliceFinalConv = alice.getSnapshot().conversations[0];
    const bobFinalConv = bob.getSnapshot().conversations[0];
    expect(aliceFinalConv.groupId).toBe(winningGroupId);
    expect(bobFinalConv.groupId).toBe(winningGroupId);

    const aliceBodies = (alice.getSnapshot().messagesByConversation[aliceFinalConv.conversationId] ?? []).map((m) => m.body).sort();
    const bobBodies = (bob.getSnapshot().messagesByConversation[bobFinalConv.conversationId] ?? []).map((m) => m.body).sort();
    expect(aliceBodies).toEqual(['From Alice concurrently', 'From Bob concurrently']);
    expect(bobBodies).toEqual(['From Alice concurrently', 'From Bob concurrently']);

    // Subsequent message from Bob flows over the winning group.
    await bob.sendText(bobFinalConv.conversationId, 'After convergence');
    await waitFor(
      () => (alice.getSnapshot().messagesByConversation[aliceFinalConv.conversationId] ?? []).length === 3,
    );
    expect(
      alice.getSnapshot().messagesByConversation[aliceFinalConv.conversationId].some((m) => m.body === 'After convergence'),
    ).toBe(true);
  });

  describe('a Welcome whose kind the server cannot tell yet', () => {
    /** Bob has an undelivered direct message to Alice; Alice then adds Bob and Carol to a group and writes there. */
    async function setupInvitedWhileLookupFails(opts?: { mailboxRetryMs?: number }) {
      const backend = new InMemoryBackend();
      const aliceWasm = await createRealWasmDevice();
      const bobWasm = await createRealWasmDevice();
      const carolWasm = await createRealWasmDevice();
      backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);

      const lookup: { answer: () => Promise<boolean | undefined> } = { answer: async () => undefined };
      const commits: string[] = [];
      const bobApis = backend.createClientApis('acc-bob', 'dev-bob');
      const bob = new ChatEngine({
        accountId: 'acc-bob',
        deviceId: 'dev-bob',
        getAccessToken: async () => 'jwt-bob',
        ...bobApis,
        messageStore: createMemoryMessageStore(),
        mlsStateStore: createMemoryMlsStateStore(),
        crypto: bobWasm.crypto,
        isGroupConversation: () => lookup.answer(),
        onGroupCommitProcessed: (conversationId) => {
          commits.push(conversationId);
        },
        ...opts,
      });
      enginesToStop.push(bob);
      await bob.start();
      await waitFor(() => bob.getSnapshot().connectionState === 'connected');

      const dm = await bob.startOrGetConversation('acc-alice', 'dev-alice');
      await bob.sendText(dm.conversationId, 'PRIVATE DM TEXT');

      const created = await aliceWasm.run(() => webCrypto.createGroup([bobWasm.keyPackage, carolWasm.keyPackage]));
      const groupId = Array.from(created.groupId, (b) => b.toString(16).padStart(2, '0')).join('');
      const aliceApi = backend.createClientApis('acc-alice', 'dev-alice').messagingApi;
      const inviteBob = () =>
        aliceApi.createConversation('jwt-alice', {
          conversationId: groupId,
          members: [
            { accountId: 'acc-alice', deviceId: 'dev-alice' },
            { accountId: 'acc-bob', deviceId: 'dev-bob' },
            { accountId: 'acc-carol', deviceId: 'dev-carol' },
          ],
          welcomes: [{ envelopeId: 'welcome-bob', recipientDeviceId: 'dev-bob', payload: toBase64(created.welcome!) }],
        });
      const aliceWritesInGroup = async (body: string) => {
        const payload = { type: 'text', messageId: body, body, sentAt: 1, senderAccountId: 'acc-alice' } as const;
        const encrypted = await aliceWasm.crypto.encryptMessage(created.groupId, encodeChatPayload(payload));
        await aliceApi.sendMessageEnvelope('jwt-alice', groupId, {
          envelopeId: `env-${body}`,
          payload: toBase64(encrypted.ciphertext),
          kind: 'application',
        });
      };
      const aliceRotatesKeys = async () => {
        const staged = await aliceWasm.run(async () => {
          const out = await webCrypto.stageSelfUpdate(created.groupId);
          await webCrypto.mergePendingCommit(created.groupId);
          return out;
        });
        await aliceApi.sendMessageEnvelope('jwt-alice', groupId, {
          envelopeId: 'env-commit',
          payload: toBase64(staged.commit),
          kind: 'commit',
        });
      };
      const sentIntoGroupByBob = () =>
        ['dev-alice', 'dev-carol'].flatMap((id) =>
          (backend.mailboxes.get(id) ?? []).filter((e) => e.conversationId === groupId && e.senderDeviceId === 'dev-bob'),
        );
      return { backend, bob, bobApis, dm, groupId, lookup, commits, inviteBob, aliceWritesInGroup, aliceRotatesKeys, sentIntoGroupByBob };
    }

    it.each([
      ['is unknown', async () => undefined],
      ['fails', async () => Promise.reject(new Error('network down'))],
    ])('sends no direct message into the group when the lookup %s, and opens the group in order later', async (_name, answer) => {
      const t = await setupInvitedWhileLookupFails({ mailboxRetryMs: 60_000 });
      t.lookup.answer = answer;
      await t.inviteBob();
      await t.bob.drainMailbox();
      await t.aliceRotatesKeys();
      await t.aliceWritesInGroup('After the key rotation');
      await t.bob.drainMailbox();

      expect(t.sentIntoGroupByBob()).toEqual([]);
      expect(t.bob.getSnapshot().conversations).toMatchObject([{ conversationId: t.dm.conversationId, groupId: t.dm.groupId }]);
      // The Welcome and everything after it wait on the server.
      expect(t.backend.getMailboxCount('dev-bob')).toBe(3);

      t.lookup.answer = async () => true;
      await t.bob.drainMailbox();

      const conversations = t.bob.getSnapshot().conversations;
      expect(conversations).toHaveLength(2);
      expect(conversations.find((c) => c.conversationId === t.groupId)?.kind).toBe('group');
      expect(conversations.find((c) => c.conversationId === t.dm.conversationId)?.groupId).toBe(t.dm.groupId);
      expect(t.commits).toEqual([t.groupId]);
      expect((t.bob.getSnapshot().messagesByConversation[t.groupId] ?? []).map((m) => m.body)).toEqual(['After the key rotation']);
      expect(t.backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('asks again by itself until the server answers, while other chats keep working', async () => {
      const t = await setupInvitedWhileLookupFails({ mailboxRetryMs: 20 });
      let asked = 0;
      t.lookup.answer = async () => {
        asked += 1;
        return asked < 3 ? undefined : true;
      };
      await t.inviteBob();
      await t.bob.sendText(t.dm.conversationId, 'Still works');

      await waitFor(() => t.bob.getSnapshot().conversations.length === 2);
      expect(t.bob.getSnapshot().conversations.find((c) => c.conversationId === t.groupId)?.kind).toBe('group');
      expect(asked).toBe(3);
      expect(t.backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('keeps holding the group when another envelope cannot be opened', async () => {
      const t = await setupInvitedWhileLookupFails({ mailboxRetryMs: 60_000 });
      await t.inviteBob();
      await t.bob.drainMailbox();
      const waiting = t.backend.mailboxes.get('dev-bob')!;
      const broken = { ...waiting[0]!, envelopeId: 'broken', conversationId: t.dm.groupId, kind: 'application' as const, payload: 'AAAA', seq: 0.5 };
      t.backend.mailboxes.set('dev-bob', [broken, ...waiting]);
      await t.bob.drainMailbox();
      await t.aliceRotatesKeys();
      await t.aliceWritesInGroup('After the key rotation');

      t.backend.mailboxes.set('dev-bob', t.backend.mailboxes.get('dev-bob')!.filter((e) => e.envelopeId !== 'broken'));
      t.lookup.answer = async () => true;
      await t.bob.drainMailbox();
      expect(t.commits).toEqual([t.groupId]);
      expect((t.bob.getSnapshot().messagesByConversation[t.groupId] ?? []).map((m) => m.body)).toEqual(['After the key rotation']);
    });

    it('shows new messages of an opened group even when a receipt after its Welcome cannot be sent', async () => {
      const t = await setupInvitedWhileLookupFails({ mailboxRetryMs: 60_000 });
      await t.inviteBob();
      await t.aliceWritesInGroup('Waited');
      await t.bob.drainMailbox();
      expect(t.backend.getMailboxCount('dev-bob')).toBe(2);

      t.lookup.answer = async () => true;
      vi.spyOn(t.bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(new Error('network down'));
      await t.bob.drainMailbox();

      await t.aliceWritesInGroup('Live');
      await waitFor(() => (t.bob.getSnapshot().messagesByConversation[t.groupId] ?? []).some((m) => m.body === 'Live'));
    });

    it('opens a held direct chat as a direct chat with its messages in order once the server answers', async () => {
      const backend = new InMemoryBackend();
      let answer: boolean | undefined;
      const { alice, bob } = await setupPair(backend, { isGroupConversation: async () => answer, mailboxRetryMs: 60_000 });
      await alice.start();
      await bob.start();
      await waitFor(() => bob.getSnapshot().connectionState === 'connected');

      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await alice.sendText(conv.conversationId, 'First');
      await alice.sendText(conv.conversationId, 'Second');
      await bob.drainMailbox();
      expect(bob.getSnapshot().conversations).toEqual([]);
      expect(backend.getMailboxCount('dev-bob')).toBe(3);

      answer = false;
      await bob.drainMailbox();
      expect(bob.getSnapshot().conversations).toHaveLength(1);
      expect(bob.getSnapshot().conversations[0]?.kind).not.toBe('group');
      expect((bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.body)).toEqual(['First', 'Second']);
      expect(backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('stops asking once the engine is stopped', async () => {
      const t = await setupInvitedWhileLookupFails({ mailboxRetryMs: 20 });
      const answer = vi.fn(async () => undefined);
      t.lookup.answer = answer;
      await t.inviteBob();
      await waitFor(() => answer.mock.calls.length > 0);
      t.bob.stop();
      await t.bob.drainMailbox();
      const asked = answer.mock.calls.length;
      await new Promise((r) => setTimeout(r, 150));
      expect(answer).toHaveBeenCalledTimes(asked);
    });
  });

  describe('an offline envelope that cannot be finished', () => {
    /** Bob knows the chat, goes offline, and Alice writes three messages. */
    async function setupOffline(opts?: Parameters<typeof setupPair>[1]) {
      const backend = new InMemoryBackend();
      const pair = await setupPair(backend, { mailboxRetryMs: 60_000, ...opts });
      const { alice, bob } = pair;
      await alice.start();
      await bob.start();
      await waitFor(() => bob.getSnapshot().connectionState === 'connected');
      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await alice.sendText(conv.conversationId, 'Zero');
      await waitFor(
        () =>
          alice.getSnapshot().messagesByConversation[conv.conversationId]?.[0]?.receiptStatus === 'delivered' &&
          backend.getMailboxCount('dev-bob') === 0,
      );
      bob.stop();
      for (const body of ['One', 'Two', 'Three']) await alice.sendText(conv.conversationId, body);
      const shownTo = (engine: ChatEngine) =>
        (engine.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.body);
      const aliceSees = () =>
        (alice.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.receiptStatus);
      return { ...pair, backend, conv, shownTo, aliceSees, send: vi.spyOn(pair.bobApis.messagingApi, 'sendMessageEnvelope') };
    }

    it('shows the messages after it when a receipt cannot be sent, and sends the receipt later by itself', async () => {
      const t = await setupOffline({ mailboxRetryMs: 20 });
      t.send.mockRejectedValueOnce(new Error('network down'));
      await t.bob.start();

      expect(t.shownTo(t.bob)).toEqual(['Zero', 'One', 'Two', 'Three']);
      await waitFor(() => t.backend.getMailboxCount('dev-bob') === 0);
      await waitFor(() => t.aliceSees().every((status) => status === 'delivered'));
      expect(t.bob.getSnapshot().conversations[0]?.unreadCount).toBe(4);
    });

    it('finishes after an app restart without decrypting the saved message again', async () => {
      const t = await setupOffline();
      t.send.mockRejectedValue(new Error('network down'));
      await t.bob.start().catch(() => undefined);
      t.bob.stop();
      expect(t.backend.getMailboxCount('dev-bob')).toBe(3);

      t.send.mockRestore();
      const restarted = await t.restartBob();
      await restarted.start();
      expect(t.shownTo(restarted)).toEqual(['Zero', 'One', 'Two', 'Three']);
      expect(t.backend.getMailboxCount('dev-bob')).toBe(0);
      await waitFor(() => t.aliceSees().every((status) => status === 'delivered'));
    });

    it('leaves an undecryptable envelope on the server and handles the others', async () => {
      const t = await setupOffline();
      const waiting = t.backend.mailboxes.get('dev-bob')!;
      t.backend.mailboxes.set('dev-bob', [{ ...waiting[0]!, envelopeId: 'broken', payload: 'AAAA', seq: 0.5 }, ...waiting]);
      await t.bob.start();

      expect(t.shownTo(t.bob)).toEqual(['Zero', 'One', 'Two', 'Three']);
      expect(t.backend.mailboxes.get('dev-bob')!.map((e) => e.envelopeId)).toEqual(['broken']);
    });

    it('does not wait for a receipt the server refuses for good', async () => {
      const t = await setupOffline();
      t.send.mockRejectedValue(Object.assign(new Error('NOT_A_MEMBER'), { status: 403 }));
      await t.bob.start();

      expect(t.shownTo(t.bob)).toEqual(['Zero', 'One', 'Two', 'Three']);
      expect(t.backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('saves the message before the key that opened it is gone from disk', async () => {
      const t = await setupOffline();
      const savedAtFirstPersist: string[][] = [];
      const save = t.bobMlsStateStore.save.bind(t.bobMlsStateStore);
      t.bobMlsStateStore.save = async (state) => {
        savedAtFirstPersist.push((await t.bobStore.listMessages(t.conv.conversationId)).map((m) => m.body));
        await save(state);
      };
      await t.bob.start();
      expect(savedAtFirstPersist[0]).toEqual(['Zero', 'One']);
    });

    it('saves the MLS state also after an envelope that needs no receipt', async () => {
      const t = await setupOffline();
      await t.bob.start();
      const zero = t.alice.getSnapshot().messagesByConversation[t.conv.conversationId]![0]!;
      await t.alice.markRead(t.conv.conversationId, [zero.messageId]);
      const save = vi.spyOn(t.bobMlsStateStore, 'save');
      await t.bob.drainMailbox();
      await waitFor(() => t.backend.getMailboxCount('dev-bob') === 0);
      expect(save).toHaveBeenCalled();
    });

    it('acknowledges what it has read when the next page cannot be fetched', async () => {
      const t = await setupOffline();
      const api = t.bobApis.messagingApi;
      const fetchAll = api.fetchMailbox.bind(api);
      let calls = 0;
      vi.spyOn(api, 'fetchMailbox').mockImplementation(async (token, opts) => {
        calls += 1;
        if (calls === 2) throw new Error('network down');
        return fetchAll(token, { ...opts, limit: 1 });
      });
      await expect(t.bob.drainMailbox()).rejects.toThrow('network down');
      expect(t.backend.getMailboxCount('dev-bob')).toBe(2);
    });

    it('keeps holding a group whose Welcome is on a page that cannot be fetched', async () => {
      let answer: boolean | undefined = false;
      const t = await setupOffline({ isGroupConversation: async () => answer });
      answer = undefined;
      const api = t.bobApis.messagingApi;
      const [one, ...rest] = t.backend.mailboxes.get('dev-bob')!;
      const welcome = { ...one!, envelopeId: 'welcome', kind: 'welcome' as const, conversationId: 'aa', seq: rest[0]!.seq + 0.5 };
      const following = { ...one!, envelopeId: 'following', conversationId: 'aa', seq: rest[0]!.seq + 0.6 };
      t.backend.mailboxes.set('dev-bob', [one!, rest[0]!, welcome]);
      await t.bob.start();
      await waitFor(() => t.bob.getSnapshot().connectionState === 'connected');
      await t.bob.drainMailbox();
      expect(t.backend.mailboxes.get('dev-bob')!.map((e) => e.envelopeId)).toEqual(['welcome']);

      const fetchMailbox = vi.spyOn(api, 'fetchMailbox');
      fetchMailbox.mockResolvedValueOnce({ envelopes: [one!], hasMore: true }).mockRejectedValueOnce(new Error('network down'));
      await expect(t.bob.drainMailbox()).rejects.toThrow('network down');

      t.backend.mailboxes.get('dev-bob')!.push(following);
      t.backend.activeSockets.get('dev-bob')!.socket.push({ type: 'envelope.deliver', ...following });
      await new Promise((r) => setTimeout(r, 50));
      expect(t.backend.mailboxes.get('dev-bob')!.map((e) => e.envelopeId)).toEqual(['welcome', 'following']);
    });

    /** Alice invites Bob to a group; the returned functions put more of her envelopes into Bob's mailbox. */
    async function setupInvitedToGroup(hooks: Partial<ConstructorParameters<typeof ChatEngine>[0]>) {
      const backend = new InMemoryBackend();
      const aliceWasm = await createRealWasmDevice();
      const bobWasm = await createRealWasmDevice();
      const carolWasm = await createRealWasmDevice();
      const bob = new ChatEngine({
        accountId: 'acc-bob',
        deviceId: 'dev-bob',
        getAccessToken: async () => 'jwt-bob',
        ...backend.createClientApis('acc-bob', 'dev-bob'),
        messageStore: createMemoryMessageStore(),
        mlsStateStore: createMemoryMlsStateStore(),
        crypto: bobWasm.crypto,
        isGroupConversation: async () => true,
        mailboxRetryMs: 60_000,
        ...hooks,
      });
      enginesToStop.push(bob);

      const created = await aliceWasm.run(() => webCrypto.createGroup([bobWasm.keyPackage, carolWasm.keyPackage]));
      const groupId = Array.from(created.groupId, (b) => b.toString(16).padStart(2, '0')).join('');
      const aliceApi = backend.createClientApis('acc-alice', 'dev-alice').messagingApi;
      await aliceApi.createConversation('jwt-alice', {
        conversationId: groupId,
        members: [
          { accountId: 'acc-alice', deviceId: 'dev-alice' },
          { accountId: 'acc-bob', deviceId: 'dev-bob' },
        ],
        welcomes: [{ envelopeId: 'welcome-bob', recipientDeviceId: 'dev-bob', payload: toBase64(created.welcome!) }],
      });
      const send = async (envelopeId: string, payload: Parameters<typeof encodeChatPayload>[0]) => {
        const encrypted = await aliceWasm.crypto.encryptMessage(created.groupId, encodeChatPayload(payload));
        await aliceApi.sendMessageEnvelope('jwt-alice', groupId, { envelopeId, payload: toBase64(encrypted.ciphertext), kind: 'application' });
      };
      const rotateKeys = async (envelopeId: string) => {
        const staged = await aliceWasm.run(async () => {
          const out = await webCrypto.stageSelfUpdate(created.groupId);
          await webCrypto.mergePendingCommit(created.groupId);
          return out;
        });
        await aliceApi.sendMessageEnvelope('jwt-alice', groupId, { envelopeId, payload: toBase64(staged.commit), kind: 'commit' });
      };
      const waiting = () => backend.mailboxes.get('dev-bob')!.map((e) => e.envelopeId);
      const group = () => bob.getSnapshot().conversations.find((c) => c.conversationId === groupId)?.group;
      return { bob, groupId, created, send, rotateKeys, waiting, group };
    }

    it('repeats only the unfinished part of a group change and keeps the newest epoch', async () => {
      const onGroupCommitProcessed = vi.fn(async () => undefined);
      const t = await setupInvitedToGroup({ onGroupCommitProcessed });
      await t.rotateKeys('commit-1');
      await t.rotateKeys('commit-2');
      await t.send('env-after', { type: 'text', messageId: 'after', body: 'After', sentAt: 1, senderAccountId: 'acc-alice' });

      onGroupCommitProcessed.mockRejectedValueOnce(new Error('network down'));
      await t.bob.drainMailbox();
      expect((t.bob.getSnapshot().messagesByConversation[t.groupId] ?? []).map((m) => m.body)).toEqual(['After']);
      expect(t.waiting()).toEqual(['commit-1']);
      const newest = t.created.epoch + 2;
      expect(t.group()?.epoch).toBe(newest);

      await t.bob.drainMailbox();
      expect(onGroupCommitProcessed).toHaveBeenCalledTimes(3);
      expect(t.group()?.epoch).toBe(newest);
      expect(t.waiting()).toEqual([]);
    });

    it('does not undo later group changes when a Welcome is repeated', async () => {
      const onGroupWelcomeReceived = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('network down'));
      const t = await setupInvitedToGroup({ onGroupWelcomeReceived });
      await t.rotateKeys('commit-1');
      await t.bob.drainMailbox();
      expect(t.waiting()).toEqual(['welcome-bob']);
      const epoch = t.group()?.epoch;
      expect(epoch).toBe(t.created.epoch + 1);

      await t.bob.drainMailbox();
      expect(onGroupWelcomeReceived).toHaveBeenCalledTimes(2);
      expect(t.group()?.epoch).toBe(epoch);
      expect(t.waiting()).toEqual([]);
    });

    it('repeats the group refresh that a group event asked for', async () => {
      const onGroupSystemEventReceived = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('network down'));
      const t = await setupInvitedToGroup({ onGroupSystemEventReceived });
      const systemEvent = { kind: 'metadata_updated', actorAccountId: 'acc-alice', newTitle: 'New title' } as const;
      await t.send('env-event', { type: 'group_system', messageId: 'event', sentAt: 1, senderAccountId: 'acc-alice', systemEvent });
      await t.bob.drainMailbox();
      expect(t.waiting()).toEqual(['env-event']);
      await t.bob.drainMailbox();
      expect(onGroupSystemEventReceived).toHaveBeenCalledTimes(2);
      expect(t.waiting()).toEqual([]);
    });

    it('goes on with the other re-sends when the server refuses one for good', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobApis } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      await alice.startOrGetConversation('acc-bob', 'dev-bob');
      const bobConv = await bob.startOrGetConversation('acc-alice', 'dev-alice');
      await bob.sendText(bobConv.conversationId, 'From Bob 1');
      await bob.sendText(bobConv.conversationId, 'From Bob 2');
      backend.mailboxes.set('dev-alice', []);
      vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(Object.assign(new Error('REFUSED'), { status: 413 }));
      await bob.drainMailbox();
      expect(backend.getMailboxCount('dev-bob')).toBe(0);
      await alice.drainMailbox();
      expect(Object.values(alice.getSnapshot().messagesByConversation).flat().map((m) => m.body)).toEqual(['From Bob 2']);
    });

    it('re-sends the remaining messages when merging two chats is interrupted', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobApis } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const aliceConv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      const bobConv = await bob.startOrGetConversation('acc-alice', 'dev-alice');
      await alice.sendText(aliceConv.conversationId, 'From Alice');
      await bob.sendText(bobConv.conversationId, 'From Bob 1');
      await bob.sendText(bobConv.conversationId, 'From Bob 2');

      vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(new Error('network down'));
      await bob.drainMailbox();
      const bodies = (engine: ChatEngine) =>
        Object.values(engine.getSnapshot().messagesByConversation).flat().map((m) => m.body).sort();
      expect(bodies(bob)).toEqual(['From Alice', 'From Bob 1', 'From Bob 2']);

      await bob.drainMailbox();
      await alice.drainMailbox();
      expect(bodies(alice)).toEqual(['From Alice', 'From Bob 1', 'From Bob 2']);
      await bob.drainMailbox();
      expect(backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('opens no second chat when a Welcome is left half-finished', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobMlsStateStore } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const aliceConv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await bob.startOrGetConversation('acc-alice', 'dev-alice');
      await alice.sendText(aliceConv.conversationId, 'From Alice');

      vi.spyOn(bobMlsStateStore, 'save').mockRejectedValueOnce(new Error('disk is busy'));
      await bob.drainMailbox();
      expect(backend.getMailboxCount('dev-bob')).toBe(2);
      await bob.drainMailbox();
      expect(bob.getSnapshot().conversations).toHaveLength(1);
      expect(Object.values(bob.getSnapshot().messagesByConversation).flat().map((m) => m.body)).toEqual(['From Alice']);
      expect(backend.getMailboxCount('dev-bob')).toBe(0);
    });

    it('sends the receipt after a restart for a message of the group that lost a concurrent start', async () => {
      const backend = new InMemoryBackend();
      // The lower account id wins, so Bob keeps his group and Alice's message comes through the losing one.
      const bobAccountId = 'acc-a-bob';
      const { alice, bob, aliceStore, bobApis, restartBob } = await setupPair(backend, { mailboxRetryMs: 60_000, bobAccountId });
      const aliceConv = await alice.startOrGetConversation(bobAccountId, 'dev-bob');
      const bobConv = await bob.startOrGetConversation('acc-alice', 'dev-alice');
      await alice.sendText(aliceConv.conversationId, 'From Alice');
      vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(new Error('network down'));
      await bob.drainMailbox();
      expect(bob.getSnapshot().conversations).toMatchObject([{ groupId: bobConv.groupId }]);
      expect(backend.getMailboxCount('dev-bob')).toBe(1);

      const restarted = await restartBob();
      await restarted.start();
      expect(backend.getMailboxCount('dev-bob')).toBe(0);
      await alice.drainMailbox();
      expect((await aliceStore.listMessages(aliceConv.conversationId)).map((m) => m.receiptStatus)).toEqual(['delivered']);
    });

    it('finishes a message kept until its Welcome after a restart', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobApis, restartBob } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await alice.sendText(conv.conversationId, 'First');
      const [welcome, message] = backend.mailboxes.get('dev-bob')!;
      backend.mailboxes.set('dev-bob', [message!]);
      await bob.drainMailbox();
      backend.mailboxes.set('dev-bob', [welcome!]);
      vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(new Error('network down'));
      await bob.drainMailbox();

      const restarted = await restartBob();
      await restarted.start();
      await alice.drainMailbox();
      expect(alice.getSnapshot().messagesByConversation[conv.conversationId]?.[0]?.receiptStatus).toBe('delivered');
    });

    it('keeps the messages of a known group that is not joined yet when it reads them after a start', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobStore } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await alice.sendText(conv.conversationId, 'Early');
      const [welcome, message] = backend.mailboxes.get('dev-bob')!;
      await bobStore.bufferPreWelcome(conv.groupId, {
        envelopeId: message!.envelopeId,
        groupId: conv.groupId,
        ciphertext: fromBase64(message!.payload),
        receivedAt: 1,
      });
      await bobStore.upsertConversation({ ...conv, peerAccountId: 'acc-alice', peerDeviceId: 'dev-alice' });
      backend.mailboxes.set('dev-bob', []);
      await bob.start();

      backend.mailboxes.set('dev-bob', [welcome!]);
      await bob.drainMailbox();
      expect((bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.body)).toEqual(['Early']);
    });

    it('keeps the messages before their Welcome when the app dies while a request hangs', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobStore, bobApis, restartBob } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      for (const body of ['First', 'Second', 'Third']) await alice.sendText(conv.conversationId, body);
      const [welcome, ...messages] = backend.mailboxes.get('dev-bob')!;
      backend.mailboxes.set('dev-bob', messages);
      await bob.drainMailbox();
      backend.mailboxes.set('dev-bob', [welcome!]);
      const send = vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockImplementation(() => new Promise(() => undefined));
      void bob.drainMailbox();
      await waitFor(() => send.mock.calls.length === 1);
      send.mockRestore();

      const restarted = await restartBob();
      await restarted.start();
      expect((await bobStore.listMessages(conv.conversationId)).map((m) => m.body)).toEqual(['First', 'Second', 'Third']);
      await alice.drainMailbox();
      const statuses = (alice.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.receiptStatus);
      expect(statuses).toEqual(['delivered', 'delivered', 'delivered']);
    });

    it('does not lose messages kept until their Welcome when one of them cannot be finished', async () => {
      const backend = new InMemoryBackend();
      const { alice, bob, bobApis } = await setupPair(backend, { mailboxRetryMs: 60_000 });
      const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
      await alice.sendText(conv.conversationId, 'First');
      await alice.sendText(conv.conversationId, 'Second');
      const [welcome, ...messages] = backend.mailboxes.get('dev-bob')!;
      backend.mailboxes.set('dev-bob', messages);
      await bob.drainMailbox();
      expect(backend.getMailboxCount('dev-bob')).toBe(0);

      backend.mailboxes.set('dev-bob', [welcome!]);
      vi.spyOn(bobApis.messagingApi, 'sendMessageEnvelope').mockRejectedValueOnce(new Error('network down'));
      await bob.drainMailbox();
      expect((bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.body)).toEqual(['First', 'Second']);
      expect(backend.getMailboxCount('dev-bob')).toBe(0);

      await bob.drainMailbox();
      await alice.drainMailbox();
      const statuses = (alice.getSnapshot().messagesByConversation[conv.conversationId] ?? []).map((m) => m.receiptStatus);
      expect(statuses).toEqual(['delivered', 'delivered']);
    });
  });

  it('buffers an application message arriving before its Welcome and decrypts it immediately once Welcome arrives', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob } = await setupPair(backend);

    backend.pausePushForDevices.add('dev-bob');
    await alice.start();
    await bob.start();

    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await alice.sendText(conv.conversationId, 'Arrived before Welcome!');

    // Reorder Bob's Mailbox so the application message arrives BEFORE the Welcome!
    const bobQueue = backend.mailboxes.get('dev-bob') ?? [];
    expect(bobQueue).toHaveLength(2);
    const welcomeEnv = bobQueue.find((e) => e.kind === 'welcome')!;
    const appEnv = bobQueue.find((e) => e.kind === 'application')!;
    backend.mailboxes.set('dev-bob', [{ ...appEnv, seq: 100 }]);

    // Bob drains ONLY the application message -> buffered in MessageStore.bufferPreWelcome.
    await bob.drainMailbox();
    expect(bob.getSnapshot().conversations).toHaveLength(0);

    // Now Welcome arrives -> Bob joins group, drains pre-Welcome buffer, and decrypts immediately!
    backend.mailboxes.set('dev-bob', [{ ...welcomeEnv, seq: 101 }]);
    await bob.drainMailbox();

    const bobMsgs = bob.getSnapshot().messagesByConversation[conv.conversationId] ?? [];
    expect(bobMsgs).toHaveLength(1);
    expect(bobMsgs[0].body).toBe('Arrived before Welcome!');
  });

  it('delivers ephemeral E2EE typing over RealtimeClient, auto-clears after TTL, and never writes to Mailbox', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob } = await setupPair(backend, { typingTtlMs: 80 });

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );

    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => bob.getSnapshot().conversations.length === 1 && backend.getMailboxCount('dev-bob') === 0);

    const sent = await alice.sendTyping(conv.conversationId);
    expect(sent).toBe(true);

    await waitFor(() => bob.getSnapshot().typingByConversation[conv.conversationId] === true);
    expect(backend.getMailboxCount('dev-bob')).toBe(0);

    // Auto-clears after TTL
    await waitFor(() => bob.getSnapshot().typingByConversation[conv.conversationId] === false, 500);
  });

  it('runs OPRF contact discovery and presence subscriptions via ChatEngine', async () => {
    const backend = new InMemoryBackend();
    await backend.registerContact('+380501234567', 'acc-bob', ['dev-bob']);
    const { alice, bob } = await setupPair(backend);

    const listener = vi.fn();
    const unsubscribe = alice.subscribe(listener);

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );

    const contacts = await alice.discoverContacts(['+380501234567', '+380939998877']);
    expect(contacts).toEqual([{ phone: '+380501234567', accountId: 'acc-bob', deviceIds: ['dev-bob'] }]);

    alice.subscribePresence(['acc-bob']);
    await waitFor(() => alice.getSnapshot().presenceByAccount['acc-bob']?.status === 'online');
    expect(listener).toHaveBeenCalled();

    unsubscribe();
  });

  it('auto-downloads incoming images <= 5 MiB without blocking concurrent text sends', async () => {
    const backend = new InMemoryBackend();
    const mediaHarness = backend.createMediaHarness();
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const aliceCache = createMemoryMediaCache();
    const bobCache = createMemoryMediaCache();
    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...backend.createClientApis('acc-alice', 'dev-alice'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-alice'),
      mediaCache: aliceCache,
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
    });
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-bob'),
      mediaCache: bobCache,
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: bobWasm.crypto,
    });
    enginesToStop.push(alice, bob);

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );

    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => bob.getSnapshot().conversations.length === 1);

    // Pause S3 PUT behind a gate to prove sendText is NOT head-of-line blocked by an in-flight media upload!
    let releasePut!: () => void;
    mediaHarness.setPutDelayGate(new Promise<void>((resolve) => {
      releasePut = resolve;
    }));

    const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]);
    const mediaSendPromise = alice.sendMedia(conv.conversationId, {
      mediaKind: 'image',
      bytes: imageBytes,
      mimeType: 'image/png',
      fileName: 'photo.png',
      caption: 'Look!',
    });

    // While media upload is blocked on S3 PUT, sendText MUST complete immediately and reach Bob.
    const textMsg = await alice.sendText(conv.conversationId, 'Non-blocking text while uploading');
    expect(textMsg.receiptStatus).toBe('sent');
    await waitFor(() =>
      (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).some(
        (m) => m.body === 'Non-blocking text while uploading',
      ),
    );

    // Release S3 PUT -> media upload completes, MLS pointer arrives, Bob auto-downloads into MediaCache!
    releasePut();
    const sentMedia = await mediaSendPromise;
    expect(sentMedia.media?.transferState).toBe('ready');

    await waitFor(() => {
      const bobMsgs = bob.getSnapshot().messagesByConversation[conv.conversationId] ?? [];
      return bobMsgs.some((m) => m.messageId === sentMedia.messageId && m.media?.transferState === 'ready');
    });

    const cachedOnBob = await bob.getCachedMedia(sentMedia.media!.blobId);
    expect(cachedOnBob).toEqual({ mimeType: 'image/png', bytes: imageBytes });
  });

  it('resumes interrupted multipart upload via retryMediaUpload and tap-downloads on receiver', async () => {
    const backend = new InMemoryBackend();
    const mediaHarness = backend.createMediaHarness({
      multipartThresholdBytes: 64 * 1024,
      partSizeBytes: 64 * 1024,
    });
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...backend.createClientApis('acc-alice', 'dev-alice'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-alice'),
      mediaCache: createMemoryMediaCache(),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
    });
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-bob'),
      mediaCache: createMemoryMediaCache(),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: bobWasm.crypto,
    });
    enginesToStop.push(alice, bob);

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );
    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => bob.getSnapshot().conversations.length === 1);

    const fileBytes = new Uint8Array(150 * 1024);
    for (let i = 0; i < fileBytes.length; i += 1) fileBytes[i] = (i * 7) & 0xff;

    mediaHarness.setFailPart2Once(true);
    await expect(
      alice.sendMedia(conv.conversationId, {
        mediaKind: 'file',
        bytes: fileBytes,
        mimeType: 'application/octet-stream',
        fileName: 'archive.bin',
      }),
    ).rejects.toThrow('simulated multipart part 2 drop');

    const failedMsg = (alice.getSnapshot().messagesByConversation[conv.conversationId] ?? [])[0];
    expect(failedMsg.media?.transferState).toBe('failed');

    // Retry resumes from part 2 (skips already-uploaded part 1) and sends MLS pointer.
    await alice.retryMediaUpload(failedMsg.messageId);
    const lastPartRequest = mediaHarness.requestedPartUrls[mediaHarness.requestedPartUrls.length - 1];
    expect(lastPartRequest.partNumbers).toEqual([2, 3]);

    // Bob receives generic file in pending_download (NOT auto-downloaded).
    await waitFor(() => (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).length === 1);
    const bobMsg = bob.getSnapshot().messagesByConversation[conv.conversationId][0];
    expect(bobMsg.media?.transferState).toBe('pending_download');
    expect(await bob.getCachedMedia(bobMsg.media!.blobId)).toBeNull();

    // Tap-to-download decrypts, verifies SHA-256, and caches in Bob's MediaCache.
    await bob.downloadMedia(bobMsg.messageId);
    expect(bob.getSnapshot().messagesByConversation[conv.conversationId][0].media?.transferState).toBe('ready');
    const cached = await bob.getCachedMedia(bobMsg.media!.blobId);
    expect(cached?.bytes).toEqual(fileBytes);
  });

  it('rejects tampered ciphertext on downloadMedia with MediaIntegrityError and writes zero bytes to MediaCache', async () => {
    const backend = new InMemoryBackend();
    const mediaHarness = backend.createMediaHarness();
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const bobCache = createMemoryMediaCache();
    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...backend.createClientApis('acc-alice', 'dev-alice'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-alice'),
      mediaCache: createMemoryMediaCache(),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
    });
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-bob'),
      mediaCache: bobCache,
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: bobWasm.crypto,
    });
    enginesToStop.push(alice, bob);

    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );
    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => bob.getSnapshot().conversations.length === 1);

    const sent = await alice.sendMedia(conv.conversationId, {
      mediaKind: 'video',
      bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      mimeType: 'video/mp4',
      fileName: 'clip.mp4',
    });

    await waitFor(() => (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).length === 1);
    const bobMsg = bob.getSnapshot().messagesByConversation[conv.conversationId][0];
    expect(bobMsg.media?.transferState).toBe('pending_download');

    mediaHarness.setTamperNextDownload(true);
    await expect(bob.downloadMedia(bobMsg.messageId)).rejects.toBeInstanceOf(MediaIntegrityError);
    expect(bob.getSnapshot().messagesByConversation[conv.conversationId][0].media?.transferState).toBe('failed');
    expect(await bobCache.has(sent.media!.blobId)).toBe(false);
  });

  it('uses canonical conv.groupId for mediaApi.initUpload after concurrent-start reconciliation', async () => {
    const backend = new InMemoryBackend();
    const mediaHarness = backend.createMediaHarness();
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...backend.createClientApis('acc-alice', 'dev-alice'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-alice'),
      mediaCache: createMemoryMediaCache(),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
    });
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      mediaApi: mediaHarness.createMediaApiForDevice('dev-bob'),
      mediaCache: createMemoryMediaCache(),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: bobWasm.crypto,
    });
    enginesToStop.push(alice, bob);

    backend.pausePushForDevices.add('dev-alice');
    backend.pausePushForDevices.add('dev-bob');
    await alice.start();
    await bob.start();

    const aliceConv = await alice.startOrGetConversation('acc-bob', 'dev-bob');
    const bobConv = await bob.startOrGetConversation('acc-alice', 'dev-alice');
    await alice.drainMailbox();
    await bob.drainMailbox();

    // Bob's local conversationId stayed bobConv.conversationId, while canonical groupId switched to aliceConv.groupId!
    const bobAfter = bob.getSnapshot().conversations[0];
    expect(bobAfter.conversationId).toBe(bobConv.conversationId);
    expect(bobAfter.groupId).toBe(aliceConv.groupId);

    await bob.sendMedia(bobAfter.conversationId, {
      mediaKind: 'file',
      bytes: new Uint8Array([42, 43, 44]),
      mimeType: 'text/plain',
      fileName: 'reconciled.txt',
    });
    expect(mediaHarness.initConversationIds[mediaHarness.initConversationIds.length - 1]).toBe(aliceConv.groupId);
  });

  it('sends, decrypts, persists, and deduplicates E2EE call_event payloads by callId', async () => {
    const backend = new InMemoryBackend();
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);

    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...backend.createClientApis('acc-alice', 'dev-alice'),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: aliceWasm.crypto,
    });
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      messageStore: createMemoryMessageStore(),
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: bobWasm.crypto,
    });
    enginesToStop.push(alice, bob);

    await alice.start();
    await bob.start();
    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');

    const first = await alice.sendCallEvent(conv.conversationId, {
      callId: 'call-dedup-1',
      callType: 'video',
      outcome: 'completed',
      durationMs: 42_000,
    });
    // Sending the same callId a second time must deduplicate without creating a second row.
    const dup = await alice.sendCallEvent(conv.conversationId, {
      callId: 'call-dedup-1',
      callType: 'video',
      outcome: 'completed',
      durationMs: 42_000,
    });
    expect(dup.messageId).toBe(first.messageId);
    expect(alice.getSnapshot().messagesByConversation[conv.conversationId]).toHaveLength(1);

    await waitFor(() => (bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).length === 1);
    const bobMsgs = bob.getSnapshot().messagesByConversation[conv.conversationId];
    expect(bobMsgs).toHaveLength(1);
    expect(bobMsgs[0].callEvent).toEqual({
      callId: 'call-dedup-1',
      callType: 'video',
      outcome: 'completed',
      durationMs: 42_000,
    });
  });

  it('processes incoming group commit envelopes, marks removedSelf=true, blocks sends, and invokes onGroupCommitProcessed', async () => {
    const backend = new InMemoryBackend();
    const bobStore = createMemoryMessageStore();
    const onGroupCommitProcessed = vi.fn();

    const groupConvId = 'aabbccdd';
    await bobStore.upsertConversation({
      conversationId: groupConvId,
      groupId: groupConvId,
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 1000,
      unreadCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
      group: {
        title: 'Weekend Trip',
        metaVersion: 1,
        epoch: 1,
        myRole: 'MEMBER',
        removed: false,
        members: [
          { accountId: 'acc-alice', role: 'ADMIN', joinedAtMs: 1000, devices: [{ deviceId: 'dev-alice', identityPublicKeyBase64: 'AQ==' }] },
          { accountId: 'acc-bob', role: 'MEMBER', joinedAtMs: 1000, devices: [{ deviceId: 'dev-bob', identityPublicKeyBase64: 'Ag==' }] },
        ],
      },
    });

    const fakeCrypto: ChatCrypto = {
      createConversation: vi.fn(),
      joinFromWelcome: vi.fn(),
      encryptMessage: vi.fn(),
      decryptMessage: vi.fn(),
      processCommit: vi.fn(async () => ({
        epoch: 2,
        removedSelf: true,
        addedLeafIndices: [],
        removedLeafIndices: [1],
      })),
      exportDeviceState: vi.fn(async () => new Uint8Array([1])),
      oprfBlind: vi.fn(),
      oprfFinalize: vi.fn(),
    };

    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      messageStore: bobStore,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: fakeCrypto,
      onGroupCommitProcessed,
    });
    enginesToStop.push(bob);

    backend.mailboxes.set('dev-bob', [
      {
        seq: 1,
        envelopeId: 'env-commit-remove',
        conversationId: groupConvId,
        senderDeviceId: 'dev-alice',
        kind: 'commit',
        payload: toBase64(new Uint8Array([9, 8, 7])),
        createdAtMs: 2000,
        expiresAtMs: 9999999999999,
      },
    ]);

    await bob.start();

    expect(fakeCrypto.processCommit).toHaveBeenCalledTimes(1);
    expect(onGroupCommitProcessed).toHaveBeenCalledWith(groupConvId, {
      epoch: 2,
      removedSelf: true,
      addedLeafIndices: [],
      removedLeafIndices: [1],
    });
    const updated = bob.getSnapshot().conversations.find((c) => c.conversationId === groupConvId);
    expect(updated?.group?.epoch).toBe(2);
    expect(updated?.group?.removed).toBe(true);
    await expect(bob.sendText(groupConvId, 'Should be blocked')).rejects.toThrow(/removed/i);
  });

  it('distinguishes group Welcomes from 1:1 Welcomes without running reconcileConcurrentStart on existing 1:1 DMs', async () => {
    const backend = new InMemoryBackend();
    const bobStore = createMemoryMessageStore();
    const onGroupWelcomeReceived = vi.fn();

    // Bob already has a 1:1 DM with Alice
    await bobStore.upsertConversation({
      conversationId: '11223344',
      groupId: '11223344',
      kind: 'dm',
      peerAccountId: 'acc-alice',
      peerDeviceId: 'dev-alice',
      lastMessageAt: 1000,
      unreadCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
    });

    const fakeCrypto: ChatCrypto = {
      createConversation: vi.fn(),
      joinFromWelcome: vi.fn(async () => ({
        groupId: Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
        epoch: 1,
      })),
      listGroupMembers: vi.fn(async () => [
        { leafIndex: 0, identityPublicKey: new Uint8Array(32).fill(1) },
        { leafIndex: 1, identityPublicKey: new Uint8Array(32).fill(2) },
        { leafIndex: 2, identityPublicKey: new Uint8Array(32).fill(3) },
      ]),
      encryptMessage: vi.fn(),
      decryptMessage: vi.fn(),
      exportDeviceState: vi.fn(async () => new Uint8Array([1])),
      oprfBlind: vi.fn(),
      oprfFinalize: vi.fn(),
    };

    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      messageStore: bobStore,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: fakeCrypto,
      onGroupWelcomeReceived,
    });
    enginesToStop.push(bob);

    backend.mailboxes.set('dev-bob', [
      {
        seq: 1,
        envelopeId: 'env-grp-welcome',
        conversationId: 'deadbeef',
        senderDeviceId: 'dev-alice',
        kind: 'welcome',
        payload: toBase64(new Uint8Array([1, 2, 3])),
        createdAtMs: 2000,
        expiresAtMs: 9999999999999,
      },
    ]);

    await bob.start();

    const convs = bob.getSnapshot().conversations;
    expect(convs).toHaveLength(2);
    expect(convs.find((c) => c.conversationId === '11223344')?.groupId).toBe('11223344');
    const grp = convs.find((c) => c.conversationId === 'deadbeef');
    expect(grp?.kind).toBe('group');
    expect(onGroupWelcomeReceived).toHaveBeenCalledWith('deadbeef');
  });

  it('handles group_meta_key and group_system payloads, tracks per-sender typing, and enforces >32 receipt and >64 typing scale caps', async () => {
    const backend = new InMemoryBackend();
    const bobStore = createMemoryMessageStore();
    const onGroupMetaKeyReceived = vi.fn();

    const groupConvId = 'cafebabe';
    const largeMembers = Array.from({ length: 33 }, (_, i) => ({
      accountId: i === 0 ? 'acc-bob' : `acc-m-${i}`,
      role: (i === 1 ? 'ADMIN' : 'MEMBER') as 'ADMIN' | 'MEMBER',
      joinedAtMs: 1000,
      devices: [
        { deviceId: i === 0 ? 'dev-bob' : `dev-m-${i}-a`, identityPublicKeyBase64: 'AQ==' },
        { deviceId: `dev-m-${i}-b`, identityPublicKeyBase64: 'Ag==' },
      ],
    })); // 33 accounts (> 32 receipts cap) and 66 devices (> 64 typing cap)

    await bobStore.upsertConversation({
      conversationId: groupConvId,
      groupId: groupConvId,
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 1000,
      unreadCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
      group: {
        title: 'Big Group',
        metaVersion: 1,
        epoch: 1,
        myRole: 'MEMBER',
        removed: false,
        members: largeMembers,
      },
    });

    const encryptMessage = vi.fn(async (_gid: Uint8Array, plain: Uint8Array) => ({
      ciphertext: plain,
      epoch: 1,
    }));
    const decryptMessage = vi.fn(async (_gid: Uint8Array, ct: Uint8Array) => ({
      plaintext: ct,
      senderLeafIndex: 1,
      epoch: 1,
    }));

    const fakeCrypto: ChatCrypto = {
      createConversation: vi.fn(),
      joinFromWelcome: vi.fn(),
      encryptMessage,
      decryptMessage,
      exportDeviceState: vi.fn(async () => new Uint8Array([1])),
      oprfBlind: vi.fn(),
      oprfFinalize: vi.fn(),
    };

    const apis = backend.createClientApis('acc-bob', 'dev-bob');
    const sendEnvelopeSpy = vi.spyOn(apis.messagingApi, 'sendMessageEnvelope');

    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...apis,
      messageStore: bobStore,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: fakeCrypto,
      onGroupMetaKeyReceived,
      typingTtlMs: 200,
    });
    enginesToStop.push(bob);

    const enc = new TextEncoder();
    const metaKeyHex = 'ef'.repeat(32);
    backend.mailboxes.set('dev-bob', [
      {
        seq: 1,
        envelopeId: 'env-mk-1',
        conversationId: groupConvId,
        senderDeviceId: 'dev-m-1-a',
        kind: 'application',
        payload: toBase64(
          enc.encode(JSON.stringify({ type: 'group_meta_key', groupMetaKeyHex: metaKeyHex, metaVersion: 2 })),
        ),
        createdAtMs: 2000,
        expiresAtMs: 9999999999999,
      },
      {
        seq: 2,
        envelopeId: 'env-sys-1',
        conversationId: groupConvId,
        senderDeviceId: 'dev-m-1-a',
        kind: 'application',
        payload: toBase64(
          enc.encode(
            JSON.stringify({
              type: 'group_system',
              messageId: 'msg-sys-1',
              sentAt: 2001,
              senderAccountId: 'acc-m-1',
              systemEvent: { kind: 'metadata_updated', actorAccountId: 'acc-m-1', newTitle: 'Renamed' },
            }),
          ),
        ),
        createdAtMs: 2001,
        expiresAtMs: 9999999999999,
      },
      {
        seq: 3,
        envelopeId: 'env-txt-1',
        conversationId: groupConvId,
        senderDeviceId: 'dev-m-1-a',
        kind: 'application',
        payload: toBase64(
          enc.encode(
            JSON.stringify({
              type: 'text',
              messageId: 'msg-txt-1',
              body: 'Hello all 33',
              sentAt: 2002,
              senderAccountId: 'acc-m-1',
            }),
          ),
        ),
        createdAtMs: 2002,
        expiresAtMs: 9999999999999,
      },
    ]);

    await bob.start();

    // 1. group_meta_key stored and callback invoked
    expect(onGroupMetaKeyReceived).toHaveBeenCalledWith(groupConvId, metaKeyHex, 2);
    expect(bob.getSnapshot().conversations[0].group?.groupMetaKeyHex).toBe(metaKeyHex);

    // 2. group_system persisted as StoredMessage with systemEvent
    const msgs = bob.getSnapshot().messagesByConversation[groupConvId] ?? [];
    expect(msgs.find((m) => m.messageId === 'msg-sys-1')?.systemEvent).toEqual({
      kind: 'metadata_updated',
      actorAccountId: 'acc-m-1',
      newTitle: 'Renamed',
    });

    // 3. Receipts suppressed for > 32 Accounts (neither delivered on incoming text nor read on markRead)
    await bob.markRead(groupConvId, ['msg-txt-1']);
    expect(sendEnvelopeSpy).not.toHaveBeenCalled();

    // 4. Typing suppressed for > 64 Devices
    expect(await bob.sendTyping(groupConvId, 'typing')).toBe(false);

    // 5. Per-sender typing tracking for multiple concurrent senders
    backend.mailboxes.set('dev-bob', [
      {
        seq: 4,
        envelopeId: 'env-typ-1',
        conversationId: groupConvId,
        senderDeviceId: 'dev-m-1-a',
        kind: 'application',
        payload: toBase64(enc.encode(JSON.stringify({ type: 'typing', state: 'typing' }))),
        createdAtMs: 2010,
        expiresAtMs: 9999999999999,
      },
      {
        seq: 5,
        envelopeId: 'env-typ-2',
        conversationId: groupConvId,
        senderDeviceId: 'dev-m-2-a',
        kind: 'application',
        payload: toBase64(enc.encode(JSON.stringify({ type: 'typing', state: 'typing' }))),
        createdAtMs: 2011,
        expiresAtMs: 9999999999999,
      },
    ]);
    await bob.drainMailbox();
    expect(bob.getSnapshot().typingByConversation[groupConvId]).toBe(true);
    expect(Object.keys(bob.getSnapshot().typingSendersByConversation?.[groupConvId] ?? {}).sort()).toEqual([
      'acc-m-1',
      'acc-m-2',
    ]);
  });

  it('reloads group metadata in-place after onGroupMetaKeyReceived and onGroupSystemEventReceived so subsequent drained envelopes do not clobber decrypted title', async () => {
    const backend = new InMemoryBackend();
    const bobStore = createMemoryMessageStore();
    const groupConvId = 'cc'.repeat(16);
    const metaKeyHex = 'dd'.repeat(32);

    backend.conversations.set(groupConvId, {
      epoch: 1,
      members: [
        { deviceId: 'dev-bob', accountId: 'acc-bob' },
        { deviceId: 'dev-alice', accountId: 'acc-alice' },
      ],
    });

    await bobStore.upsertConversation({
      conversationId: groupConvId,
      groupId: groupConvId,
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 1000,
      unreadCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
      group: {
        title: '',
        metaVersion: 0,
        epoch: 1,
        myRole: 'MEMBER',
        removed: false,
        members: [],
      },
    });

    const onGroupSystemEventReceived = vi.fn(async (convId: string) => {
      const stored = await bobStore.getConversation(convId);
      if (stored?.group) {
        await bobStore.upsertConversation({
          ...stored,
          group: { ...stored.group, title: 'After Rename' },
        });
      }
    });

    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      messageStore: bobStore,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: {
        exportDeviceState: async () => new Uint8Array(0),
        importDeviceState: async () => undefined,
        createConversation: async () => {
          throw new Error('unused');
        },
        joinFromWelcome: async () => {
          throw new Error('unused');
        },
        encryptMessage: async (_gid, plaintext) => ({ ciphertext: plaintext, epoch: 1 }),
        decryptMessage: async (_gid, ciphertext) => ({ plaintext: ciphertext, senderLeafIndex: 0, epoch: 1 }),
        oprfBlind: async () => {
          throw new Error('unused');
        },
        oprfFinalize: async () => {
          throw new Error('unused');
        },
      },
      onGroupMetaKeyReceived: async (convId) => {
        const stored = await bobStore.getConversation(convId);
        if (stored?.group) {
          await bobStore.upsertConversation({
            ...stored,
            group: { ...stored.group, title: 'Weekend Trip' },
          });
        }
      },
      onGroupSystemEventReceived,
    });
    enginesToStop.push(bob);

    const enc = new TextEncoder();
    backend.mailboxes.set('dev-bob', [
      {
        seq: 1,
        envelopeId: 'env-mk-reload',
        conversationId: groupConvId,
        senderDeviceId: 'dev-alice',
        kind: 'application',
        payload: toBase64(enc.encode(JSON.stringify({ type: 'group_meta_key', groupMetaKeyHex: metaKeyHex, metaVersion: 1 }))),
        createdAtMs: 2000,
        expiresAtMs: 9999999999999,
      },
      {
        seq: 2,
        envelopeId: 'env-txt-reload',
        conversationId: groupConvId,
        senderDeviceId: 'dev-alice',
        kind: 'application',
        payload: toBase64(
          enc.encode(JSON.stringify({ type: 'text', messageId: 'msg-1', body: 'Hi group', sentAt: 2001, senderAccountId: 'acc-alice' })),
        ),
        createdAtMs: 2001,
        expiresAtMs: 9999999999999,
      },
    ]);

    await bob.start();
    expect(bob.getSnapshot().conversations[0].group?.title).toBe('Weekend Trip');

    backend.mailboxes.set('dev-bob', [
      {
        seq: 3,
        envelopeId: 'env-sys-rename',
        conversationId: groupConvId,
        senderDeviceId: 'dev-alice',
        kind: 'application',
        payload: toBase64(
          enc.encode(
            JSON.stringify({
              type: 'group_system',
              messageId: 'msg-sys-rename',
              sentAt: 2002,
              senderAccountId: 'acc-alice',
              systemEvent: { kind: 'metadata_updated', actorAccountId: 'acc-alice', newTitle: 'After Rename' },
            }),
          ),
        ),
        createdAtMs: 2002,
        expiresAtMs: 9999999999999,
      },
    ]);

    await bob.drainMailbox();
    expect(onGroupSystemEventReceived).toHaveBeenCalledTimes(1);
    expect(bob.getSnapshot().conversations[0].group?.title).toBe('After Rename');
  });
});

describe('ChatEngine profile names (receive side)', () => {
  const enginesToStop: ChatEngine[] = [];
  afterEach(() => {
    while (enginesToStop.length > 0) enginesToStop.pop()?.stop();
  });

  const GROUP = 'cafebabe';
  const encText = new TextEncoder();

  /** Bob's engine with a pass-through crypto, so tests inject exact plaintext payloads from Alice's device. */
  async function setupBob(store = createMemoryMessageStore()) {
    const backend = new InMemoryBackend();
    backend.conversations.set(GROUP, {
      members: [
        { accountId: 'acc-alice', deviceId: 'dev-alice' },
        { accountId: 'acc-bob', deviceId: 'dev-bob' },
      ],
      epoch: 0,
    });
    const fakeCrypto: ChatCrypto = {
      createConversation: vi.fn(),
      joinFromWelcome: vi.fn(),
      encryptMessage: vi.fn(async (_gid: Uint8Array, plain: Uint8Array) => ({ ciphertext: plain, epoch: 1 })),
      decryptMessage: vi.fn(async (_gid: Uint8Array, ct: Uint8Array) => ({
        plaintext: ct,
        senderLeafIndex: 1,
        epoch: 1,
      })),
      exportDeviceState: vi.fn(async () => new Uint8Array([1])),
      oprfBlind: vi.fn(),
      oprfFinalize: vi.fn(),
    };
    const bob = new ChatEngine({
      accountId: 'acc-bob',
      deviceId: 'dev-bob',
      getAccessToken: async () => 'tok-bob',
      ...backend.createClientApis('acc-bob', 'dev-bob'),
      messageStore: store,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: fakeCrypto,
    });
    enginesToStop.push(bob);
    let seq = 0;
    const deliver = async (...payloads: object[]) => {
      backend.mailboxes.set(
        'dev-bob',
        payloads.map((p) => {
          seq += 1;
          return {
            seq,
            envelopeId: `env-profile-${seq}`,
            conversationId: GROUP,
            senderDeviceId: 'dev-alice',
            kind: 'application' as const,
            payload: toBase64(encText.encode(JSON.stringify(p))),
            createdAtMs: 2000 + seq,
            expiresAtMs: 9999999999999,
          };
        }),
      );
      await bob.drainMailbox();
    };
    return { bob, store, deliver };
  }

  const text = (extra: object = {}) => ({
    type: 'text',
    messageId: 'msg-1',
    body: 'hi',
    sentAt: 2000,
    senderAccountId: 'acc-alice',
    ...extra,
  });

  const mediaPayload = (extra: object = {}) => ({
    type: 'media',
    messageId: 'msg-media-1',
    sentAt: 2000,
    senderAccountId: 'acc-alice',
    media: {
      mediaKind: 'file',
      blobId: 'blob-1',
      blobKeyBase64: 'a2V5',
      saltBase64: 'c2FsdA==',
      ciphertextSha256Hex: 'ab'.repeat(32),
      ciphertextSize: 100,
      chunkSize: 64,
      mimeType: 'application/pdf',
      fileName: 'a.pdf',
      byteSize: 90,
    },
    ...extra,
  });

  const seedConv = (over: Partial<StoredConversation> = {}): StoredConversation => ({
    conversationId: GROUP,
    groupId: GROUP,
    kind: 'dm',
    peerAccountId: 'acc-alice',
    peerDeviceId: 'dev-alice',
    lastMessageAt: 0,
    unreadCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  });

  const seedGroup = (conversationId: string, members: Record<string, string[]>): StoredConversation => ({
    ...seedConv({ conversationId, groupId: conversationId, kind: 'group', peerAccountId: '', peerDeviceId: '' }),
    group: {
      title: 'Team',
      metaVersion: 1,
      epoch: 1,
      myRole: 'MEMBER',
      removed: false,
      members: Object.entries(members).map(([accountId, deviceIds]) => ({
        accountId,
        role: 'MEMBER' as const,
        joinedAtMs: 1000,
        devices: deviceIds.map((deviceId) => ({ deviceId, identityPublicKeyBase64: '' })),
      })),
    },
  });

  it('keeps the name from a profile payload and persists it', async () => {
    const store = createMemoryMessageStore();
    await store.upsertConversation(seedConv());
    const { bob, deliver } = await setupBob(store);
    await bob.start();
    await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alice' });
    expect(await store.listProfileNames()).toMatchObject([{ accountId: 'acc-alice', name: 'Alice' }]);
  });

  it('exposes the signed-in account in the snapshot so screens can name it "You"', async () => {
    const { bob } = await setupBob();
    await bob.start();
    expect(bob.getSnapshot().selfAccountId).toBe('acc-bob');
  });

  it('keeps the sender name carried by a text message', async () => {
    const { bob, deliver } = await setupBob();
    await bob.start();
    await deliver(text({ senderName: 'Alice' }));
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alice' });
  });

  it('keeps the sender name carried by a media message', async () => {
    const { bob, deliver } = await setupBob();
    await bob.start();
    await deliver({
      type: 'media',
      messageId: 'msg-media-1',
      sentAt: 2000,
      senderAccountId: 'acc-alice',
      senderName: 'Alice',
      media: {
        mediaKind: 'file',
        blobId: 'blob-1',
        blobKeyBase64: 'a2V5',
        saltBase64: 'c2FsdA==',
        ciphertextSha256Hex: 'ab'.repeat(32),
        ciphertextSize: 100,
        chunkSize: 64,
        mimeType: 'application/pdf',
        fileName: 'a.pdf',
        byteSize: 90,
      },
    });
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alice' });
  });

  it('lets the latest received name win', async () => {
    const store = createMemoryMessageStore();
    await store.upsertConversation(seedConv());
    const { bob, deliver } = await setupBob(store);
    await bob.start();
    await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
    await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Ali' });
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Ali' });
    expect((await store.listProfileNames()).map((p) => p.name)).toEqual(['Ali']);
  });

  it('ignores a profile payload with an invalid name', async () => {
    const { bob, store, deliver } = await setupBob();
    await bob.start();
    await deliver(
      { type: 'profile', senderAccountId: 'acc-alice', name: '' },
      { type: 'profile', senderAccountId: 'acc-alice', name: 'x'.repeat(41) },
      { type: 'profile', senderAccountId: 'acc-alice', name: 'bad\u0000name' },
      { type: 'profile', senderAccountId: 'acc-alice', name: 12 },
    );
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
    expect(await store.listProfileNames()).toEqual([]);
  });

  it('ignores names that claim to come from the own account', async () => {
    const { bob, store, deliver } = await setupBob();
    await bob.start();
    await deliver(
      { type: 'profile', senderAccountId: 'acc-bob', name: 'Mallory' },
      text({ messageId: 'msg-own', senderAccountId: 'acc-bob', senderName: 'Mallory' }),
    );
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
    expect(await store.listProfileNames()).toEqual([]);
  });

  describe('who may name an account', () => {
    it('drops a name that one group member claims for another member, but still delivers the message', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedGroup(GROUP, { 'acc-alice': ['dev-alice'], 'acc-carol': ['dev-carol'], 'acc-bob': ['dev-bob'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(
        { type: 'profile', senderAccountId: 'acc-carol', name: 'Mallory' },
        text({ messageId: 'msg-g1', senderAccountId: 'acc-carol', senderName: 'Mallory' }),
      );
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
      expect(await store.listProfileNames()).toEqual([]);
      expect(bob.getSnapshot().messagesByConversation[GROUP]).toHaveLength(1);
    });

    it('keeps the name of a group member sent from one of that member own devices', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedGroup(GROUP, { 'acc-alice': ['dev-alice'], 'acc-carol': ['dev-carol'], 'acc-bob': ['dev-bob'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(
        { type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' },
        text({ messageId: 'msg-g2', senderName: 'Alicia' }),
      );
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alicia' });
    });

    it('drops a name that a group sender claims when its device is not that member device', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedGroup(GROUP, { 'acc-alice': ['dev-alice-2'], 'acc-bob': ['dev-bob'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
    });

    it('drops a name that a DM peer claims for a third account, but still delivers the message', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv());
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(
        { type: 'profile', senderAccountId: 'acc-carol', name: 'Mallory' },
        text({ messageId: 'msg-d1', senderAccountId: 'acc-carol', senderName: 'Mallory' }),
        mediaPayload({ messageId: 'msg-d2', senderAccountId: 'acc-carol', senderName: 'Mallory' }),
      );
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
      expect(await store.listProfileNames()).toEqual([]);
      expect(bob.getSnapshot().messagesByConversation[GROUP]).toHaveLength(2);
    });

    it('keeps the name of a DM peer that claims its own account from its own device', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerDeviceId: 'dev-alice-1', peerDeviceIds: ['dev-alice-1', 'dev-alice'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' }, text({ senderName: 'Alicia' }));
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alicia' });
    });

    it('drops a DM name sent from a device that is not one of the peer devices', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerDeviceId: 'dev-other', peerDeviceIds: ['dev-other'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
    });

    it('does not let a stranger in a not-yet-named DM take the name of a known group member', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
      await store.upsertConversation(seedGroup('feedface', { 'acc-carol': ['dev-carol'], 'acc-bob': ['dev-bob'] }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-carol', name: 'Mallory' });
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
      expect(bob.getSnapshot().conversations.find((c) => c.conversationId === GROUP)?.peerAccountId).toBe('dev-alice');
    });

    it('does not let a stranger in a not-yet-named DM take the name of a discovered contact', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      const state = bob as unknown as { trustedDeviceToAccount: Map<string, string> };
      state.trustedDeviceToAccount.set('dev-carol', 'acc-carol');
      await deliver(text({ senderAccountId: 'acc-carol', senderName: 'Mallory' }));
      expect(bob.getSnapshot().profileNamesByAccount).toEqual({});
      expect(bob.getSnapshot().messagesByConversation[GROUP]).toHaveLength(1);
    });

    describe('a stranger in a not-yet-named DM claims a discovered contact account', () => {
      async function setupWithKnownCarol() {
        const store = createMemoryMessageStore();
        await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
        await store.saveProfileName('acc-carol', 'Carol', 1500);
        const env = await setupBob(store);
        await env.bob.start();
        const state = env.bob as unknown as { trustedDeviceToAccount: Map<string, string> };
        state.trustedDeviceToAccount.set('dev-carol', 'acc-carol');
        return env;
      }

      it('does not show the chat as that contact after a text message', async () => {
        const { bob, deliver } = await setupWithKnownCarol();
        await deliver(text({ senderAccountId: 'acc-carol' }));
        const snapshot = bob.getSnapshot();
        const conv = snapshot.conversations.find((c) => c.conversationId === GROUP);
        expect(conv?.peerAccountId).not.toBe('acc-carol');
        expect(resolvePersonName(conv?.peerAccountId, snapshot)).not.toBe('Carol');
        expect(snapshot.messagesByConversation[GROUP]?.[0]?.senderAccountId).not.toBe('acc-carol');
      });

      it('does not show the chat as that contact after a media message', async () => {
        const { bob, deliver } = await setupWithKnownCarol();
        await deliver(mediaPayload({ senderAccountId: 'acc-carol' }));
        const snapshot = bob.getSnapshot();
        const conv = snapshot.conversations.find((c) => c.conversationId === GROUP);
        expect(conv?.peerAccountId).not.toBe('acc-carol');
        expect(resolvePersonName(conv?.peerAccountId, snapshot)).not.toBe('Carol');
        expect(snapshot.messagesByConversation[GROUP]?.[0]?.senderAccountId).not.toBe('acc-carol');
      });

      it('does not show the chat as that contact after a call event', async () => {
        const { bob, deliver } = await setupWithKnownCarol();
        await deliver({
          type: 'call_event',
          messageId: 'call-1',
          sentAt: 2000,
          senderAccountId: 'acc-carol',
          callEvent: { callId: 'call-1', callType: 'audio', outcome: 'missed' },
        });
        const snapshot = bob.getSnapshot();
        const conv = snapshot.conversations.find((c) => c.conversationId === GROUP);
        expect(conv?.peerAccountId).not.toBe('acc-carol');
        expect(snapshot.messagesByConversation[GROUP]?.[0]?.senderAccountId).not.toBe('acc-carol');
      });
    });

    it('does not show a message from a stranger device as sent by the signed-in user', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(text({ senderAccountId: 'acc-bob' }), mediaPayload({ senderAccountId: 'acc-bob' }));
      const msgs = bob.getSnapshot().messagesByConversation[GROUP] ?? [];
      expect(msgs).toHaveLength(2);
      expect(msgs.map((m) => [m.senderAccountId, m.isOutgoing])).toEqual([
        ['dev-alice', false],
        ['dev-alice', false],
      ]);
    });

    it('does not let a stranger profile claiming the signed-in account turn later messages into own messages', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-bob', name: 'Bob' }, text({ senderAccountId: undefined }));
      const snapshot = bob.getSnapshot();
      expect(snapshot.conversations.find((c) => c.conversationId === GROUP)?.peerAccountId).not.toBe('acc-bob');
      expect(snapshot.messagesByConversation[GROUP]?.map((m) => m.isOutgoing)).toEqual([false]);
    });

    it('credits a message in a group whose member list is not loaded yet to the account its sender claims', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedGroup(GROUP, {}));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(text({ messageId: 'msg-g-new', senderName: 'Alice' }));
      expect(bob.getSnapshot().messagesByConversation[GROUP]?.[0]?.senderAccountId).toBe('acc-alice');
    });

    it('does not let a sender in a group whose member list is not loaded yet take the account of a saved DM contact', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedGroup(GROUP, {}));
      await store.upsertConversation(
        seedConv({ conversationId: 'dm-carol', groupId: 'dm-carol', peerAccountId: 'acc-carol', peerDeviceId: 'dev-carol' }),
      );
      await store.saveProfileName('acc-carol', 'Carol', 1500);
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(text({ messageId: 'msg-g-spoof', senderAccountId: 'acc-carol', senderName: 'Mallory' }));
      const snapshot = bob.getSnapshot();
      expect(snapshot.messagesByConversation[GROUP]?.[0]?.senderAccountId).not.toBe('acc-carol');
      expect(snapshot.profileNamesByAccount).toEqual({ 'acc-carol': 'Carol' });
    });

    it('does not show messages as own when a saved DM names the signed-in account as its peer', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'acc-bob' }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver(text({ senderAccountId: undefined }));
      expect(bob.getSnapshot().messagesByConversation[GROUP]?.map((m) => m.isOutgoing)).toEqual([false]);
    });

    it('resolves the name of a DM started by an unknown person whose first payload is a profile', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv({ peerAccountId: 'dev-alice' }));
      const { bob, deliver } = await setupBob(store);
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
      const snapshot = bob.getSnapshot();
      const conv = snapshot.conversations.find((c) => c.conversationId === GROUP);
      expect(conv?.peerAccountId).toBe('acc-alice');
      expect(resolvePersonName(conv?.peerAccountId, snapshot)).toBe('Alice');
      expect((await store.listConversations()).find((c) => c.conversationId === GROUP)?.peerAccountId).toBe('acc-alice');
    });
  });

  describe('when the name cannot be saved', () => {
    const failingNames = (store: MessageStore): MessageStore => ({
      ...store,
      saveProfileName: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });

    it('still saves a text and a media message and keeps processing the envelopes', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv());
      const { bob, deliver } = await setupBob(failingNames(store));
      await bob.start();
      await deliver(
        text({ messageId: 'msg-t', senderName: 'Alice' }),
        mediaPayload({ messageId: 'msg-m', senderName: 'Alice' }),
        text({ messageId: 'msg-t2' }),
      );
      const ids = (bob.getSnapshot().messagesByConversation[GROUP] ?? []).map((m) => m.messageId).sort();
      expect(ids).toEqual(['msg-m', 'msg-t', 'msg-t2']);
      expect((await store.listMessages(GROUP)).map((m) => m.messageId).sort()).toEqual(['msg-m', 'msg-t', 'msg-t2']);
    });

    it('does not fail on a profile payload either', async () => {
      const store = createMemoryMessageStore();
      await store.upsertConversation(seedConv());
      const { bob, deliver } = await setupBob(failingNames(store));
      await bob.start();
      await deliver({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' }, text({ messageId: 'msg-after' }));
      expect(bob.getSnapshot().messagesByConversation[GROUP]).toHaveLength(1);
    });
  });

  it('shows stored names after a restart', async () => {
    const store = createMemoryMessageStore();
    await store.saveProfileName('acc-alice', 'Alice', 1000);
    const { bob } = await setupBob(store);
    await bob.start();
    expect(bob.getSnapshot().profileNamesByAccount).toEqual({ 'acc-alice': 'Alice' });
  });
});

describe('ChatEngine profile names (send side)', () => {
  const enginesToStop: ChatEngine[] = [];
  afterEach(() => {
    while (enginesToStop.length > 0) enginesToStop.pop()?.stop();
  });

  const dm = (conversationId: string, peer: string): StoredConversation => ({
    conversationId,
    groupId: conversationId,
    kind: 'dm',
    peerAccountId: `acc-${peer}`,
    peerDeviceId: `dev-${peer}`,
    lastMessageAt: 1000,
    unreadCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
  });
  const group = (conversationId: string, removed: boolean): StoredConversation => ({
    conversationId,
    groupId: conversationId,
    kind: 'group',
    peerAccountId: '',
    peerDeviceId: '',
    lastMessageAt: 1000,
    unreadCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
    group: { title: 'Team', metaVersion: 1, epoch: 1, myRole: 'MEMBER', removed, members: [] },
  });

  /** Alice's engine with pass-through crypto and four stored conversations; `sent` lists the envelopes she posts. */
  async function setupAlice(profileNameStore?: ProfileNameStore, withMedia = false) {
    const backend = new InMemoryBackend();
    const store = createMemoryMessageStore();
    const seeded = [dm('d0d0d0d0', 'bob'), dm('d1d1d1d1', 'carol'), group('feedface', false), group('badc0ffe', true)];
    for (const c of seeded) {
      await store.upsertConversation(c);
      backend.conversations.set(c.groupId, {
        members: [
          { accountId: 'acc-alice', deviceId: 'dev-alice' },
          { accountId: 'acc-bob', deviceId: 'dev-bob' },
        ],
        epoch: 0,
      });
    }
    const apis = backend.createClientApis('acc-alice', 'dev-alice');
    const spy = vi.spyOn(apis.messagingApi, 'sendMessageEnvelope');
    const alice = new ChatEngine({
      accountId: 'acc-alice',
      deviceId: 'dev-alice',
      getAccessToken: async () => 'tok-alice',
      ...apis,
      messageStore: store,
      mlsStateStore: createMemoryMlsStateStore(),
      crypto: {
        createConversation: vi.fn(),
        joinFromWelcome: vi.fn(),
        encryptMessage: vi.fn(async (_gid: Uint8Array, plain: Uint8Array) => ({ ciphertext: plain, epoch: 1 })),
        decryptMessage: vi.fn(),
        exportDeviceState: vi.fn(async () => new Uint8Array([1])),
        oprfBlind: vi.fn(),
        oprfFinalize: vi.fn(),
      },
      ...(profileNameStore !== undefined ? { profileNameStore } : {}),
      ...(withMedia
        ? {
            mediaApi: backend.createMediaHarness().createMediaApiForDevice('dev-alice'),
            mediaCache: createMemoryMediaCache(),
          }
        : {}),
    });
    enginesToStop.push(alice);
    await alice.start();
    const sent = () =>
      spy.mock.calls.map(([, conversationId, req]) => ({
        conversationId,
        payload: JSON.parse(new TextDecoder().decode(fromBase64(req.payload))) as Record<string, unknown>,
      }));
    return { alice, sent };
  }

  it('attaches the profile name to outgoing text once it is set and not before', async () => {
    const { alice, sent } = await setupAlice();
    await alice.sendText('d0d0d0d0', 'before');
    await alice.setProfileName('Alice');
    await alice.sendText('d0d0d0d0', 'after');
    const texts = sent().filter((s) => s.payload['type'] === 'text');
    expect(texts.map((t) => t.payload['body'])).toEqual(['before', 'after']);
    expect(texts[0].payload).not.toHaveProperty('senderName');
    expect(texts[1].payload['senderName']).toBe('Alice');
  });

  it('attaches the profile name to outgoing media', async () => {
    const { alice, sent } = await setupAlice(undefined, true);
    await alice.setProfileName('Alice');
    await alice.sendMedia('d0d0d0d0', {
      mediaKind: 'image',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
      mimeType: 'image/png',
      fileName: 'photo.png',
    });
    const media = sent().filter((s) => s.payload['type'] === 'media');
    expect(media).toHaveLength(1);
    expect(media[0].payload['senderName']).toBe('Alice');
  });

  it('sends a profile payload to every conversation except removed groups when the name is saved', async () => {
    const { alice, sent } = await setupAlice();
    expect(await alice.setProfileName('  Alice  ')).toBe('Alice');
    const profiles = sent().filter((s) => s.payload['type'] === 'profile');
    expect(profiles.map((p) => p.conversationId).sort()).toEqual(['d0d0d0d0', 'd1d1d1d1', 'feedface']);
    for (const p of profiles) {
      expect(p.payload).toEqual({ type: 'profile', senderAccountId: 'acc-alice', name: 'Alice' });
    }
  });

  it('sends the new name again to every conversation when it changes', async () => {
    const { alice, sent } = await setupAlice();
    await alice.setProfileName('Alice');
    await alice.setProfileName('Ali');
    const names = sent()
      .filter((s) => s.payload['type'] === 'profile' && s.conversationId === 'd0d0d0d0')
      .map((s) => s.payload['name']);
    expect(names).toEqual(['Alice', 'Ali']);
  });

  it('saves the name through the injected store and loads it again on start', async () => {
    let saved: string | null = 'Alice';
    const profileNameStore: ProfileNameStore = {
      get: async () => saved,
      set: vi.fn(async (name: string | null) => {
        saved = name;
      }),
    };
    const { alice, sent } = await setupAlice(profileNameStore);
    expect(await alice.getProfileName()).toBe('Alice');
    await alice.sendText('d0d0d0d0', 'hello');
    expect(sent()[0].payload['senderName']).toBe('Alice');

    await alice.setProfileName('Ali');
    expect(profileNameStore.set).toHaveBeenCalledWith('Ali');
    expect(await alice.getProfileName()).toBe('Ali');
  });

  it('rejects an invalid name without saving or sending anything', async () => {
    const profileNameStore: ProfileNameStore = { get: async () => null, set: vi.fn(async () => undefined) };
    const { alice, sent } = await setupAlice(profileNameStore);
    await expect(alice.setProfileName('x'.repeat(41))).rejects.toThrow();
    await expect(alice.setProfileName('bad\u0007name')).rejects.toThrow();
    expect(profileNameStore.set).not.toHaveBeenCalled();
    expect(await alice.getProfileName()).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('removes the name when it is cleared and then stops attaching it', async () => {
    const profileNameStore: ProfileNameStore = { get: async () => 'Alice', set: vi.fn(async () => undefined) };
    const { alice, sent } = await setupAlice(profileNameStore);
    expect(await alice.setProfileName('   ')).toBeNull();
    expect(profileNameStore.set).toHaveBeenCalledWith(null);
    expect(await alice.getProfileName()).toBeNull();
    await alice.sendText('d0d0d0d0', 'hello');
    const all = sent();
    expect(all).toHaveLength(1);
    expect(all[0].payload).not.toHaveProperty('senderName');
  });
});

describe('ChatEngine profile names (real MLS, both sides)', () => {
  const enginesToStop: ChatEngine[] = [];
  afterEach(() => {
    while (enginesToStop.length > 0) enginesToStop.pop()?.stop();
  });

  async function setupPair(backend: InMemoryBackend) {
    const aliceWasm = await createRealWasmDevice();
    const bobWasm = await createRealWasmDevice();
    backend.keyPackages.set('dev-alice', aliceWasm.keyPackage);
    backend.keyPackages.set('dev-bob', bobWasm.keyPackage);
    const make = (acc: string, dev: string, wasm: typeof aliceWasm) =>
      new ChatEngine({
        accountId: acc,
        deviceId: dev,
        getAccessToken: async () => `tok-${acc}`,
        ...backend.createClientApis(acc, dev),
        messageStore: createMemoryMessageStore(),
        mlsStateStore: createMemoryMlsStateStore(),
        crypto: wasm.crypto,
      });
    const alice = make('acc-alice', 'dev-alice', aliceWasm);
    const bob = make('acc-bob', 'dev-bob', bobWasm);
    enginesToStop.push(alice, bob);
    return { alice, bob };
  }

  it('shows the starter name to the receiver before any text and keeps it out of server requests', async () => {
    const backend = new InMemoryBackend();
    const requests: string[] = [];
    const original = backend.createClientApis.bind(backend);
    backend.createClientApis = (accountId, deviceId) => {
      const apis = original(accountId, deviceId);
      const { createConversation, sendMessageEnvelope } = apis.messagingApi;
      apis.messagingApi.createConversation = async (tok, req) => {
        requests.push(JSON.stringify(req));
        return createConversation(tok, req);
      };
      apis.messagingApi.sendMessageEnvelope = async (tok, id, req) => {
        requests.push(JSON.stringify([id, req]));
        return sendMessageEnvelope(tok, id, req);
      };
      return apis;
    };
    const { alice, bob } = await setupPair(backend);
    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );

    await alice.setProfileName('Alice');
    const conv = await alice.startOrGetConversation('acc-bob', 'dev-bob');

    await waitFor(() => bob.getSnapshot().profileNamesByAccount['acc-alice'] === 'Alice');
    expect(bob.getSnapshot().messagesByConversation[conv.conversationId] ?? []).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.join('\n')).not.toContain('Alice');
  });

  it('shows the new name to the peer after the name is saved and changed', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob } = await setupPair(backend);
    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );
    await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => bob.getSnapshot().conversations.length === 1);

    await alice.setProfileName('Alice');
    await waitFor(() => bob.getSnapshot().profileNamesByAccount['acc-alice'] === 'Alice');
    await alice.setProfileName('Ali');
    await waitFor(() => bob.getSnapshot().profileNamesByAccount['acc-alice'] === 'Ali');
    expect(await bob.getProfileName()).toBeNull();
  });

  it('shares the joiner name with the starter after joining through a welcome', async () => {
    const backend = new InMemoryBackend();
    const { alice, bob } = await setupPair(backend);
    await alice.start();
    await bob.start();
    await waitFor(
      () => alice.getSnapshot().connectionState === 'connected' && bob.getSnapshot().connectionState === 'connected',
    );
    await bob.setProfileName('Bob');
    await alice.startOrGetConversation('acc-bob', 'dev-bob');
    await waitFor(() => alice.getSnapshot().profileNamesByAccount['acc-bob'] === 'Bob');
  });
});
