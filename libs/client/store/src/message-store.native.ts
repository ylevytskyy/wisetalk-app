import type {
  BufferedEnvelope,
  ConversationKind,
  MediaTransferState,
  MessageReceiptStatus,
  MessageStore,
  StoredCallEvent,
  StoredConversation,
  StoredGroupState,
  StoredGroupSystemEvent,
  StoredMediaAttachment,
  StoredMessage,
  StoredProfileName,
} from './message-store';
import { SECRET_KEYS } from './secret-keys';
import type { SecretStore } from './secret-store';
import { createSecretStore, type EncryptedDb, type OpenDb } from './secret-store.native';

export interface NativeMessageStoreDeps {
  /** Holds the storage key. Defaults to the expo-secure-store backed store. */
  secrets?: SecretStore;
  openDb?: OpenDb;
  /** Hermes has no WebCrypto by default; the app must polyfill or pass one in. */
  randomBytes?: (n: number) => Uint8Array;
  dbName?: string;
}

const KEY_BYTES = 32;

const RECEIPT_RANK: Record<MessageReceiptStatus, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS conversations (
    conversation_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'dm',
    peer_account_id TEXT NOT NULL,
    peer_device_id TEXT NOT NULL,
    peer_device_ids_json TEXT,
    peer_display_name TEXT,
    last_message_at INTEGER NOT NULL,
    last_message_preview TEXT,
    unread_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    group_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_account_id TEXT NOT NULL,
    sender_device_id TEXT NOT NULL,
    body TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    receipt_status TEXT NOT NULL,
    is_outgoing INTEGER NOT NULL,
    envelope_id TEXT,
    media_json TEXT,
    call_event_json TEXT,
    call_id TEXT,
    system_event_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conv_order
    ON messages (conversation_id, sent_at ASC, message_id ASC)`,
  `CREATE TABLE IF NOT EXISTS pre_welcome (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    envelope_id TEXT NOT NULL,
    conversation_id TEXT,
    ciphertext BLOB NOT NULL,
    received_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pre_welcome_group
    ON pre_welcome (group_id, seq ASC)`,
  `CREATE TABLE IF NOT EXISTS profile_names (
    account_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

const openWithOpSqlite: OpenDb = async ({ name, encryptionKey }) => {
  const sqlite = await import('@op-engineering/op-sqlite');
  if (!sqlite.isSQLCipher()) {
    throw new Error('client-store: op-sqlite was built without SQLCipher; refusing to store messages');
  }
  return sqlite.open({ name, encryptionKey });
};

const defaultRandomBytes = (n: number): Uint8Array => {
  const c = globalThis.crypto;
  if (!c?.getRandomValues) throw new Error('client-store: no secure random source available');
  return c.getRandomValues(new Uint8Array(n));
};

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const toUint8Array = (raw: unknown): Uint8Array =>
  raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as ArrayLike<number>);

function rowToConversation(row: Record<string, unknown>): StoredConversation {
  const kind: ConversationKind = row.kind === 'group' ? 'group' : 'dm';
  const conv: StoredConversation = {
    conversationId: String(row.conversation_id),
    groupId: String(row.group_id),
    kind,
    peerAccountId: String(row.peer_account_id),
    peerDeviceId: String(row.peer_device_id),
    lastMessageAt: Number(row.last_message_at),
    unreadCount: Number(row.unread_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
  if (row.peer_display_name != null) conv.peerDisplayName = String(row.peer_display_name);
  if (row.peer_device_ids_json != null) {
    conv.peerDeviceIds = JSON.parse(String(row.peer_device_ids_json)) as string[];
  }
  if (row.last_message_preview != null) conv.lastMessagePreview = String(row.last_message_preview);
  if (row.group_json != null) {
    conv.group = JSON.parse(String(row.group_json)) as StoredGroupState;
  }
  return conv;
}

function rowToMessage(row: Record<string, unknown>): StoredMessage {
  const msg: StoredMessage = {
    messageId: String(row.message_id),
    conversationId: String(row.conversation_id),
    senderAccountId: String(row.sender_account_id),
    senderDeviceId: String(row.sender_device_id),
    body: String(row.body),
    sentAt: Number(row.sent_at),
    receivedAt: Number(row.received_at),
    receiptStatus: String(row.receipt_status) as MessageReceiptStatus,
    isOutgoing: Number(row.is_outgoing) !== 0,
  };
  if (row.envelope_id != null) msg.envelopeId = String(row.envelope_id);
  if (row.media_json != null) {
    msg.media = JSON.parse(String(row.media_json)) as StoredMediaAttachment;
  }
  if (row.call_event_json != null) {
    msg.callEvent = JSON.parse(String(row.call_event_json)) as StoredCallEvent;
  }
  if (row.system_event_json != null) {
    msg.systemEvent = JSON.parse(String(row.system_event_json)) as StoredGroupSystemEvent;
  }
  return msg;
}

function rowToEnvelope(row: Record<string, unknown>): BufferedEnvelope {
  const env: BufferedEnvelope = {
    envelopeId: String(row.envelope_id),
    groupId: String(row.group_id),
    ciphertext: toUint8Array(row.ciphertext),
    receivedAt: Number(row.received_at),
  };
  if (row.conversation_id != null) env.conversationId = String(row.conversation_id);
  return env;
}

export async function createMessageStore(deps: NativeMessageStoreDeps = {}): Promise<MessageStore> {
  const secrets = deps.secrets ?? createSecretStore();
  const openDb = deps.openDb ?? openWithOpSqlite;
  const randomBytes = deps.randomBytes ?? defaultRandomBytes;
  const name = deps.dbName ?? 'messages.db';

  async function initSchema(db: EncryptedDb): Promise<void> {
    for (const sql of SCHEMA_STATEMENTS) {
      await db.execute(sql);
    }
    const { rows: versionRows } = await db.execute('PRAGMA user_version');
    const userVersion = Number(versionRows[0]?.user_version ?? 0);
    if (userVersion < 2) {
      const { rows: columns } = await db.execute('PRAGMA table_info(messages)');
      const hasMediaJson = columns.some((col) => String(col.name) === 'media_json');
      if (!hasMediaJson) {
        await db.execute('ALTER TABLE messages ADD COLUMN media_json TEXT');
      }
      await db.execute('PRAGMA user_version = 2');
    }
    if (userVersion < 3) {
      const { rows: columns } = await db.execute('PRAGMA table_info(messages)');
      const hasCallEventJson = columns.some((col) => String(col.name) === 'call_event_json');
      if (!hasCallEventJson) {
        await db.execute('ALTER TABLE messages ADD COLUMN call_event_json TEXT');
      }
      const hasCallId = columns.some((col) => String(col.name) === 'call_id');
      if (!hasCallId) {
        await db.execute('ALTER TABLE messages ADD COLUMN call_id TEXT');
      }
      await db.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_call_id ON messages (call_id) WHERE call_id IS NOT NULL',
      );
      await db.execute('PRAGMA user_version = 3');
    }
    if (userVersion < 4) {
      const { rows: convCols } = await db.execute('PRAGMA table_info(conversations)');
      if (!convCols.some((col) => String(col.name) === 'kind')) {
        await db.execute("ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'dm'");
      }
      if (!convCols.some((col) => String(col.name) === 'group_json')) {
        await db.execute('ALTER TABLE conversations ADD COLUMN group_json TEXT');
      }
      const { rows: msgCols } = await db.execute('PRAGMA table_info(messages)');
      if (!msgCols.some((col) => String(col.name) === 'system_event_json')) {
        await db.execute('ALTER TABLE messages ADD COLUMN system_event_json TEXT');
      }
      await db.execute('PRAGMA user_version = 4');
    }
    if (userVersion < 5) {
      const { rows: convCols } = await db.execute('PRAGMA table_info(conversations)');
      if (!convCols.some((col) => String(col.name) === 'peer_device_ids_json')) {
        await db.execute('ALTER TABLE conversations ADD COLUMN peer_device_ids_json TEXT');
      }
      await db.execute('PRAGMA user_version = 5');
    }
    if (userVersion < 6) {
      // The profile_names table itself comes from SCHEMA_STATEMENTS (CREATE TABLE IF NOT EXISTS).
      await db.execute('PRAGMA user_version = 6');
    }
  }

  let schemaReady = false;

  async function open(): Promise<EncryptedDb> {
    let key = await secrets.get(SECRET_KEYS.storageKey);
    const minted = key === null;
    if (minted) {
      key = toHex(randomBytes(KEY_BYTES));
      await secrets.set(SECRET_KEYS.storageKey, key);
      schemaReady = false;
    }
    const db = await openDb({ name, encryptionKey: key! });
    if (schemaReady) return db;
    try {
      await initSchema(db);
      schemaReady = true;
    } catch (err) {
      if (!minted) {
        db.close();
        throw err;
      }
      // Fresh key, so any existing file was sealed under a key that is gone: unreadable by definition.
      db.delete();
      const fresh = await openDb({ name, encryptionKey: key! });
      await initSchema(fresh);
      schemaReady = true;
      return fresh;
    }
    return db;
  }

  async function withDb<T>(fn: (db: EncryptedDb) => Promise<T>): Promise<T> {
    const db = await open();
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }

  // Eagerly verify SQLCipher availability and initialize schema on creation.
  await withDb(async () => undefined);

  return {
    async upsertConversation(c) {
      await withDb(async (db) => {
        await db.execute(
          `INSERT OR REPLACE INTO conversations (
            conversation_id, group_id, kind, peer_account_id, peer_device_id, peer_device_ids_json,
            peer_display_name, last_message_at, last_message_preview,
            unread_count, created_at, updated_at, group_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            c.conversationId,
            c.groupId,
            c.kind ?? 'dm',
            c.peerAccountId,
            c.peerDeviceId,
            c.peerDeviceIds !== undefined ? JSON.stringify(c.peerDeviceIds) : null,
            c.peerDisplayName ?? null,
            c.lastMessageAt,
            c.lastMessagePreview ?? null,
            c.unreadCount,
            c.createdAt,
            c.updatedAt,
            c.group !== undefined ? JSON.stringify(c.group) : null,
          ],
        );
      });
    },

    async listConversations() {
      return withDb(async (db) => {
        const { rows } = await db.execute(
          `SELECT * FROM conversations
           ORDER BY last_message_at DESC, updated_at DESC, conversation_id ASC`,
        );
        return rows.map(rowToConversation);
      });
    },

    async getConversation(conversationId) {
      return withDb(async (db) => {
        const { rows } = await db.execute(
          'SELECT * FROM conversations WHERE conversation_id = ?',
          [conversationId],
        );
        return rows[0] ? rowToConversation(rows[0]) : null;
      });
    },

    async saveMessage(m) {
      await withDb(async (db) => {
        if (m.callEvent?.callId) {
          const existingByCall = await db.execute(
            'SELECT message_id, receipt_status FROM messages WHERE call_id = ?',
            [m.callEvent.callId],
          );
          if (existingByCall.rows[0]) {
            const existingId = String(existingByCall.rows[0].message_id);
            const prev = String(existingByCall.rows[0].receipt_status) as MessageReceiptStatus;
            const nextStatus =
              RECEIPT_RANK[m.receiptStatus] > RECEIPT_RANK[prev] ? m.receiptStatus : prev;
            await db.execute('UPDATE messages SET receipt_status = ? WHERE message_id = ?', [
              nextStatus,
              existingId,
            ]);
            return;
          }
        }
        const existing = await db.execute(
          'SELECT receipt_status FROM messages WHERE message_id = ?',
          [m.messageId],
        );
        let status: MessageReceiptStatus = m.receiptStatus;
        if (existing.rows[0]) {
          const prev = String(existing.rows[0].receipt_status) as MessageReceiptStatus;
          if (RECEIPT_RANK[prev] > RECEIPT_RANK[status]) {
            status = prev;
          }
        }
        await db.execute(
          `INSERT OR REPLACE INTO messages (
            message_id, conversation_id, sender_account_id, sender_device_id,
            body, sent_at, received_at, receipt_status, is_outgoing, envelope_id,
            media_json, call_event_json, call_id, system_event_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            m.messageId,
            m.conversationId,
            m.senderAccountId,
            m.senderDeviceId,
            m.body,
            m.sentAt,
            m.receivedAt,
            status,
            m.isOutgoing ? 1 : 0,
            m.envelopeId ?? null,
            m.media !== undefined ? JSON.stringify(m.media) : null,
            m.callEvent !== undefined ? JSON.stringify(m.callEvent) : null,
            m.callEvent?.callId ?? null,
            m.systemEvent !== undefined ? JSON.stringify(m.systemEvent) : null,
          ],
        );
      });
    },

    async getMessage(messageId) {
      return withDb(async (db) => {
        const { rows } = await db.execute(
          'SELECT * FROM messages WHERE message_id = ?',
          [messageId],
        );
        return rows[0] ? rowToMessage(rows[0]) : null;
      });
    },

    async listMessages(conversationId, cursor, limit) {
      if (limit !== undefined && limit <= 0) return [];
      return withDb(async (db) => {
        if (cursor !== undefined) {
          const cur = await db.execute(
            'SELECT sent_at, message_id FROM messages WHERE conversation_id = ? AND message_id = ?',
            [conversationId, cursor],
          );
          if (!cur.rows[0]) return [];
          const cursorSentAt = Number(cur.rows[0].sent_at);
          const cursorId = String(cur.rows[0].message_id);
          const sql =
            limit !== undefined
              ? `SELECT * FROM messages
                 WHERE conversation_id = ?
                   AND (sent_at > ? OR (sent_at = ? AND message_id > ?))
                 ORDER BY sent_at ASC, message_id ASC
                 LIMIT ?`
              : `SELECT * FROM messages
                 WHERE conversation_id = ?
                   AND (sent_at > ? OR (sent_at = ? AND message_id > ?))
                 ORDER BY sent_at ASC, message_id ASC`;
          const params =
            limit !== undefined
              ? [conversationId, cursorSentAt, cursorSentAt, cursorId, limit]
              : [conversationId, cursorSentAt, cursorSentAt, cursorId];
          const { rows } = await db.execute(sql, params);
          return rows.map(rowToMessage);
        }

        const sql =
          limit !== undefined
            ? `SELECT * FROM messages
               WHERE conversation_id = ?
               ORDER BY sent_at ASC, message_id ASC
               LIMIT ?`
            : `SELECT * FROM messages
               WHERE conversation_id = ?
               ORDER BY sent_at ASC, message_id ASC`;
        const params = limit !== undefined ? [conversationId, limit] : [conversationId];
        const { rows } = await db.execute(sql, params);
        return rows.map(rowToMessage);
      });
    },

    async updateReceipt(messageId, status) {
      await withDb(async (db) => {
        const { rows } = await db.execute(
          'SELECT receipt_status FROM messages WHERE message_id = ?',
          [messageId],
        );
        if (!rows[0]) return;
        const current = String(rows[0].receipt_status) as MessageReceiptStatus;
        if (RECEIPT_RANK[status] <= RECEIPT_RANK[current]) return;
        await db.execute(
          'UPDATE messages SET receipt_status = ? WHERE message_id = ?',
          [status, messageId],
        );
      });
    },

    async updateMediaTransferState(messageId: string, transferState: MediaTransferState) {
      await withDb(async (db) => {
        const { rows } = await db.execute(
          'SELECT media_json FROM messages WHERE message_id = ?',
          [messageId],
        );
        if (!rows[0] || rows[0].media_json == null) return;
        const current = JSON.parse(String(rows[0].media_json)) as StoredMediaAttachment;
        const updated: StoredMediaAttachment = { ...current, transferState };
        await db.execute(
          'UPDATE messages SET media_json = ? WHERE message_id = ?',
          [JSON.stringify(updated), messageId],
        );
      });
    },

    async bufferPreWelcome(groupId, envelope) {
      await withDb(async (db) => {
        await db.execute(
          `INSERT INTO pre_welcome (group_id, envelope_id, conversation_id, ciphertext, received_at)
           VALUES (?, ?, ?, ?, ?)`,
          [
            groupId,
            envelope.envelopeId,
            envelope.conversationId ?? null,
            envelope.ciphertext,
            envelope.receivedAt,
          ],
        );
      });
    },

    async drainPreWelcome(groupId) {
      return withDb(async (db) => {
        const { rows } = await db.execute(
          `SELECT seq, group_id, envelope_id, conversation_id, ciphertext, received_at
           FROM pre_welcome
           WHERE group_id = ?
           ORDER BY seq ASC`,
          [groupId],
        );
        if (rows.length === 0) return [];
        const maxSeq = Number(rows[rows.length - 1].seq);
        await db.execute(
          'DELETE FROM pre_welcome WHERE group_id = ? AND seq <= ?',
          [groupId, maxSeq],
        );
        return rows.map(rowToEnvelope);
      });
    },

    async exportHistoryWindow(sinceMs: number) {
      return withDb(async (db) => {
        const { rows: convRows } = await db.execute(
          'SELECT * FROM conversations ORDER BY last_message_at DESC, updated_at DESC, conversation_id ASC',
        );
        const { rows: msgRows } = await db.execute(
          'SELECT * FROM messages WHERE sent_at >= ? ORDER BY sent_at ASC, message_id ASC',
          [sinceMs],
        );
        return {
          conversations: convRows.map(rowToConversation),
          messages: msgRows.map(rowToMessage),
        };
      });
    },

    async importHistoryBatch(conversations: StoredConversation[], messages: StoredMessage[]) {
      return withDb(async (db) => {
        let importedConversations = 0;
        let importedMessages = 0;
        await db.execute('BEGIN TRANSACTION');
        try {
          for (const c of conversations) {
            const { rows } = await db.execute(
              'SELECT * FROM conversations WHERE conversation_id = ?',
              [c.conversationId],
            );
            if (!rows[0]) {
              await db.execute(
                `INSERT OR IGNORE INTO conversations (
                  conversation_id, group_id, kind, peer_account_id, peer_device_id, peer_device_ids_json,
                  peer_display_name, last_message_at, last_message_preview, unread_count, created_at, updated_at, group_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  c.conversationId,
                  c.groupId,
                  c.kind ?? 'dm',
                  c.peerAccountId,
                  c.peerDeviceId,
                  c.peerDeviceIds ? JSON.stringify(c.peerDeviceIds) : null,
                  c.peerDisplayName ?? null,
                  c.lastMessageAt,
                  c.lastMessagePreview ?? null,
                  c.unreadCount,
                  c.createdAt,
                  c.updatedAt,
                  c.group ? JSON.stringify(c.group) : null,
                ],
              );
              importedConversations += 1;
            }
          }
          for (const m of messages) {
            const { rows } = await db.execute('SELECT 1 FROM messages WHERE message_id = ?', [m.messageId]);
            if (!rows[0]) {
              await db.execute(
                `INSERT OR IGNORE INTO messages (
                  message_id, conversation_id, sender_account_id, sender_device_id, body,
                  sent_at, received_at, receipt_status, is_outgoing, envelope_id,
                  media_json, call_event_json, call_id, system_event_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  m.messageId,
                  m.conversationId,
                  m.senderAccountId,
                  m.senderDeviceId,
                  m.body,
                  m.sentAt,
                  m.receivedAt,
                  m.receiptStatus,
                  m.isOutgoing ? 1 : 0,
                  m.envelopeId ?? null,
                  m.media ? JSON.stringify(m.media) : null,
                  m.callEvent ? JSON.stringify(m.callEvent) : null,
                  m.callEvent?.callId ?? null,
                  m.systemEvent ? JSON.stringify(m.systemEvent) : null,
                ],
              );
              importedMessages += 1;
            }
          }
          await db.execute('COMMIT');
        } catch (err) {
          await db.execute('ROLLBACK');
          throw err;
        }
        return { importedConversations, importedMessages };
      });
    },

    async saveProfileName(accountId, name, updatedAt) {
      await withDb(async (db) => {
        await db.execute(
          'INSERT OR REPLACE INTO profile_names (account_id, name, updated_at) VALUES (?, ?, ?)',
          [accountId, name, updatedAt],
        );
      });
    },

    async listProfileNames() {
      return withDb(async (db) => {
        const { rows } = await db.execute(
          'SELECT account_id, name, updated_at FROM profile_names ORDER BY account_id ASC',
        );
        return rows.map(
          (row): StoredProfileName => ({
            accountId: String(row.account_id),
            name: String(row.name),
            updatedAt: Number(row.updated_at),
          }),
        );
      });
    },

    async clearAll() {
      await withDb(async (db) => {
        await db.execute('DELETE FROM conversations');
        await db.execute('DELETE FROM messages');
        await db.execute('DELETE FROM pre_welcome');
        await db.execute('DELETE FROM profile_names');
      });
    },
  };
}
