import type {
  BufferedEnvelope,
  MediaTransferState,
  MessageReceiptStatus,
  MessageStore,
  StoredConversation,
  StoredMessage,
  StoredProfileName,
} from './message-store';

export interface WebMessageStoreDeps {
  indexedDB?: IDBFactory;
  crypto?: Crypto;
  dbName?: string;
}

const DEFAULT_DB_NAME = 'wisetalk-messages';
const KEYS = 'keys';
const CONVERSATIONS = 'conversations';
const MESSAGES = 'messages';
const PRE_WELCOME = 'pre_welcome';
const PROFILE_NAMES = 'profile_names';
const VAULT_KEY = 'vault';
const IV_BYTES = 12;

const RECEIPT_RANK: Record<MessageReceiptStatus, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

interface SerializedEnvelope {
  envelopeId: string;
  groupId: string;
  conversationId?: string;
  ciphertextBase64: string;
  receivedAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function normalizeConversation(c: StoredConversation): StoredConversation {
  return {
    ...c,
    kind: c.kind === 'group' ? 'group' : 'dm',
  };
}

function compareConversations(a: StoredConversation, b: StoredConversation): number {
  if (a.lastMessageAt !== b.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0;
}

function compareMessages(a: StoredMessage, b: StoredMessage): number {
  if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt;
  return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
}

/**
 * AES-GCM-256 encrypted IndexedDB vault for messages, conversations, and pre-Welcome buffers.
 * Uses a non-extractable WebCrypto CryptoKey stored in IndexedDB (`keys/vault`).
 * Every record value in `conversations`, `messages`, and `pre_welcome` holds only `{ iv, ct }`.
 */
class MessageVault {
  private readonly idb: IDBFactory;
  private readonly subtle: SubtleCrypto;
  private readonly rng: Crypto;
  private readonly dbName: string;
  private db?: Promise<IDBDatabase>;
  private key?: Promise<CryptoKey>;

  constructor(deps: WebMessageStoreDeps) {
    const idb = deps.indexedDB ?? globalThis.indexedDB;
    const c = deps.crypto ?? globalThis.crypto;
    if (!idb || !c?.subtle) throw new Error('client-store: IndexedDB and WebCrypto are required');
    this.idb = idb;
    this.rng = c;
    this.subtle = c.subtle;
    this.dbName = deps.dbName ?? DEFAULT_DB_NAME;
  }

  open(): Promise<IDBDatabase> {
    this.db ??= new Promise((res, rej) => {
      const req = this.idb.open(this.dbName, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS);
        if (!db.objectStoreNames.contains(CONVERSATIONS)) db.createObjectStore(CONVERSATIONS);
        if (!db.objectStoreNames.contains(MESSAGES)) db.createObjectStore(MESSAGES);
        if (!db.objectStoreNames.contains(PRE_WELCOME)) {
          db.createObjectStore(PRE_WELCOME, { autoIncrement: true });
        }
        if (!db.objectStoreNames.contains(PROFILE_NAMES)) db.createObjectStore(PROFILE_NAMES);
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return this.db;
  }

  private async cryptoKey(): Promise<CryptoKey> {
    this.key ??= (async () => {
      const db = await this.open();
      const existing = await wrap<CryptoKey | undefined>(
        db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY),
      );
      if (existing) return existing;
      const fresh = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const tx = db.transaction(KEYS, 'readwrite');
      tx.objectStore(KEYS).add(fresh, VAULT_KEY).onerror = (e) => e.preventDefault();
      await done(tx);
      return wrap<CryptoKey>(db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY));
    })();
    return this.key;
  }

  private async seal(aad: string, value: unknown): Promise<Sealed> {
    const key = await this.cryptoKey();
    const iv = this.rng.getRandomValues(new Uint8Array(IV_BYTES));
    const additionalData = encoder.encode(aad);
    const plain = encoder.encode(JSON.stringify(value));
    const ct = new Uint8Array(
      await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, new Uint8Array(plain)),
    );
    return { iv, ct };
  }

  private async unseal<T>(aad: string, sealed: Sealed): Promise<T> {
    const key = await this.cryptoKey();
    const additionalData = encoder.encode(aad);
    const plain = new Uint8Array(
      await this.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData }, key, sealed.ct),
    );
    return JSON.parse(decoder.decode(plain)) as T;
  }

  async put(store: string, name: string, value: unknown): Promise<void> {
    const sealed = await this.seal(`${store}/${name}`, value);
    const db = await this.open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(sealed, name);
    await done(tx);
  }

  async get<T>(store: string, name: string): Promise<T | null> {
    const db = await this.open();
    const sealed = await wrap<Sealed | undefined>(
      db.transaction(store, 'readonly').objectStore(store).get(name),
    );
    if (!sealed) return null;
    return this.unseal<T>(`${store}/${name}`, sealed);
  }

  async listAll<T>(store: string): Promise<T[]> {
    const db = await this.open();
    const entries = await new Promise<Array<{ key: IDBValidKey; value: Sealed }>>((res, rej) => {
      const out: Array<{ key: IDBValidKey; value: Sealed }> = [];
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          res(out);
          return;
        }
        out.push({ key: cursor.key, value: cursor.value as Sealed });
        cursor.continue();
      };
      req.onerror = () => rej(req.error);
    });

    const decoded: T[] = [];
    for (const entry of entries) {
      decoded.push(await this.unseal<T>(`${store}/${String(entry.key)}`, entry.value));
    }
    return decoded;
  }

  async addAutoIncrement(store: string, value: unknown): Promise<void> {
    const sealed = await this.seal(store, value);
    const db = await this.open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).add(sealed);
    await done(tx);
  }

  async drainMatching<T>(store: string, predicate: (item: T) => boolean): Promise<T[]> {
    const db = await this.open();
    const entries = await new Promise<Array<{ key: IDBValidKey; value: Sealed }>>((res, rej) => {
      const out: Array<{ key: IDBValidKey; value: Sealed }> = [];
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          res(out);
          return;
        }
        out.push({ key: cursor.key, value: cursor.value as Sealed });
        cursor.continue();
      };
      req.onerror = () => rej(req.error);
    });

    const matched: T[] = [];
    const keysToDelete: IDBValidKey[] = [];
    for (const entry of entries) {
      const item = await this.unseal<T>(store, entry.value);
      if (predicate(item)) {
        matched.push(item);
        keysToDelete.push(entry.key);
      }
    }

    if (keysToDelete.length > 0) {
      const tx = db.transaction(store, 'readwrite');
      const os = tx.objectStore(store);
      for (const k of keysToDelete) {
        os.delete(k);
      }
      await done(tx);
    }
    return matched;
  }

  async clearDataStores(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([CONVERSATIONS, MESSAGES, PRE_WELCOME, PROFILE_NAMES], 'readwrite');
    tx.objectStore(CONVERSATIONS).clear();
    tx.objectStore(MESSAGES).clear();
    tx.objectStore(PRE_WELCOME).clear();
    tx.objectStore(PROFILE_NAMES).clear();
    await done(tx);
  }
}

