import { webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DeviceDto, DevicesApi, TransfersApi } from '@wisetalk/client-api';
import type { MessageStore, StoredConversation, StoredMessage } from '@wisetalk/client-store';
import { DevicesEngine, type ConversationSyncDelegate } from './devices-engine';
import { HISTORY_WINDOW_MS } from './history-archive';
import { buildLinkUri, parseLinkUri, toBase64 } from './link-uri';

const NOW = 1_800_000_000_000;

function createMemoryMessageStore(): MessageStore {
  const convs = new Map<string, StoredConversation>();
  const msgs = new Map<string, StoredMessage>();
  return {
    upsertConversation: async (c) => void convs.set(c.conversationId, c),
    listConversations: async () => [...convs.values()],
    getConversation: async (id) => convs.get(id) ?? null,
    saveMessage: async (m) => void msgs.set(m.messageId, m),
    getMessage: async (id) => msgs.get(id) ?? null,
    listMessages: async (convId) =>
      [...msgs.values()]
        .filter((m) => m.conversationId === convId)
        .sort((a, b) => a.sentAt - b.sentAt || (a.messageId < b.messageId ? -1 : 1)),
    updateReceipt: async () => undefined,
    updateMediaTransferState: async () => undefined,
    bufferPreWelcome: async () => undefined,
    drainPreWelcome: async () => [],
    exportHistoryWindow: async (sinceMs) => ({
      conversations: [...convs.values()],
      messages: [...msgs.values()]
        .filter((m) => m.sentAt >= sinceMs)
        .sort((a, b) => a.sentAt - b.sentAt || (a.messageId < b.messageId ? -1 : 1)),
    }),
    importHistoryBatch: async (inConvs, inMsgs) => {
      let importedConversations = 0;
      let importedMessages = 0;
      for (const c of inConvs) {
        if (!convs.has(c.conversationId)) {
          convs.set(c.conversationId, c);
          importedConversations += 1;
        }
      }
      for (const m of inMsgs) {
        if (!msgs.has(m.messageId)) {
          msgs.set(m.messageId, m);
          importedMessages += 1;
        }
      }
      return { importedConversations, importedMessages };
    },
    saveProfileName: async () => undefined,
    listProfileNames: async () => [],
    clearAll: async () => {
      convs.clear();
      msgs.clear();
    },
  };
}

