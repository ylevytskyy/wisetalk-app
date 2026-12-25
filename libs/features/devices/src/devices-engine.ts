import type { DeviceDto, DevicesApi, SessionBody, TransfersApi } from '@wisetalk/client-api';
import * as defaultCrypto from '@wisetalk/client-crypto';
import type { DeviceKeys } from '@wisetalk/client-crypto';
import type { RealtimeClient } from '@wisetalk/client-realtime';
import type { MediaCache, MessageStore } from '@wisetalk/client-store';
import {
  decryptHistoryArchive,
  encryptHistoryArchive,
  HISTORY_WINDOW_MS,
  sealTransferManifest,
  unsealTransferManifest,
  type HistoryArchiveCrypto,
} from './history-archive';
import { buildLinkUri, fromBase64, parseLinkUri, toBase64 } from './link-uri';

export interface ConversationSyncDelegate {
  addOwnDevice(targetDeviceId: string): Promise<void>;
  removeOwnDevice(targetDeviceId: string, identityPublicKey: Uint8Array): Promise<void>;
  reloadAllConversations(): Promise<void>;
  adoptLinkedSession(input: {
    accountId: string;
    deviceId: string;
    session: SessionBody;
    keys: DeviceKeys;
  }): Promise<void>;
  clearAuthSession(): Promise<void>;
}

export type HistorySyncPhase = 'idle' | 'waiting' | 'exporting' | 'importing' | 'done' | 'error';

export interface ActiveLinkSessionState {
  sessionId: string;
  pollSecret: string;
  linkSecret: Uint8Array;
  keys: DeviceKeys;
  uri: string;
  expiresAtMs: number;
}

export interface DevicesSnapshot {
  devices: readonly DeviceDto[];
  loading: boolean;
  historySyncPhase: HistorySyncPhase;
  historySyncError?: string;
  importedMessages: number;
  importedConversations: number;
  activeLinkSession?: {
    sessionId: string;
    uri: string;
    expiresAtMs: number;
  };
  revoked: boolean;
}

export interface DevicesEngineOptions {
  devicesApi: DevicesApi;
  transfersApi: TransfersApi;
  getAccessToken: () => Promise<string>;
  messageStore: MessageStore;
  mediaCache?: MediaCache;
  realtime?: RealtimeClient;
  syncDelegate: ConversationSyncDelegate;
  crypto?: HistoryArchiveCrypto & { generateDevice(): Promise<DeviceKeys> };
  randomBytes?: (n: number) => Uint8Array;
  now?: () => number;
  /** How long Primary waits for Linked Device KeyPackages before MLS propagation (default 15s). */
  keyPackageWaitTimeoutMs?: number;
  /** Poll interval when waiting for Linked Device approval or history manifest (default 500ms). */
  pollIntervalMs?: number;
}

function defaultRandomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDeviceRevokedError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { status?: unknown; code?: unknown };
  return candidate.status === 401 && candidate.code === 'DEVICE_REVOKED';
}

/**
 * Orchestrates multi-device QR linking, 30-day E2EE history transfer via short-lived S3 blobs,
 * own-device MLS add/remove delegation, and idempotent local revocation wipe (ADR 0015).
 */
export class DevicesEngine {
  private readonly devicesApi: DevicesApi;
  private readonly transfersApi: TransfersApi;
  private readonly getAccessToken: () => Promise<string>;
  private readonly messageStore: MessageStore;
  private readonly mediaCache?: MediaCache;
  private readonly realtime?: RealtimeClient;
  private readonly syncDelegate: ConversationSyncDelegate;
  private readonly crypto: HistoryArchiveCrypto & { generateDevice(): Promise<DeviceKeys> };
  private readonly randomBytes: (n: number) => Uint8Array;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;

  private readonly listeners = new Set<() => void>();
  private devices: DeviceDto[] = [];
  private loading = false;
  private historySyncPhase: HistorySyncPhase = 'idle';
  private historySyncError?: string;
  private importedMessages = 0;
  private importedConversations = 0;
  private activeLinkSession?: ActiveLinkSessionState;
  private pendingHistorySession?: { sessionId: string; linkSecret: Uint8Array };
  private revoked = false;
  private wipingPromise?: Promise<void>;
  private unsubRealtime: Array<() => void> = [];
  private snapshotCache: DevicesSnapshot;