export async function createMessageStore(deps: WebMessageStoreDeps = {}): Promise<MessageStore> {
  const vault = new MessageVault(deps);
  // Eagerly open DB so missing IndexedDB/WebCrypto fails fast on creation.
  await vault.open();

  return {
    async upsertConversation(c) {
      await vault.put(CONVERSATIONS, c.conversationId, normalizeConversation(c));
    },

    async listConversations() {
      const all = await vault.listAll<StoredConversation>(CONVERSATIONS);
      return all.map(normalizeConversation).sort(compareConversations);
    },

    async getConversation(conversationId) {
      const found = await vault.get<StoredConversation>(CONVERSATIONS, conversationId);
      return found ? normalizeConversation(found) : null;
    },

    async saveMessage(m) {
      if (m.callEvent?.callId) {
        const all = await vault.listAll<StoredMessage>(MESSAGES);
        const existingByCallId = all.find((item) => item.callEvent?.callId === m.callEvent!.callId);
        if (existingByCallId) {
          const receiptStatus =
            RECEIPT_RANK[existingByCallId.receiptStatus] > RECEIPT_RANK[m.receiptStatus]
              ? existingByCallId.receiptStatus
              : m.receiptStatus;
          await vault.put(MESSAGES, existingByCallId.messageId, {
            ...existingByCallId,
            receiptStatus,
          });
          return;
        }
      }
      const existing = await vault.get<StoredMessage>(MESSAGES, m.messageId);
      const receiptStatus =
        existing && RECEIPT_RANK[existing.receiptStatus] > RECEIPT_RANK[m.receiptStatus]
          ? existing.receiptStatus
          : m.receiptStatus;
      await vault.put(MESSAGES, m.messageId, { ...m, receiptStatus });
    },

    async getMessage(messageId) {
      return vault.get<StoredMessage>(MESSAGES, messageId);
    },

    async listMessages(conversationId, cursor, limit) {
      if (limit !== undefined && limit <= 0) return [];
      const all = await vault.listAll<StoredMessage>(MESSAGES);
      const filtered = all.filter((m) => m.conversationId === conversationId).sort(compareMessages);

      let startIndex = 0;
      if (cursor !== undefined) {
        const idx = filtered.findIndex((m) => m.messageId === cursor);
        if (idx === -1) return [];
        startIndex = idx + 1;
      }

      return limit !== undefined
        ? filtered.slice(startIndex, startIndex + limit)
        : filtered.slice(startIndex);
    },

    async updateReceipt(messageId, status) {
      const existing = await vault.get<StoredMessage>(MESSAGES, messageId);
      if (!existing) return;
      if (RECEIPT_RANK[status] <= RECEIPT_RANK[existing.receiptStatus]) return;
      await vault.put(MESSAGES, messageId, { ...existing, receiptStatus: status });
    },

    async updateMediaTransferState(messageId: string, transferState: MediaTransferState) {
      const existing = await vault.get<StoredMessage>(MESSAGES, messageId);
      if (!existing?.media) return;
      await vault.put(MESSAGES, messageId, {
        ...existing,
        media: { ...existing.media, transferState },
      });
    },

    async bufferPreWelcome(groupId, envelope) {
      const serialized: SerializedEnvelope = {
        envelopeId: envelope.envelopeId,
        groupId,
        ciphertextBase64: bytesToBase64(envelope.ciphertext),
        receivedAt: envelope.receivedAt,
      };
      if (envelope.conversationId !== undefined) {
        serialized.conversationId = envelope.conversationId;
      }
      await vault.addAutoIncrement(PRE_WELCOME, serialized);
    },

    async drainPreWelcome(groupId) {
      const items = await vault.drainMatching<SerializedEnvelope>(
        PRE_WELCOME,
        (item) => item.groupId === groupId,
      );
      return items.map((item) => {
        const env: BufferedEnvelope = {
          envelopeId: item.envelopeId,
          groupId: item.groupId,
          ciphertext: base64ToBytes(item.ciphertextBase64),
          receivedAt: item.receivedAt,
        };
        if (item.conversationId !== undefined) {
          env.conversationId = item.conversationId;
        }
        return env;
      });
    },

    async exportHistoryWindow(sinceMs: number) {
      const conversations = await vault.listAll<StoredConversation>(CONVERSATIONS);
      const allMessages = await vault.listAll<StoredMessage>(MESSAGES);
      const messages = allMessages
        .filter((m: StoredMessage) => m.sentAt >= sinceMs)
        .sort((a: StoredMessage, b: StoredMessage) => a.sentAt - b.sentAt || (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0));
      return { conversations, messages };
    },

    async importHistoryBatch(conversations: StoredConversation[], messages: StoredMessage[]) {
      let importedConversations = 0;
      let importedMessages = 0;

      for (const conv of conversations) {
        const existing = await vault.get<StoredConversation>(CONVERSATIONS, conv.conversationId);
        if (!existing) {
          await vault.put(CONVERSATIONS, conv.conversationId, conv);
          importedConversations += 1;
        } else {
          const merged: StoredConversation = {
            ...conv,
            ...existing,
            peerDisplayName: existing.peerDisplayName ?? conv.peerDisplayName,
            peerDeviceIds:
              existing.peerDeviceIds && existing.peerDeviceIds.length > 0
                ? existing.peerDeviceIds
                : conv.peerDeviceIds,
            lastMessageAt: Math.max(existing.lastMessageAt, conv.lastMessageAt),
            lastMessagePreview:
              existing.lastMessageAt >= conv.lastMessageAt
                ? (existing.lastMessagePreview ?? conv.lastMessagePreview)
                : (conv.lastMessagePreview ?? existing.lastMessagePreview),
            group: existing.group ?? conv.group,
          };
          await vault.put(CONVERSATIONS, conv.conversationId, merged);
        }
      }

      for (const msg of messages) {
        const existing = await vault.get<StoredMessage>(MESSAGES, msg.messageId);
        if (!existing) {
          await vault.put(MESSAGES, msg.messageId, msg);
          importedMessages += 1;
        }
      }

      return { importedConversations, importedMessages };
    },

    async saveProfileName(accountId, name, updatedAt) {
      const entry: StoredProfileName = { accountId, name, updatedAt };
      await vault.put(PROFILE_NAMES, accountId, entry);
    },

    async listProfileNames() {
      const all = await vault.listAll<StoredProfileName>(PROFILE_NAMES);
      return all.sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));
    },

    async clearAll() {
      await vault.clearDataStores();
    },
  };
}