describe('link-uri & DevicesEngine (real OpenMLS WASM)', () => {
  it('round-trips wisetalk://link URI and rejects malformed URIs', () => {
    const secret = webcrypto.getRandomValues(new Uint8Array(32));
    const pk = webcrypto.getRandomValues(new Uint8Array(32));
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const uri = buildLinkUri({ sessionId, linkSecret: secret, identityPublicKey: pk });
    expect(parseLinkUri(uri)).toEqual({ sessionId, linkSecret: secret, identityPublicKey: pk });
    expect(parseLinkUri('https://example.com')).toBeNull();
    expect(parseLinkUri('wisetalk://link?s=not-a-uuid&k=abc&pk=def')).toBeNull();
  });

  it('transfers only <= 30-day history E2EE (with salt + chunkSize), preserves live messages, acks blob, and wipes on revoke', async () => {
    const primaryStore = createMemoryMessageStore();
    const linkedStore = createMemoryMessageStore();

    const convId = 'conv-dm-1';
    await primaryStore.upsertConversation({
      conversationId: convId,
      groupId: convId,
      kind: 'dm',
      peerAccountId: 'bob-acc',
      peerDeviceId: 'bob-dev-1',
      peerDeviceIds: ['bob-dev-1', 'bob-dev-2'],
      peerDisplayName: 'Bob',
      lastMessageAt: NOW - 1000,
      lastMessagePreview: 'recent',
      unreadCount: 0,
      createdAt: NOW - 50 * 86_400_000,
      updatedAt: NOW - 1000,
    });
    // Old message (> 30 days) — must be excluded from transfer.
    await primaryStore.saveMessage({
      messageId: 'msg-old-45d',
      conversationId: convId,
      senderAccountId: 'bob-acc',
      senderDeviceId: 'bob-dev-1',
      body: 'too old',
      sentAt: NOW - HISTORY_WINDOW_MS - 15 * 86_400_000,
      receivedAt: NOW - HISTORY_WINDOW_MS - 15 * 86_400_000,
      receiptStatus: 'read',
      isOutgoing: false,
    });
    // Recent message (5 days ago) — must be transferred.
    await primaryStore.saveMessage({
      messageId: 'msg-recent-5d',
      conversationId: convId,
      senderAccountId: 'bob-acc',
      senderDeviceId: 'bob-dev-1',
      body: 'recent history message',
      sentAt: NOW - 5 * 86_400_000,
      receivedAt: NOW - 5 * 86_400_000,
      receiptStatus: 'read',
      isOutgoing: false,
    });

    // Live message already arrived on Linked Device before history import finishes — must NOT be clobbered!
    await linkedStore.saveMessage({
      messageId: 'msg-live-now',
      conversationId: convId,
      senderAccountId: 'bob-acc',
      senderDeviceId: 'bob-dev-1',
      body: 'arrived live',
      sentAt: NOW,
      receivedAt: NOW,
      receiptStatus: 'delivered',
      isOutgoing: false,
    });

    const uploadedBlobs = new Map<string, Uint8Array>();
    const ackedTransfers: string[] = [];
    let storedManifestB64 = '';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const linkSecret = webcrypto.getRandomValues(new Uint8Array(32));
    const linkedDevId = '33333333-3333-4333-8333-333333333333';
    const linkedPubKey = webcrypto.getRandomValues(new Uint8Array(32));

    const devicesApi: DevicesApi = {
      listDevices: vi.fn(async () => ({
        devices: [
          {
            deviceId: linkedDevId,
            slot: 1,
            role: 'linked',
            name: 'Chrome',
            identityPublicKey: toBase64(linkedPubKey),
            createdAt: 1000,
            isCurrent: false,
          } satisfies DeviceDto,
        ],
      })),
      revokeDevice: vi.fn(async () => ({ revoked: true as const })),
      createLinkSession: vi.fn(),
      approveLinkSession: vi.fn(),
      completeLinkSession: vi.fn(),
      publishHistoryReady: vi.fn(async (_t, _s, input) => {
        storedManifestB64 = input.sealedManifest;
        return { expiresAtMs: NOW + 900_000 };
      }),
      getHistoryReady: vi.fn(async () => ({
        ready: true,
        sealedManifest: storedManifestB64,
        primaryDeviceId: 'primary-dev',
        expiresAtMs: NOW + 900_000,
      })),
    };

    const transfersApi: TransfersApi = {
      initTransferUpload: vi.fn(async () => ({
        transferId: 'tx-1',
        uploadUrl: 'https://s3.local/tx-1',
        expiresAtMs: NOW + 900_000,
      })),
      getTransferDownloadUrl: vi.fn(async () => ({
        downloadUrl: 'https://s3.local/tx-1',
        ciphertextSizeBytes: uploadedBlobs.get('https://s3.local/tx-1')?.byteLength ?? 0,
        expiresAtMs: NOW + 900_000,
      })),
      ackTransferBlob: vi.fn(async (_t, id) => {
        ackedTransfers.push(id);
        uploadedBlobs.delete(`https://s3.local/${id}`);
        return { deleted: true as const };
      }),
      uploadCiphertext: vi.fn(async (url, bytes) => {
        uploadedBlobs.set(url, bytes);
      }),
      downloadCiphertext: vi.fn(async (url) => uploadedBlobs.get(url)!),
    };

    const primarySync: ConversationSyncDelegate = {
      addOwnDevice: vi.fn(async () => undefined),
      removeOwnDevice: vi.fn(async () => undefined),
      reloadAllConversations: vi.fn(async () => undefined),
      adoptLinkedSession: vi.fn(async () => undefined),
      clearAuthSession: vi.fn(async () => undefined),
    };
    const linkedSync: ConversationSyncDelegate = {
      addOwnDevice: vi.fn(async () => undefined),
      removeOwnDevice: vi.fn(async () => undefined),
      reloadAllConversations: vi.fn(async () => undefined),
      adoptLinkedSession: vi.fn(async () => undefined),
      clearAuthSession: vi.fn(async () => undefined),
    };

    const primaryEngine = new DevicesEngine({
      devicesApi,
      transfersApi,
      getAccessToken: async () => 'jwt-primary',
      messageStore: primaryStore,
      syncDelegate: primarySync,
      now: () => NOW,
    });
    const linkedEngine = new DevicesEngine({
      devicesApi,
      transfersApi,
      getAccessToken: async () => 'jwt-linked',
      messageStore: linkedStore,
      syncDelegate: linkedSync,
      now: () => NOW,
    });

    await primaryEngine.propagateAndExportHistory(sessionId, linkSecret, linkedDevId);
    expect(primarySync.addOwnDevice).toHaveBeenCalledWith(linkedDevId);
    expect(storedManifestB64.length).toBeGreaterThan(20);
    // Zero plaintext in uploaded ciphertext blob.
    const uploadedText = new TextDecoder().decode(uploadedBlobs.get('https://s3.local/tx-1')!);
    expect(uploadedText).not.toContain('recent history message');

    const imported = await linkedEngine.receiveHistoryForSession(sessionId, linkSecret);
    expect(imported).toBe(true);
    expect(ackedTransfers).toEqual(['tx-1']);
    expect(linkedSync.reloadAllConversations).toHaveBeenCalledTimes(1);

    const linkedMsgs = await linkedStore.listMessages(convId);
    expect(linkedMsgs.map((m) => m.messageId)).toEqual(['msg-recent-5d', 'msg-live-now']);

    // Unlinking from Primary removes MLS leaf and calls revokeDevice.
    await primaryEngine.refreshDevices();
    await primaryEngine.unlinkDevice(linkedDevId);
    expect(primarySync.removeOwnDevice).toHaveBeenCalledWith(linkedDevId, linkedPubKey);
    expect(devicesApi.revokeDevice).toHaveBeenCalledWith('jwt-primary', linkedDevId);

    // Revocation wipe on Linked Device clears local stores idempotently.
    await Promise.all([linkedEngine.handleDeviceRevoked(), linkedEngine.handleDeviceRevoked()]);
    expect(linkedSync.clearAuthSession).toHaveBeenCalledTimes(1);
    expect(await linkedStore.listConversations()).toHaveLength(0);
    expect(await linkedStore.listMessages(convId)).toHaveLength(0);
  });

  it('wipes local stores + mediaCache on 401 DEVICE_REVOKED and tracks pending history session on startPendingHistorySync', async () => {
    const store = createMemoryMessageStore();
    const clearMedia = vi.fn(async () => undefined);
    const clearAuthSession = vi.fn(async () => undefined);
    const devicesApi: DevicesApi = {
      listDevices: vi.fn(async () => {
        throw Object.assign(new Error('Device revoked'), { status: 401, code: 'DEVICE_REVOKED' });
      }),
      revokeDevice: vi.fn(async () => ({ revoked: true })),
      createLinkSession: vi.fn(),
      approveLinkSession: vi.fn(),
      completeLinkSession: vi.fn(),
      publishHistoryReady: vi.fn(),
      getHistoryReady: vi.fn(async () => ({ ready: false })),
    };
    const transfersApi: TransfersApi = {
      initTransferUpload: vi.fn(),
      getTransferDownloadUrl: vi.fn(),
      ackTransferBlob: vi.fn(),
      uploadCiphertext: vi.fn(),
      downloadCiphertext: vi.fn(),
    };

    const engine = new DevicesEngine({
      devicesApi,
      transfersApi,
      getAccessToken: async () => 'jwt-revoked',
      messageStore: store,
      mediaCache: {
        put: vi.fn(),
        get: vi.fn(),
        has: vi.fn(),
        delete: vi.fn(),
        clearAll: clearMedia,
      },
      syncDelegate: {
        addOwnDevice: vi.fn(async () => undefined),
        removeOwnDevice: vi.fn(async () => undefined),
        reloadAllConversations: vi.fn(async () => undefined),
        adoptLinkedSession: vi.fn(async () => undefined),
        clearAuthSession,
      },
      pollIntervalMs: 5,
    });

    const secret = webcrypto.getRandomValues(new Uint8Array(32));
    engine.startPendingHistorySync('22222222-2222-4222-8222-222222222222', secret);
    expect(engine.getPendingHistorySession()?.sessionId).toBe('22222222-2222-4222-8222-222222222222');
    expect(engine.getSnapshot().historySyncPhase).toBe('waiting');

    await expect(engine.refreshDevices()).rejects.toThrow('Device revoked');
    expect(engine.getSnapshot().revoked).toBe(true);
    expect(clearAuthSession).toHaveBeenCalledTimes(1);
    expect(clearMedia).toHaveBeenCalledTimes(1);
    expect(engine.getPendingHistorySession()).toBeUndefined();
  });
});