  constructor(options: DevicesEngineOptions) {
    this.devicesApi = options.devicesApi;
    this.transfersApi = options.transfersApi;
    this.getAccessToken = options.getAccessToken;
    this.messageStore = options.messageStore;
    this.mediaCache = options.mediaCache;
    this.realtime = options.realtime;
    this.syncDelegate = options.syncDelegate;
    this.crypto = options.crypto ?? defaultCrypto;
    this.randomBytes = options.randomBytes ?? defaultRandomBytes;
    this.now = options.now ?? Date.now;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.snapshotCache = this.buildSnapshot();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): DevicesSnapshot {
    return this.snapshotCache;
  }

  getPendingHistorySession(): { sessionId: string; linkSecret: Uint8Array } | undefined {
    return this.pendingHistorySession;
  }

  /** Registers a pending history transfer session (after route handoff) and starts polling / listening for `device.history_ready`. */
  startPendingHistorySync(sessionId: string, linkSecret: Uint8Array): void {
    this.pendingHistorySession = { sessionId, linkSecret };
    this.historySyncPhase = 'waiting';
    this.historySyncError = undefined;
    this.emit();
    void this.pollHistoryReady(sessionId, linkSecret);
  }

  /** Attaches realtime listeners for `auth.revoked` and `device.*` frames. */
  startRealtimeListeners(): void {
    if (!this.realtime || this.unsubRealtime.length > 0) return;
    this.unsubRealtime.push(
      this.realtime.addAuthRevokedListener(() => {
        void this.handleDeviceRevoked();
      }),
      this.realtime.addDeviceListener((frame) => {
        if (frame.type === 'device.history_ready') {
          if (this.pendingHistorySession && this.pendingHistorySession.sessionId === frame.sessionId) {
            void this.receiveHistoryForSession(frame.sessionId, this.pendingHistorySession.linkSecret).catch(() => undefined);
          }
        } else if (frame.type === 'device.revoked') {
          // Primary Device receives `device.revoked` when a Linked Device self-logs-out: commit MLS Remove.
          const target = this.devices.find((d) => d.deviceId === frame.deviceId);
          if (target) {
            void this.syncDelegate
              .removeOwnDevice(target.deviceId, fromBase64(target.identityPublicKey))
              .then(() => this.refreshDevices())
              .catch(() => undefined);
          } else {
            void this.refreshDevices().catch(() => undefined);
          }
        } else if (frame.type === 'device.linked') {
          void this.refreshDevices().catch(() => undefined);
        }
      }),
    );
  }

  stopRealtimeListeners(): void {
    for (const unsub of this.unsubRealtime) unsub();
    this.unsubRealtime = [];
  }

  async refreshDevices(): Promise<DeviceDto[]> {
    this.loading = true;
    this.emit();
    try {
      const token = await this.getAccessToken();
      const { devices } = await this.devicesApi.listDevices(token);
      this.devices = devices;
      return devices;
    } catch (err) {
      if (isDeviceRevokedError(err)) {
        await this.handleDeviceRevoked();
      }
      throw err;
    } finally {
      this.loading = false;
      this.emit();
    }
  }

  /** Linked Device (unauthenticated): creates a 120 s QR linking session and builds the `wisetalk://link?...` URI. */
  async startLinkSession(deviceName: string): Promise<{ sessionId: string; uri: string; expiresAtMs: number }> {
    const keys = await this.crypto.generateDevice();
    const linkSecret = this.randomBytes(32);
    const created = await this.devicesApi.createLinkSession({
      deviceName,
      identityPublicKey: toBase64(keys.publicKey),
    });
    const uri = buildLinkUri({
      sessionId: created.sessionId,
      linkSecret,
      identityPublicKey: keys.publicKey,
    });
    this.activeLinkSession = {
      sessionId: created.sessionId,
      pollSecret: created.pollSecret,
      linkSecret,
      keys,
      uri,
      expiresAtMs: created.expiresAtMs,
    };
    this.emit();
    return { sessionId: created.sessionId, uri, expiresAtMs: created.expiresAtMs };
  }

