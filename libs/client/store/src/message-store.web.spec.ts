import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type {
  BufferedEnvelope,
  StoredConversation,
  StoredMediaAttachment,
  StoredMessage,
} from './message-store';
import { createMessageStore } from './message-store.web';

const SENTINEL_MSG = 'SENTINEL_MSG_BODY_9911';
const SENTINEL_CONV = 'SENTINEL_CONV_PREVIEW_9911';
const SENTINEL_ENV = 'SENTINEL_PRE_WELCOME_9911';

async function dumpIndexedDb(factory: IDBFactory): Promise<unknown[]> {
  const dbs = await factory.databases();
  const out: unknown[] = [];
  for (const { name } of dbs) {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open(name!);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    for (const store of Array.from(db.objectStoreNames)) {
      const tx = db.transaction(store, 'readonly');
      const all = tx.objectStore(store).getAll();
      await new Promise<void>((res) => (tx.oncomplete = () => res()));
      out.push(...all.result);
    }
    db.close();
  }
  return out;
}

function flatten(v: unknown, acc: number[] = []): number[] {
  if (typeof v === 'string') acc.push(...new TextEncoder().encode(v));
  else if (v instanceof ArrayBuffer) acc.push(...new Uint8Array(v));
  else if (ArrayBuffer.isView(v)) acc.push(...new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  else if (v && typeof v === 'object' && !(v instanceof CryptoKey)) {
    for (const x of Object.values(v)) flatten(x, acc);
  }
  return acc;
}

const contains = (haystack: number[], needle: string) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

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

describe('web MessageStore (IndexedDB + WebCrypto AES-GCM)', () => {
  it('starts empty for conversations and messages', async () => {
    const store = await createMessageStore({ indexedDB: new IDBFactory() });
    expect(await store.listConversations()).toEqual([]);
    expect(await store.getConversation('missing')).toBeNull();
    expect(await store.listMessages('conv-1')).toEqual([]);
  });

  it('persists conversations across reopen in deterministic order and supports upsert', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const c1 = makeConversation({ conversationId: 'conv-a', lastMessageAt: 1000, updatedAt: 1000 });
    const c2 = makeConversation({ conversationId: 'conv-b', lastMessageAt: 3000, updatedAt: 3000 });
    const c3 = makeConversation({ conversationId: 'conv-c', lastMessageAt: 2000, updatedAt: 2000 });
    const c4 = makeConversation({ conversationId: 'conv-d', lastMessageAt: 2000, updatedAt: 2500 });

    await store.upsertConversation(c1);
    await store.upsertConversation(c2);
    await store.upsertConversation(c3);
    await store.upsertConversation(c4);

    const c1Updated = { ...c1, lastMessageAt: 4000, lastMessagePreview: 'Updated', unreadCount: 2, updatedAt: 4000 };
    await store.upsertConversation(c1Updated);

    const reopened = await createMessageStore({ indexedDB: idb });
    const list = await reopened.listConversations();
    expect(list.map((c) => c.conversationId)).toEqual(['conv-a', 'conv-b', 'conv-d', 'conv-c']);
    expect(await reopened.getConversation('conv-a')).toEqual(c1Updated);
  });

  it('persists messages across reopen in deterministic order with cursor/limit pagination', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const m1 = makeMessage({ messageId: 'm-1', sentAt: 1000, body: 'first' });
    const m2 = makeMessage({ messageId: 'm-2a', sentAt: 2000, body: 'second-a' });
    const m3 = makeMessage({ messageId: 'm-2b', sentAt: 2000, body: 'second-b' });
    const m4 = makeMessage({ messageId: 'm-3', sentAt: 3000, body: 'third' });
    const other = makeMessage({ messageId: 'm-other', conversationId: 'conv-2', sentAt: 1500, body: 'other' });

    await store.saveMessage(m4);
    await store.saveMessage(m3);
    await store.saveMessage(other);
    await store.saveMessage(m1);
    await store.saveMessage(m2);

    const reopened = await createMessageStore({ indexedDB: idb });
    expect(await reopened.listMessages('conv-1')).toEqual([m1, m2, m3, m4]);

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
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    await store.saveMessage(makeMessage({ messageId: 'm-r', receiptStatus: 'sending' }));
    await store.updateReceipt('m-r', 'sent');
    await store.updateReceipt('m-r', 'sending');
    expect((await store.listMessages('conv-1'))[0].receiptStatus).toBe('sent');

    await store.updateReceipt('m-r', 'delivered');
    await store.updateReceipt('m-r', 'sent');
    expect((await store.listMessages('conv-1'))[0].receiptStatus).toBe('delivered');

    await store.updateReceipt('m-r', 'read');
    await store.updateReceipt('m-r', 'delivered');
    await store.updateReceipt('m-r', 'sent');
    await store.updateReceipt('m-r', 'sending');

    await store.saveMessage(makeMessage({ messageId: 'm-r', receiptStatus: 'sent' }));
    await expect(store.updateReceipt('no-such-msg', 'read')).resolves.toBeUndefined();

    const reopened = await createMessageStore({ indexedDB: idb });
    expect((await reopened.listMessages('conv-1'))[0].receiptStatus).toBe('read');
  });

  it('keeps zero plaintext sentinel strings in raw IndexedDB values and uses a non-extractable AES-GCM key', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    await store.upsertConversation(
      makeConversation({ peerDisplayName: SENTINEL_CONV, lastMessagePreview: SENTINEL_CONV }),
    );
    await store.saveMessage(makeMessage({ body: SENTINEL_MSG }));
    await store.bufferPreWelcome(
      'group-sec',
      makeEnvelope({ groupId: 'group-sec', ciphertext: new TextEncoder().encode(SENTINEL_ENV) }),
    );

    const raw = await dumpIndexedDb(idb);
    expect(raw.length).toBeGreaterThan(0);
    const flat = flatten(raw);
    expect(contains(flat, SENTINEL_MSG)).toBe(false);
    expect(contains(flat, SENTINEL_CONV)).toBe(false);
    expect(contains(flat, SENTINEL_ENV)).toBe(false);

    const keys = raw.filter((r): r is CryptoKey => r instanceof CryptoKey);
    expect(keys).toHaveLength(1);
    expect(keys[0].extractable).toBe(false);
    expect(keys[0].algorithm.name).toBe('AES-GCM');
    await expect(crypto.subtle.exportKey('raw', keys[0])).rejects.toThrow();
  });

  it('buffers pre-Welcome envelopes in arrival order and drains them atomically per groupId', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const e1 = makeEnvelope({ envelopeId: 'e-1', groupId: 'g-1', ciphertext: new Uint8Array([1, 2, 3]), receivedAt: 300 });
    const e2 = makeEnvelope({ envelopeId: 'e-2', groupId: 'g-1', ciphertext: new Uint8Array([4, 5, 6]), receivedAt: 100 });
    const e3 = makeEnvelope({ envelopeId: 'e-3', groupId: 'g-1', ciphertext: new Uint8Array([7, 8, 9]), receivedAt: 200 });
    const other = makeEnvelope({ envelopeId: 'e-other', groupId: 'g-2', ciphertext: new Uint8Array([9, 9]), receivedAt: 50 });

    await store.bufferPreWelcome('g-1', e1);
    await store.bufferPreWelcome('g-2', other);
    await store.bufferPreWelcome('g-1', e2);
    await store.bufferPreWelcome('g-1', e3);

    const reopened = await createMessageStore({ indexedDB: idb });
    const drained = await reopened.drainPreWelcome('g-1');
    expect(drained.map((e) => e.envelopeId)).toEqual(['e-1', 'e-2', 'e-3']);
    expect(Array.from(drained[0].ciphertext)).toEqual([1, 2, 3]);
    expect(Array.from(drained[1].ciphertext)).toEqual([4, 5, 6]);
    expect(Array.from(drained[2].ciphertext)).toEqual([7, 8, 9]);

    expect(await reopened.drainPreWelcome('g-1')).toEqual([]);

    const drainedOther = await reopened.drainPreWelcome('g-2');
    expect(drainedOther.map((e) => e.envelopeId)).toEqual(['e-other']);
  });

  it('clears all conversations, messages, and pre-Welcome buffers on clearAll()', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    await store.upsertConversation(makeConversation());
    await store.saveMessage(makeMessage());
    await store.bufferPreWelcome('g-clear', makeEnvelope({ groupId: 'g-clear' }));

    await store.clearAll();

    const reopened = await createMessageStore({ indexedDB: idb });
    expect(await reopened.listConversations()).toEqual([]);
    expect(await reopened.listMessages('conv-1')).toEqual([]);
    expect(await reopened.drainPreWelcome('g-clear')).toEqual([]);
  });

  it('persists StoredMediaAttachment, supports getMessage and updateMediaTransferState, and encrypts media metadata', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const media: StoredMediaAttachment = {
      mediaKind: 'voice',
      blobId: 'blob-web-1',
      mimeType: 'audio/x-sentinel-web-mime',
      fileName: 'SENTINEL_FILENAME_WEB_9911.webm',
      byteSize: 4096,
      ciphertextSize: 4112,
      chunkSize: 65536,
      blobKeyBase64: 'U0VOVElORUxfQkxPQl9LRVk=',
      saltBase64: 'U0VOVElORUxfU0FMVA==',
      ciphertextSha256Hex: 'a'.repeat(64),
      width: 320,
      height: 240,
      durationMs: 4200,
      waveform: [0.1, 0.5, 0.9, 0.3],
      thumbnailBase64: 'U0VOVElORUxfVEhVTUI=',
      transferState: 'uploading',
    };

    const mediaMsg = makeMessage({ messageId: 'm-media-1', body: 'Voice note', media });
    const textMsg = makeMessage({ messageId: 'm-text-1', body: 'Plain text' });

    await store.saveMessage(mediaMsg);
    await store.saveMessage(textMsg);

    expect(await store.getMessage('missing')).toBeNull();
    expect(await store.getMessage('m-media-1')).toEqual(mediaMsg);
    expect(await store.getMessage('m-text-1')).toEqual(textMsg);

    await store.updateMediaTransferState('m-media-1', 'ready');
    await expect(store.updateMediaTransferState('m-text-1', 'ready')).resolves.toBeUndefined();
    await expect(store.updateMediaTransferState('missing', 'ready')).resolves.toBeUndefined();

    const reopened = await createMessageStore({ indexedDB: idb });
    const loaded = await reopened.getMessage('m-media-1');
    expect(loaded).toEqual({
      ...mediaMsg,
      media: { ...media, transferState: 'ready' },
    });
    expect(await reopened.getMessage('m-text-1')).toEqual(textMsg);

    const raw = await dumpIndexedDb(idb);
    const flat = flatten(raw);
    expect(contains(flat, media.fileName)).toBe(false);
    expect(contains(flat, media.mimeType)).toBe(false);
    expect(contains(flat, media.blobKeyBase64)).toBe(false);
  });

  it('persists StoredCallEvent, encrypts it in IndexedDB, and deduplicates by callId', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const callEvent = {
      callId: 'SENTINEL_CALL_ID_WEB_88',
      callType: 'audio' as const,
      outcome: 'missed' as const,
    };
    const callMsg = makeMessage({
      messageId: 'm-call-web-1',
      sentAt: 2000,
      body: '',
      receiptStatus: 'sent',
      callEvent,
    });
    const textMsg = makeMessage({ messageId: 'm-text-web-1', sentAt: 1000, body: 'Before call' });

    await store.saveMessage(textMsg);
    await store.saveMessage(callMsg);

    // Duplicate callEvent with the same callId but a new messageId must not create a second row
    await store.saveMessage(
      makeMessage({
        messageId: 'm-call-web-1-dup',
        sentAt: 2010,
        body: '',
        receiptStatus: 'read',
        callEvent,
      }),
    );

    const reopened = await createMessageStore({ indexedDB: idb });
    const messages = await reopened.listMessages('conv-1');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual(textMsg);
    expect(messages[1]).toEqual({ ...callMsg, receiptStatus: 'read' });

    const raw = await dumpIndexedDb(idb);
    const flat = flatten(raw);
    expect(contains(flat, callEvent.callId)).toBe(false);
  });

  it('defaults legacy conversations to dm and persists group state + system events encrypted in IndexedDB', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });

    const legacyDm = makeConversation({ conversationId: 'conv-dm-legacy' });
    await store.upsertConversation(legacyDm);

    const groupConv: StoredConversation = {
      conversationId: 'conv-grp-web-1',
      groupId: 'conv-grp-web-1',
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 3000,
      unreadCount: 0,
      createdAt: 2000,
      updatedAt: 3000,
      group: {
        title: 'SENTINEL_GROUP_TITLE_WEB',
        description: 'SENTINEL_GROUP_DESC_WEB',
        metaVersion: 1,
        groupMetaKeyHex: 'cc'.repeat(32),
        epoch: 1,
        myRole: 'MEMBER',
        removed: false,
        members: [
          {
            accountId: 'acc-bob',
            role: 'MEMBER',
            joinedAtMs: 2000,
            devices: [{ deviceId: 'dev-bob', identityPublicKeyBase64: 'BAUG' }],
          },
        ],
      },
    };
    await store.upsertConversation(groupConv);

    const sysMsg = makeMessage({
      messageId: 'm-sys-web-1',
      conversationId: 'conv-grp-web-1',
      body: '',
      sentAt: 3000,
      systemEvent: {
        kind: 'metadata_updated',
        actorAccountId: 'acc-alice',
        newTitle: 'SENTINEL_GROUP_TITLE_WEB',
      },
    });
    await store.saveMessage(sysMsg);

    const reopened = await createMessageStore({ indexedDB: idb });
    expect((await reopened.getConversation('conv-dm-legacy'))?.kind).toBe('dm');
    expect(await reopened.getConversation('conv-grp-web-1')).toEqual(groupConv);
    expect(await reopened.getMessage('m-sys-web-1')).toEqual(sysMsg);

    const raw = await dumpIndexedDb(idb);
    const flat = flatten(raw);
    expect(contains(flat, 'SENTINEL_GROUP_TITLE_WEB')).toBe(false);
    expect(contains(flat, 'SENTINEL_GROUP_DESC_WEB')).toBe(false);
  });

  it('keeps one profile name per account, latest save wins, persisted across reopen in account order', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });
    expect(await store.listProfileNames()).toEqual([]);

    await store.saveProfileName('acc-zed', 'Zed', 100);
    await store.saveProfileName('acc-alice', 'Alice', 200);
    await store.saveProfileName('acc-alice', 'Ali', 300);

    const reopened = await createMessageStore({ indexedDB: idb });
    expect(await reopened.listProfileNames()).toEqual([
      { accountId: 'acc-alice', name: 'Ali', updatedAt: 300 },
      { accountId: 'acc-zed', name: 'Zed', updatedAt: 100 },
    ]);
  });

  it('wipes profile names on clearAll()', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });
    await store.saveProfileName('acc-alice', 'Alice', 100);
    await store.clearAll();
    expect(await (await createMessageStore({ indexedDB: idb })).listProfileNames()).toEqual([]);
  });

  it('keeps profile names out of raw IndexedDB values', async () => {
    const idb = new IDBFactory();
    const store = await createMessageStore({ indexedDB: idb });
    await store.saveProfileName('acc-alice', 'SENTINEL_PROFILE_NAME_9911', 100);
    const flat = flatten(await dumpIndexedDb(idb));
    expect(flat.length).toBeGreaterThan(0);
    expect(contains(flat, 'SENTINEL_PROFILE_NAME_9911')).toBe(false);
  });

  it('upgrades an existing version 1 database by adding the profile names object store', async () => {
    const idb = new IDBFactory();
    const v1 = await new Promise<IDBDatabase>((res, rej) => {
      const req = idb.open('wisetalk-messages', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('keys');
        db.createObjectStore('conversations');
        db.createObjectStore('messages');
        db.createObjectStore('pre_welcome', { autoIncrement: true });
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    v1.close();

    const store = await createMessageStore({ indexedDB: idb });
    await store.saveProfileName('acc-bob', 'Bob', 5);
    expect(await (await createMessageStore({ indexedDB: idb })).listProfileNames()).toEqual([
      { accountId: 'acc-bob', name: 'Bob', updatedAt: 5 },
    ]);
  });
});
