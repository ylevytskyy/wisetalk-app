import type { Pool } from 'pg';
import {
  NotificationsError,
  type PushPlatformString,
  type PushTokenKindString,
  type VoipCallTypeString,
  type VoipPushKindString,
} from './notifications.errors';
import { buildGroupCallAlertPushPayload, buildVoipPushPayload } from './payload';
import { ApnsPushProvider } from './providers/apns.provider';
import { CapturePushProvider, type CapturedPushRow } from './providers/capture.provider';
import { FcmPushProvider } from './providers/fcm.provider';
import type { PushDeliveryProvider, PushTokenRecord } from './providers/types';
import type { PushProviderConfig } from './notifications.database';

const MAX_ID = 128;
const MAX_TOKEN = 4096;
const MAX_BUNDLE_ID = 256;

const VALID_PLATFORMS = new Set<PushPlatformString>(['ios', 'android', 'web']);
const VALID_TOKEN_KINDS = new Set<PushTokenKindString>(['apns_voip', 'apns_alert', 'fcm']);

function isValidId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_ID;
}

export interface RegisterPushTokenInput {
  deviceId: string;
  accountId: string;
  platform: PushPlatformString;
  tokenKind: PushTokenKindString;
  token: string;
  bundleId?: string;
}

export interface UnregisterPushTokenInput {
  deviceId: string;
  tokenKind: PushTokenKindString;
}

export interface SendVoipPushInput {
  deviceId: string;
  kind: VoipPushKindString;
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  roomName?: string;
  livekitUrl?: string;
  livekitToken?: string;
  mlsEpoch?: number;
  expiresAtMs: number;
}

export interface SendVoipPushOutput {
  deliveredCount: number;
  prunedCount: number;
}

export interface SendGroupCallAlertPushInput {
  deviceId: string;
  callId: string;
  conversationId: string;
  callType: VoipCallTypeString;
  startedAtMs: number;
}