  /** Linked Device: polls `CompleteLinkSession` once; if approved, adopts session, publishes KeyPackages, and starts async history sync. */
  async pollCompleteLinkSession(): Promise<'pending' | 'approved'> {
    const active = this.activeLinkSession;
    if (!active) return 'pending';
    const res = await this.devicesApi.completeLinkSession(active.sessionId, { pollSecret: active.pollSecret });
    if (res.status === 'pending') return 'pending';

    this.activeLinkSession = undefined;
    this.pendingHistorySession = { sessionId: active.sessionId, linkSecret: active.linkSecret };
    this.historySyncPhase = 'waiting';
    this.historySyncError = undefined;
    this.emit();

    await this.syncDelegate.adoptLinkedSession({
      accountId: res.accountId,
      deviceId: res.deviceId,
      session: res.session,
      keys: active.keys,
    });

    // Kick off non-blocking history fetch loop so live messaging is never blocked.
    void this.pollHistoryReady(active.sessionId, active.linkSecret);
    return 'approved';
  }

  /**
   * Primary Device (`slot === 0`): parses a scanned/pasted QR URI, approves the link session,
   * adds the Linked Device to all active DM/Group MLS epochs, exports & encrypts the last 30 days
   * of history, uploads the short-lived transfer blob, and publishes the AEAD-sealed manifest.
   */
  async approveLinkUri(rawUri: string, overrideDeviceName?: string): Promise<DeviceDto> {
    const parsed = parseLinkUri(rawUri);
    if (!parsed) throw new Error('INVALID_LINK_URI');

    const token = await this.getAccessToken();
    const { linkedDevice } = await this.devicesApi.approveLinkSession(token, parsed.sessionId, {
      expectedIdentityPublicKey: toBase64(parsed.identityPublicKey),
      ...(overrideDeviceName ? { deviceName: overrideDeviceName } : {}),
    });

    await this.refreshDevices().catch(() => undefined);

    // Run MLS propagation + 30-day history export/upload asynchronously (non-blocking for Primary UI).
    void this.propagateAndExportHistory(parsed.sessionId, parsed.linkSecret, linkedDevice.deviceId);
    return linkedDevice;
  }

  /** Exported for deterministic unit/integration testing of Primary's post-approve propagation + history transfer. */
  async propagateAndExportHistory(sessionId: string, linkSecret: Uint8Array, targetDeviceId: string): Promise<void> {
    this.historySyncPhase = 'exporting';
    this.historySyncError = undefined;
    this.emit();
    try {
      // Wait briefly for the Linked Device to complete & publish its initial KeyPackage pool, retrying addOwnDevice.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          await this.syncDelegate.addOwnDevice(targetDeviceId);
          break;
        } catch {
          if (attempt === 19) break;
          await sleep(this.pollIntervalMs);
        }
      }

      const nowMs = this.now();
      const sinceMs = nowMs - HISTORY_WINDOW_MS;
      const { conversations, messages } = await this.messageStore.exportHistoryWindow(sinceMs);
      const encrypted = await encryptHistoryArchive(this.crypto, {
        v: 1,
        exportedAtMs: nowMs,
        conversations,
        messages,
      });

      const token = await this.getAccessToken();
      const init = await this.transfersApi.initTransferUpload(token, {
        targetDeviceId,
        ciphertextSizeBytes: encrypted.ciphertext.byteLength,
      });
      await this.transfersApi.uploadCiphertext(init.uploadUrl, encrypted.ciphertext);

      const sealed = await sealTransferManifest(this.crypto, linkSecret, sessionId, {
        v: 1,
        transferId: init.transferId,
        blobKeyB64: encrypted.blobKeyB64,
        saltB64: encrypted.saltB64,
        sha256B64: encrypted.sha256B64,
        chunkSize: encrypted.chunkSize,
        ciphertextSizeBytes: encrypted.ciphertext.byteLength,
        conversationCount: conversations.length,
        messageCount: messages.length,
      });

      await this.devicesApi.publishHistoryReady(token, sessionId, {
        targetDeviceId,
        sealedManifest: toBase64(sealed),
      });

