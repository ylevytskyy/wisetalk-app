import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  BufferedEnvelope,
  StoredConversation,
  StoredMediaAttachment,
  StoredMessage,
} from './message-store';
import { createMessageStore } from './message-store.native';
import { createSecretStore, type SecureStoreLike } from './secret-store.native';
import { nodeOpenDb } from './test-support/node-sqlcipher';

const SENTINEL_MSG = 'SENTINEL_MSG_BODY_9911';
const SENTINEL_CONV = 'SENTINEL_CONV_PREVIEW_9911';
const SENTINEL_ENV = 'SENTINEL_PRE_WELCOME_9911';

const fakeSecureStore = (backing = new Map<string, string>()): SecureStoreLike => ({
  getItemAsync: async (k) => backing.get(k) ?? null,
  setItemAsync: async (k, v) => void backing.set(k, v),
  deleteItemAsync: async (k) => void backing.delete(k),
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'wt-msg-store-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const diskBytes = () =>
  Buffer.concat(readdirSync(dir).map((f) => readFileSync(join(dir, f))));

const makeConversation = (overrides: Partial<StoredConversation> = {}): StoredConversation => ({
  conversationId: 'conv-1',
  groupId: 'group-1',
  kind: 'dm',
  peerAccountId: 'acc-bob',
  peerDeviceId: 'dev-bob-1',
  peerDisplayName: 'Bob',
  lastMessageAt: 1000,
  lastMessagePreview: 'Hello',
  unreadCount: 0,
  createdAt: 900,
  updatedAt: 1000,
  ...overrides,
});

const makeMessage = (overrides: Partial<StoredMessage> = {}): StoredMessage => ({
  messageId: 'msg-1',
  conversationId: 'conv-1',
  senderAccountId: 'acc-alice',
  senderDeviceId: 'dev-alice-1',
  body: 'Hi Bob',
  sentAt: 1000,
  receivedAt: 1001,
  receiptStatus: 'sending',
  isOutgoing: true,
  envelopeId: 'env-1',
  ...overrides,
});

const makeEnvelope = (overrides: Partial<BufferedEnvelope> = {}): BufferedEnvelope => ({
  envelopeId: 'env-pre-1',
  groupId: 'group-pre-1',
  conversationId: 'conv-pre-1',
  ciphertext: new TextEncoder().encode('cipher-1'),
  receivedAt: 2000,
  ...overrides,
});

describe('native MessageStore (SQLCipher)', () => {
  const setup = (
    secrets = createSecretStore({ secureStore: fakeSecureStore() }),
    opened: Array<{ name: string; encryptionKey?: string }> = [],
  ) => ({
    secrets,
    opened,
    openStore: () => createMessageStore({ secrets, openDb: nodeOpenDb(dir, opened) }),
  });

  it('starts empty for conversations and messages', async () => {
    const store = await setup().openStore();
    expect(await store.listConversations()).toEqual([]);
    expect(await store.getConversation('missing')).toBeNull();
    expect(await store.listMessages('conv-1')).toEqual([]);
  });

  it('persists conversations across reopen in deterministic order and supports upsert', async () => {
    const { openStore } = setup();
    const store = await openStore();

    const c1 = makeConversation({ conversationId: 'conv-a', lastMessageAt: 1000, updatedAt: 1000 });
    const c2 = makeConversation({ conversationId: 'conv-b', lastMessageAt: 3000, updatedAt: 3000 });
    const c3 = makeConversation({ conversationId: 'conv-c', lastMessageAt: 2000, updatedAt: 2000 });
    const c4 = makeConversation({ conversationId: 'conv-d', lastMessageAt: 2000, updatedAt: 2500 });

    await store.upsertConversation(c1);
    await store.upsertConversation(c2);
    await store.upsertConversation(c3);
    await store.upsertConversation(c4);

    // Update c1 in-place
    const c1Updated = { ...c1, lastMessageAt: 4000, lastMessagePreview: 'Updated', unreadCount: 2, updatedAt: 4000 };
    await store.upsertConversation(c1Updated);

    // Reopen fresh instance
    const reopened = await openStore();
    const list = await reopened.listConversations();
    expect(list.map((c) => c.conversationId)).toEqual(['conv-a', 'conv-b', 'conv-d', 'conv-c']);
    expect(await reopened.getConversation('conv-a')).toEqual(c1Updated);
  });

  it('persists messages across reopen in deterministic order with cursor/limit pagination', async () => {
    const { openStore } = setup();
    const store = await openStore();

    const m1 = makeMessage({ messageId: 'm-1', sentAt: 1000, body: 'first' });
    const m2 = makeMessage({ messageId: 'm-2a', sentAt: 2000, body: 'second-a' });
    const m3 = makeMessage({ messageId: 'm-2b', sentAt: 2000, body: 'second-b' });
    const m4 = makeMessage({ messageId: 'm-3', sentAt: 3000, body: 'third' });
    const other = makeMessage({ messageId: 'm-other', conversationId: 'conv-2', sentAt: 1500, body: 'other' });

    // Save out of order
    await store.saveMessage(m4);
    await store.saveMessage(m3);
    await store.saveMessage(other);
    await store.saveMessage(m1);
    await store.saveMessage(m2);

    const reopened = await openStore();
    expect(await reopened.listMessages('conv-1')).toEqual([m1, m2, m3, m4]);

    // Cursor + limit pagination
    const page1 = await reopened.listMessages('conv-1', undefined, 2);
    expect(page1.map((m) => m.messageId)).toEqual(['m-1', 'm-2a']);

    const page2 = await reopened.listMessages('conv-1', page1[1].messageId, 2);
    expect(page2.map((m) => m.messageId)).toEqual(['m-2b', 'm-3']);

    const page3 = await reopened.listMessages('conv-1', page2[1].messageId, 2);
    expect(page3).toEqual([]);

    expect(await reopened.listMessages('conv-1', 'unknown-cursor', 10)).toEqual([]);
    expect(await reopened.listMessages('conv-1', undefined, 0)).toEqual([]);
  });

  it('enforces monotonic receipt upgrades and persists them across reopen', async () => {
    const { openStore } = setup();
    const store = await openStore();

    await store.saveMessage(makeMessage({ messageId: 'm-r', receiptStatus: 'sending' }));
    await store.updateReceipt('m-r', 'sent');
    await store.updateReceipt('m-r', 'sending'); // downgrade ignored
    expect((await store.listMessages('conv-1'))[0].receiptStatus).toBe('sent');

    await store.updateReceipt('m-r', 'delivered');
    await store.updateReceipt('m-r', 'sent'); // downgrade ignored
    expect((await store.listMessages('conv-1'))[0].receiptStatus).toBe('delivered');

    await store.updateReceipt('m-r', 'read');
    await store.updateReceipt('m-r', 'delivered'); // downgrade ignored
    await store.updateReceipt('m-r', 'sent'); // downgrade ignored
    await store.updateReceipt('m-r', 'sending'); // downgrade ignored

    // Re-saving same message with lower receipt must not downgrade
    await store.saveMessage(makeMessage({ messageId: 'm-r', receiptStatus: 'sent' }));

    // Updating non-existent message is a safe no-op
    await expect(store.updateReceipt('no-such-msg', 'read')).resolves.toBeUndefined();

    const reopened = await openStore();
    expect((await reopened.listMessages('conv-1'))[0].receiptStatus).toBe('read');
  }, 15_000);

  it('exports history window (>= sinceMs) and imports batch atomically without clobbering existing rows', async () => {
    const { openStore } = setup();
    const store = await openStore();

    await store.upsertConversation(
      makeConversation({ conversationId: 'conv-h', peerDeviceIds: ['dev-1', 'dev-2'] }),
    );
    await store.saveMessage(makeMessage({ messageId: 'm-old', conversationId: 'conv-h', sentAt: 100 }));
    await store.saveMessage(makeMessage({ messageId: 'm-new', conversationId: 'conv-h', sentAt: 1000 }));

    const exported = await store.exportHistoryWindow(500);
    expect(exported.conversations).toHaveLength(1);
    expect(exported.conversations[0].peerDeviceIds).toEqual(['dev-1', 'dev-2']);
    expect(exported.messages.map((m) => m.messageId)).toEqual(['m-new']);

    const target = setup();
    const targetStore = await target.openStore();
    await targetStore.saveMessage(makeMessage({ messageId: 'm-live', conversationId: 'conv-h', sentAt: 2000 }));

    const imported = await targetStore.importHistoryBatch(exported.conversations, exported.messages);
    expect(imported).toEqual({ importedConversations: 1, importedMessages: 1 });
    const msgs = await targetStore.listMessages('conv-h');
    expect(msgs.map((m) => m.messageId)).toEqual(['m-new', 'm-live']);
  }, 15_000);

  it('keeps zero plaintext sentinel strings in raw SQLCipher database file bytes', async () => {
    const { openStore } = setup();
    const store = await openStore();

    await store.upsertConversation(
      makeConversation({ peerDisplayName: SENTINEL_CONV, lastMessagePreview: SENTINEL_CONV }),
    );
    await store.saveMessage(makeMessage({ body: SENTINEL_MSG }));
    await store.bufferPreWelcome(
      'group-sec',
      makeEnvelope({ groupId: 'group-sec', ciphertext: new TextEncoder().encode(SENTINEL_ENV) }),
    );

    const bytes = diskBytes();
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from(SENTINEL_MSG))).toBe(false);
    expect(bytes.includes(Buffer.from(SENTINEL_CONV))).toBe(false);
    expect(bytes.includes(Buffer.from(SENTINEL_ENV))).toBe(false);

    // Control: unencrypted SQLite does expose the sentinel, proving this check can fail.
    const plain = nodeOpenDb(dir)({ name: 'control-plain.db' });
    await plain.execute('CREATE TABLE t (b TEXT)');
    await plain.execute('INSERT INTO t VALUES (?)', [SENTINEL_MSG]);
    plain.close();
    expect(readFileSync(join(dir, 'control-plain.db')).includes(Buffer.from(SENTINEL_MSG))).toBe(true);
  });

  it('buffers pre-Welcome envelopes in arrival order and drains them atomically per groupId', async () => {
    const { openStore } = setup();
    const store = await openStore();

    const e1 = makeEnvelope({ envelopeId: 'e-1', groupId: 'g-1', ciphertext: new Uint8Array([1, 2, 3]), receivedAt: 300 });
    const e2 = makeEnvelope({ envelopeId: 'e-2', groupId: 'g-1', ciphertext: new Uint8Array([4, 5, 6]), receivedAt: 100 });
    const e3 = makeEnvelope({ envelopeId: 'e-3', groupId: 'g-1', ciphertext: new Uint8Array([7, 8, 9]), receivedAt: 200 });
    const other = makeEnvelope({ envelopeId: 'e-other', groupId: 'g-2', ciphertext: new Uint8Array([9, 9]), receivedAt: 50 });

    await store.bufferPreWelcome('g-1', e1);
    await store.bufferPreWelcome('g-2', other);
    await store.bufferPreWelcome('g-1', e2);
    await store.bufferPreWelcome('g-1', e3);

    const reopened = await openStore();
    const drained = await reopened.drainPreWelcome('g-1');
    expect(drained.map((e) => e.envelopeId)).toEqual(['e-1', 'e-2', 'e-3']);
    expect(Array.from(drained[0].ciphertext)).toEqual([1, 2, 3]);
    expect(Array.from(drained[1].ciphertext)).toEqual([4, 5, 6]);
    expect(Array.from(drained[2].ciphertext)).toEqual([7, 8, 9]);

    // Second drain is empty
    expect(await reopened.drainPreWelcome('g-1')).toEqual([]);

    // Other group's buffer is untouched
    const drainedOther = await reopened.drainPreWelcome('g-2');
    expect(drainedOther.map((e) => e.envelopeId)).toEqual(['e-other']);
  });

  it('clears all conversations, messages, and pre-Welcome buffers on clearAll()', async () => {
    const { openStore } = setup();
    const store = await openStore();

    await store.upsertConversation(makeConversation());
    await store.saveMessage(makeMessage());
    await store.bufferPreWelcome('g-clear', makeEnvelope({ groupId: 'g-clear' }));

    await store.clearAll();

    const reopened = await openStore();
    expect(await reopened.listConversations()).toEqual([]);
    expect(await reopened.listMessages('conv-1')).toEqual([]);
    expect(await reopened.drainPreWelcome('g-clear')).toEqual([]);
  });

  it('cannot read the database with a wrong key and resets cleanly if storage key is cleared', async () => {
    const { openStore, secrets } = setup();
    const store = await openStore();
    await store.saveMessage(makeMessage({ body: SENTINEL_MSG }));

    const wrong = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: 'f'.repeat(64) });
    await expect(wrong.execute('SELECT * FROM messages')).rejects.toThrow();
    wrong.close();

    await secrets.delete('storage-key');
    const fresh = await openStore();
    expect(await fresh.listMessages('conv-1')).toEqual([]);
  });

  it('persists StoredMediaAttachment, supports getMessage and updateMediaTransferState, and encrypts media metadata', async () => {
    const { openStore } = setup();
    const store = await openStore();

    const media: StoredMediaAttachment = {
      mediaKind: 'image',
      blobId: 'blob-native-1',
      mimeType: 'image/x-sentinel-native-mime',
      fileName: 'SENTINEL_FILENAME_NATIVE_9911.jpg',
      byteSize: 8192,
      ciphertextSize: 8208,
      chunkSize: 65536,
      blobKeyBase64: 'U0VOVElORUxfTkFUSVZFX0tFWQ==',
      saltBase64: 'U0VOVElORUxfTkFUSVZFX1NBTFQ=',
      ciphertextSha256Hex: 'b'.repeat(64),
      width: 1280,
      height: 720,
      durationMs: 1500,
      waveform: [0.2, 0.8],
      thumbnailBase64: 'U0VOVElORUxfTkFUSVZFX1RIVU1C',
      transferState: 'pending_download',
    };

    const mediaMsg = makeMessage({ messageId: 'm-media-1', body: 'Photo', media });
    const textMsg = makeMessage({ messageId: 'm-text-1', body: 'Hello' });

    await store.saveMessage(mediaMsg);
    await store.saveMessage(textMsg);

    expect(await store.getMessage('missing')).toBeNull();
    expect(await store.getMessage('m-media-1')).toEqual(mediaMsg);
    expect(await store.getMessage('m-text-1')).toEqual(textMsg);

    await store.updateMediaTransferState('m-media-1', 'ready');
    await expect(store.updateMediaTransferState('m-text-1', 'ready')).resolves.toBeUndefined();
    await expect(store.updateMediaTransferState('missing', 'ready')).resolves.toBeUndefined();

    const reopened = await openStore();
    expect(await reopened.getMessage('m-media-1')).toEqual({
      ...mediaMsg,
      media: { ...media, transferState: 'ready' },
    });
    expect(await reopened.getMessage('m-text-1')).toEqual(textMsg);

    const bytes = diskBytes();
    expect(bytes.includes(Buffer.from(media.fileName))).toBe(false);
    expect(bytes.includes(Buffer.from(media.mimeType))).toBe(false);
    expect(bytes.includes(Buffer.from(media.blobKeyBase64))).toBe(false);
  });

  it('migrates an existing M4 SQLCipher database without media_json cleanly', async () => {
    const backing = new Map<string, string>();
    const keyHex = '12'.repeat(32);
    backing.set('storage-key', keyHex);
    const secrets = createSecretStore({ secureStore: fakeSecureStore(backing) });

    // Create an M4-schema SQLCipher DB (no media_json column, user_version = 0)
    const legacyDb = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: keyHex });
    await legacyDb.execute(
      `CREATE TABLE messages (
        message_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        sender_account_id TEXT NOT NULL,
        sender_device_id TEXT NOT NULL,
        body TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        receipt_status TEXT NOT NULL,
        is_outgoing INTEGER NOT NULL,
        envelope_id TEXT
      )`,
    );
    await legacyDb.execute(
      `INSERT INTO messages (
        message_id, conversation_id, sender_account_id, sender_device_id,
        body, sent_at, received_at, receipt_status, is_outgoing, envelope_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['m-legacy-1', 'conv-1', 'acc-alice', 'dev-alice-1', 'Legacy M4 message', 500, 501, 'read', 1, 'env-old'],
    );
    legacyDb.close();

    // Open with M5 MessageStore -> triggers ALTER TABLE migration
    const store = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    const media: StoredMediaAttachment = {
      mediaKind: 'file',
      blobId: 'blob-migrated-1',
      mimeType: 'application/pdf',
      fileName: 'report.pdf',
      byteSize: 1024,
      ciphertextSize: 1040,
      chunkSize: 65536,
      blobKeyBase64: 'a2V5',
      saltBase64: 'c2FsdA==',
      ciphertextSha256Hex: 'c'.repeat(64),
      transferState: 'uploaded',
    };
    const newMediaMsg = makeMessage({
      messageId: 'm-new-media',
      sentAt: 1000,
      body: 'Attached PDF',
      media,
    });
    await store.saveMessage(newMediaMsg);

    // Reopen again to verify idempotent migration and persistence
    const reopened = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    const messages = await reopened.listMessages('conv-1');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({
      messageId: 'm-legacy-1',
      conversationId: 'conv-1',
      senderAccountId: 'acc-alice',
      senderDeviceId: 'dev-alice-1',
      body: 'Legacy M4 message',
      sentAt: 500,
      receivedAt: 501,
      receiptStatus: 'read',
      isOutgoing: true,
      envelopeId: 'env-old',
    });
    expect(messages[1]).toEqual(newMediaMsg);
  });

  it('migrates an existing M5 SQLCipher database without call_event_json, persists StoredCallEvent, and deduplicates by callId', async () => {
    const backing = new Map<string, string>();
    const keyHex = '34'.repeat(32);
    backing.set('storage-key', keyHex);
    const secrets = createSecretStore({ secureStore: fakeSecureStore(backing) });

    // Create an M5-schema SQLCipher DB (has media_json, user_version = 2, no call_event_json)
    const m5Db = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: keyHex });
    await m5Db.execute(
      `CREATE TABLE messages (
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
        media_json TEXT
      )`,
    );
    await m5Db.execute('PRAGMA user_version = 2');
    await m5Db.execute(
      `INSERT INTO messages (
        message_id, conversation_id, sender_account_id, sender_device_id,
        body, sent_at, received_at, receipt_status, is_outgoing, envelope_id, media_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['m-m5-1', 'conv-1', 'acc-alice', 'dev-alice-1', 'Existing M5 text', 500, 501, 'delivered', 1, 'env-m5', null],
    );
    m5Db.close();

    const store = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    const callEvent = {
      callId: 'SENTINEL_CALL_ID_NATIVE_77',
      callType: 'video' as const,
      outcome: 'completed' as const,
      durationMs: 42_000,
    };
    const callMsg = makeMessage({
      messageId: 'm-call-1',
      sentAt: 1000,
      body: '',
      receiptStatus: 'sent',
      callEvent,
    });
    await store.saveMessage(callMsg);

    // Duplicate callEvent for the same callId with a different messageId must not create a second row
    await store.saveMessage(
      makeMessage({
        messageId: 'm-call-1-dup',
        sentAt: 1005,
        body: '',
        receiptStatus: 'delivered',
        callEvent,
      }),
    );

    const reopened = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    const messages = await reopened.listMessages('conv-1');
    expect(messages).toHaveLength(2);
    expect(messages[0].messageId).toBe('m-m5-1');
    expect(messages[1]).toEqual({ ...callMsg, receiptStatus: 'delivered' });

    const bytes = diskBytes();
    expect(bytes.includes(Buffer.from(callEvent.callId))).toBe(false);
  });

  it('migrates an existing M6 SQLCipher database (user_version 3), defaults legacy conversations to dm, and persists group state + system events encrypted', async () => {
    const backing = new Map<string, string>();
    const keyHex = '56'.repeat(32);
    backing.set('storage-key', keyHex);
    const secrets = createSecretStore({ secureStore: fakeSecureStore(backing) });

    // Create an M6-schema SQLCipher DB (user_version = 3, no kind/group_json/system_event_json)
    const m6Db = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: keyHex });
    await m6Db.execute(
      `CREATE TABLE conversations (
        conversation_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        peer_account_id TEXT NOT NULL,
        peer_device_id TEXT NOT NULL,
        peer_display_name TEXT,
        last_message_at INTEGER NOT NULL,
        last_message_preview TEXT,
        unread_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    );
    await m6Db.execute(
      `CREATE TABLE messages (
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
        call_id TEXT
      )`,
    );
    await m6Db.execute('PRAGMA user_version = 3');
    await m6Db.execute(
      `INSERT INTO conversations (
        conversation_id, group_id, peer_account_id, peer_device_id, peer_display_name,
        last_message_at, last_message_preview, unread_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['conv-m6-dm', 'grp-m6-dm', 'acc-bob', 'dev-bob', 'Bob', 500, 'Legacy DM', 1, 400, 500],
    );
    await m6Db.execute(
      `INSERT INTO messages (
        message_id, conversation_id, sender_account_id, sender_device_id,
        body, sent_at, received_at, receipt_status, is_outgoing, envelope_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['m-m6-1', 'conv-m6-dm', 'acc-bob', 'dev-bob', 'Legacy DM', 500, 501, 'read', 0, 'env-m6'],
    );
    m6Db.close();

    const store = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    const legacyDm = await store.getConversation('conv-m6-dm');
    expect(legacyDm).toMatchObject({
      conversationId: 'conv-m6-dm',
      kind: 'dm',
      peerAccountId: 'acc-bob',
    });

    const groupConv: StoredConversation = {
      conversationId: 'conv-grp-1',
      groupId: 'conv-grp-1',
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 2000,
      lastMessagePreview: 'Group created',
      unreadCount: 0,
      createdAt: 1500,
      updatedAt: 2000,
      group: {
        title: 'SENTINEL_GROUP_TITLE_NATIVE',
        description: 'SENTINEL_GROUP_DESC_NATIVE',
        avatarBlobRef: 'blob-avatar-1',
        avatarKeyHex: 'aa'.repeat(32),
        metaVersion: 2,
        groupMetaKeyHex: 'bb'.repeat(32),
        epoch: 3,
        myRole: 'ADMIN',
        removed: false,
        members: [
          {
            accountId: 'acc-alice',
            role: 'ADMIN',
            joinedAtMs: 1500,
            devices: [{ deviceId: 'dev-alice', identityPublicKeyBase64: 'AQID' }],
          },
        ],
        activeInviteToken: 'tok-xyz',
      },
    };
    await store.upsertConversation(groupConv);

    const sysMsg = makeMessage({
      messageId: 'm-sys-1',
      conversationId: 'conv-grp-1',
      body: '',
      sentAt: 2000,
      systemEvent: {
        kind: 'members_added',
        actorAccountId: 'acc-alice',
        targetAccountIds: ['acc-bob', 'acc-charlie'],
      },
    });
    await store.saveMessage(sysMsg);

    const reopened = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    expect(await reopened.getConversation('conv-grp-1')).toEqual(groupConv);
    expect(await reopened.getMessage('m-sys-1')).toEqual(sysMsg);
    expect(await reopened.listMessages('conv-m6-dm')).toHaveLength(1);

    const bytes = diskBytes();
    expect(bytes.includes(Buffer.from('SENTINEL_GROUP_TITLE_NATIVE'))).toBe(false);
    expect(bytes.includes(Buffer.from('SENTINEL_GROUP_DESC_NATIVE'))).toBe(false);
  });

  it('keeps one profile name per account, latest save wins, persisted across reopen in account order', async () => {
    const { openStore } = setup();
    const store = await openStore();
    expect(await store.listProfileNames()).toEqual([]);

    await store.saveProfileName('acc-zed', 'Zed', 100);
    await store.saveProfileName('acc-alice', 'Alice', 200);
    await store.saveProfileName('acc-alice', 'Ali', 300);

    const reopened = await openStore();
    expect(await reopened.listProfileNames()).toEqual([
      { accountId: 'acc-alice', name: 'Ali', updatedAt: 300 },
      { accountId: 'acc-zed', name: 'Zed', updatedAt: 100 },
    ]);
  });

  it('wipes profile names on clearAll()', async () => {
    const { openStore } = setup();
    const store = await openStore();
    await store.saveProfileName('acc-alice', 'Alice', 100);
    await store.clearAll();
    expect(await (await openStore()).listProfileNames()).toEqual([]);
  });

  it('keeps profile names out of the raw SQLCipher file bytes', async () => {
    const { openStore } = setup();
    const store = await openStore();
    await store.saveProfileName('acc-alice', 'SENTINEL_PROFILE_NAME_9911', 100);
    const bytes = diskBytes();
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from('SENTINEL_PROFILE_NAME_9911'))).toBe(false);
  });

  it('migrates an existing user_version 5 database by adding the profile names table and bumping user_version to 6', async () => {
    const backing = new Map<string, string>();
    const keyHex = '57'.repeat(32);
    backing.set('storage-key', keyHex);
    const secrets = createSecretStore({ secureStore: fakeSecureStore(backing) });

    const old = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: keyHex });
    await old.execute(
      `CREATE TABLE conversations (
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
    );
    await old.execute('PRAGMA user_version = 5');
    await old.execute(
      `INSERT INTO conversations (
        conversation_id, group_id, peer_account_id, peer_device_id, last_message_at, created_at, updated_at
      ) VALUES ('conv-old', 'grp-old', 'acc-bob', 'dev-bob', 1, 1, 1)`,
    );
    old.close();

    const store = await createMessageStore({ secrets, openDb: nodeOpenDb(dir) });
    expect(await store.listProfileNames()).toEqual([]);
    await store.saveProfileName('acc-bob', 'Bob', 5);
    expect((await store.getConversation('conv-old'))?.peerAccountId).toBe('acc-bob');

    const check = nodeOpenDb(dir)({ name: 'messages.db', encryptionKey: keyHex });
    const { rows } = await check.execute('PRAGMA user_version');
    check.close();
    expect(Number(rows[0]?.user_version)).toBe(6);
    expect(await (await createMessageStore({ secrets, openDb: nodeOpenDb(dir) })).listProfileNames()).toEqual([
      { accountId: 'acc-bob', name: 'Bob', updatedAt: 5 },
    ]);
  });
});