export class NotificationsService {
  private readonly captureProvider: CapturePushProvider | undefined;
  private readonly apnsProvider: PushDeliveryProvider | undefined;
  private readonly fcmProvider: PushDeliveryProvider | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly pushConfig: PushProviderConfig,
  ) {
    if (pushConfig.mode === 'capture') {
      this.captureProvider = new CapturePushProvider(pool);
    } else {
      if (pushConfig.apns !== undefined) {
        this.apnsProvider = new ApnsPushProvider(pushConfig.apns);
      }
      if (pushConfig.fcm !== undefined) {
        this.fcmProvider = new FcmPushProvider(pushConfig.fcm);
      }
    }
  }

  async registerPushToken(input: RegisterPushTokenInput): Promise<void> {
    if (
      !isValidId(input.deviceId) ||
      !isValidId(input.accountId) ||
      !VALID_PLATFORMS.has(input.platform) ||
      !VALID_TOKEN_KINDS.has(input.tokenKind) ||
      input.token.length === 0 ||
      input.token.length > MAX_TOKEN ||
      (input.bundleId !== undefined && input.bundleId.length > MAX_BUNDLE_ID)
    ) {
      throw new NotificationsError('INVALID_REQUEST');
    }

    const bundleId = input.bundleId !== undefined && input.bundleId.length > 0 ? input.bundleId : null;

    await this.pool.query(
      `INSERT INTO notifications.push_tokens (device_id, account_id, platform, token_kind, token, bundle_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (device_id, token_kind)
       DO UPDATE SET
         account_id = EXCLUDED.account_id,
         platform = EXCLUDED.platform,
         token = EXCLUDED.token,
         bundle_id = EXCLUDED.bundle_id,
         updated_at = now()`,
      [input.deviceId, input.accountId, input.platform, input.tokenKind, input.token, bundleId],
    );
  }

  async unregisterPushToken(input: UnregisterPushTokenInput): Promise<void> {
    if (!isValidId(input.deviceId) || !VALID_TOKEN_KINDS.has(input.tokenKind)) {
      throw new NotificationsError('INVALID_REQUEST');
    }

    await this.pool.query(
      `DELETE FROM notifications.push_tokens
       WHERE device_id = $1 AND token_kind = $2`,
      [input.deviceId, input.tokenKind],
    );
  }

  async sendVoipPush(input: SendVoipPushInput): Promise<SendVoipPushOutput> {
    if (!isValidId(input.deviceId)) {
      throw new NotificationsError('INVALID_REQUEST');
    }

    const payload = buildVoipPushPayload({
      kind: input.kind,
      callId: input.callId,
      conversationId: input.conversationId,
      callType: input.callType,
      roomName: input.roomName,
      livekitUrl: input.livekitUrl,
      livekitToken: input.livekitToken,
      mlsEpoch: input.mlsEpoch,
      expiresAtMs: input.expiresAtMs,
    });

    const rows = await this.pool.query<{
      device_id: string;
      account_id: string;
      platform: PushPlatformString;
      token_kind: PushTokenKindString;
      token: string;
      bundle_id: string | null;
    }>(
      `SELECT device_id, account_id, platform, token_kind, token, bundle_id
       FROM notifications.push_tokens
       WHERE device_id = $1 AND token_kind IN ('apns_voip', 'fcm')
       ORDER BY token_kind ASC`,
      [input.deviceId],
    );

    let deliveredCount = 0;
    let prunedCount = 0;

    for (const row of rows.rows) {
      const target: PushTokenRecord = {
        deviceId: row.device_id,
        accountId: row.account_id,
        platform: row.platform,
        tokenKind: row.token_kind,
        token: row.token,
        ...(row.bundle_id === null ? {} : { bundleId: row.bundle_id }),
      };

      const provider = this.selectProvider(target.tokenKind);
      if (provider === undefined) continue;
      // iOS makes the app show a call for every VoIP push, so a cancel would ring as a new one.
      // The woken app learns that the call ended from the server instead.
      if (payload.type === 'callEnded' && provider === this.apnsProvider) continue;

      const result = await provider.send(target, payload);
      if (result.status === 'delivered') {
        deliveredCount += 1;
      } else if (result.status === 'unregistered') {
        await this.pool.query(
          `DELETE FROM notifications.push_tokens
           WHERE device_id = $1 AND token_kind = $2 AND token = $3`,
          [target.deviceId, target.tokenKind, target.token],
        );
        prunedCount += 1;
      }
    }

    return { deliveredCount, prunedCount };
  }

  async sendGroupCallAlertPush(input: SendGroupCallAlertPushInput): Promise<SendVoipPushOutput> {
    if (!isValidId(input.deviceId)) {
      throw new NotificationsError('INVALID_REQUEST');
    }

    const payload = buildGroupCallAlertPushPayload({
      callId: input.callId,
      conversationId: input.conversationId,
      callType: input.callType,
      startedAtMs: input.startedAtMs,
    });

    const rows = await this.pool.query<{
      device_id: string;
      account_id: string;
      platform: PushPlatformString;
      token_kind: PushTokenKindString;
      token: string;
      bundle_id: string | null;
    }>(
      `SELECT device_id, account_id, platform, token_kind, token, bundle_id
       FROM notifications.push_tokens
       WHERE device_id = $1 AND token_kind IN ('apns_alert', 'fcm')
       ORDER BY token_kind ASC`,
      [input.deviceId],
    );

    let deliveredCount = 0;
    let prunedCount = 0;

    for (const row of rows.rows) {
      const target: PushTokenRecord = {
        deviceId: row.device_id,
        accountId: row.account_id,
        platform: row.platform,
        tokenKind: row.token_kind,
        token: row.token,
        ...(row.bundle_id === null ? {} : { bundleId: row.bundle_id }),
      };

      const provider = this.selectProvider(target.tokenKind);
      if (provider === undefined) continue;

      const result = await provider.send(target, payload);
      if (result.status === 'delivered') {
        deliveredCount += 1;
      } else if (result.status === 'unregistered') {
        await this.pool.query(
          `DELETE FROM notifications.push_tokens
           WHERE device_id = $1 AND token_kind = $2 AND token = $3`,
          [target.deviceId, target.tokenKind, target.token],
        );
        prunedCount += 1;
      }
    }

    return { deliveredCount, prunedCount };
  }

  async listCapturedPushes(deviceId: string): Promise<CapturedPushRow[]> {
    if (this.captureProvider === undefined) {
      throw new NotificationsError('CAPTURE_DISABLED');
    }
    if (!isValidId(deviceId)) {
      throw new NotificationsError('INVALID_REQUEST');
    }
    return this.captureProvider.list(deviceId);
  }

  private selectProvider(tokenKind: PushTokenKindString): PushDeliveryProvider | undefined {
    if (this.pushConfig.mode === 'capture') {
      return this.captureProvider;
    }
    if (tokenKind === 'apns_voip' || tokenKind === 'apns_alert') return this.apnsProvider;
    if (tokenKind === 'fcm') return this.fcmProvider;
    return undefined;
  }

  async close(): Promise<void> {
    await this.apnsProvider?.close?.();
    await this.fcmProvider?.close?.();
  }
}