      this.historySyncPhase = 'done';
      this.emit();
    } catch (err) {
      this.historySyncPhase = 'error';
      this.historySyncError = err instanceof Error ? err.message : 'HISTORY_EXPORT_FAILED';
      this.emit();
    }
  }

  /** Linked Device: downloads, decrypts, and atomically imports the 30-day history archive, then acks (deletes) the S3 blob. */
  async receiveHistoryForSession(sessionId: string, linkSecret: Uint8Array): Promise<boolean> {
    const token = await this.getAccessToken();
    const ready = await this.devicesApi.getHistoryReady(token, sessionId);
    if (!ready.ready || !ready.sealedManifest) return false;

    this.historySyncPhase = 'importing';
    this.historySyncError = undefined;
    this.emit();

    const manifest = await unsealTransferManifest(
      this.crypto,
      linkSecret,
      sessionId,
      fromBase64(ready.sealedManifest),
    );
    const { downloadUrl } = await this.transfersApi.getTransferDownloadUrl(token, manifest.transferId);
    const ciphertext = await this.transfersApi.downloadCiphertext(downloadUrl);
    const archive = await decryptHistoryArchive(this.crypto, ciphertext, manifest);

    const { importedConversations, importedMessages } = await this.messageStore.importHistoryBatch(
      archive.conversations,
      archive.messages,
    );
    await this.transfersApi.ackTransferBlob(token, manifest.transferId).catch(() => undefined);
    await this.syncDelegate.reloadAllConversations();

    this.pendingHistorySession = undefined;
    this.importedConversations = importedConversations;
    this.importedMessages = importedMessages;
    this.historySyncPhase = 'done';
    this.emit();
    return true;
  }

  private async pollHistoryReady(sessionId: string, linkSecret: Uint8Array): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (this.revoked || this.pendingHistorySession?.sessionId !== sessionId) return;
      try {
        const done = await this.receiveHistoryForSession(sessionId, linkSecret);
        if (done) return;
      } catch (err) {
        this.historySyncPhase = 'error';
        this.historySyncError = err instanceof Error ? err.message : 'HISTORY_IMPORT_FAILED';
        this.emit();
        return;
      }
      await sleep(this.pollIntervalMs);
    }
  }

  async retryHistorySync(): Promise<void> {
    if (!this.pendingHistorySession) return;
    this.historySyncPhase = 'waiting';
    this.historySyncError = undefined;
    this.emit();
    await this.receiveHistoryForSession(this.pendingHistorySession.sessionId, this.pendingHistorySession.linkSecret);
  }

  /**
   * Unlinks a Linked Device:
   * - If Primary is unlinking another Linked Device: commits MLS Remove across all DMs/Groups, then revokes via `DevicesApi`.
   * - If a Linked Device is unlinking itself (logging out): revokes via `DevicesApi` (triggering `device.revoked` to Primary for MLS Remove), then wipes locally.
   */
  async unlinkDevice(deviceId: string): Promise<void> {
    const token = await this.getAccessToken();
    const target = this.devices.find((d) => d.deviceId === deviceId);
    const isSelf = target?.isCurrent === true;

    if (!isSelf && target) {
      await this.syncDelegate.removeOwnDevice(target.deviceId, fromBase64(target.identityPublicKey));
    }

    await this.devicesApi.revokeDevice(token, deviceId);

    if (isSelf) {
      await this.handleDeviceRevoked();
    } else {
      await this.refreshDevices().catch(() => undefined);
    }
  }

  /**
   * Idempotent local wipe invoked on `auth.revoked` WS frame, `401 DEVICE_REVOKED`, or self-logout.
   * Clears AuthService (`SecretStore` + `MlsStateStore`), `MessageStore`, and `MediaCache`.
   */
  async handleDeviceRevoked(): Promise<void> {
    if (this.wipingPromise) return this.wipingPromise;
    this.revoked = true;
    this.devices = [];
    this.pendingHistorySession = undefined;
    this.emit();

    this.wipingPromise = (async () => {
      await Promise.allSettled([
        this.syncDelegate.clearAuthSession(),
        this.messageStore.clearAll(),
        this.mediaCache?.clearAll(),
      ]);
    })();
    await this.wipingPromise;
  }

  private buildSnapshot(): DevicesSnapshot {
    return {
      devices: this.devices.slice(),
      loading: this.loading,
      historySyncPhase: this.historySyncPhase,
      ...(this.historySyncError !== undefined ? { historySyncError: this.historySyncError } : {}),
      importedMessages: this.importedMessages,
      importedConversations: this.importedConversations,
      ...(this.activeLinkSession !== undefined
        ? {
            activeLinkSession: {
              sessionId: this.activeLinkSession.sessionId,
              uri: this.activeLinkSession.uri,
              expiresAtMs: this.activeLinkSession.expiresAtMs,
            },
          }
        : {}),
      revoked: this.revoked,
    };
  }

  private emit(): void {
    this.snapshotCache = this.buildSnapshot();
    for (const listener of [...this.listeners]) listener();
  }
}
