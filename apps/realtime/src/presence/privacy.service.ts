import { Inject, Injectable } from '@nestjs/common';
import type { Valkey } from '@wisetalk/server-kernel';
import { RealtimeMessagingClient } from '../messaging/messaging.client';
import { REALTIME_VALKEY } from '../realtime.config';

export type PrivacyPresenceMode = 'contacts' | 'nobody';

export interface PrivacySettings {
  readReceipts: boolean;
  presence: PrivacyPresenceMode;
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  readReceipts: true,
  presence: 'contacts',
};

export const privacyKey = (accountId: string): string => `privacy:${accountId}`;

export function parsePrivacySettings(raw: unknown): PrivacySettings | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const { readReceipts, presence } = raw as Record<string, unknown>;
  if (typeof readReceipts !== 'boolean') return undefined;
  if (presence !== 'contacts' && presence !== 'nobody') return undefined;
  return { readReceipts, presence };
}

/**
 * Stores per-Account privacy settings in Valkey and authorizes peer subscriptions
 * via `svc-messaging` gRPC `ListConversationPeers`.
 */
@Injectable()
export class PrivacyService {
  constructor(
    @Inject(REALTIME_VALKEY) private readonly valkey: Valkey,
    @Inject(RealtimeMessagingClient) private readonly messaging: RealtimeMessagingClient,
  ) {}

  async getSettings(accountId: string): Promise<PrivacySettings> {
    const raw = await this.valkey.get(privacyKey(accountId));
    if (raw === null) return { ...DEFAULT_PRIVACY_SETTINGS };
    try {
      const parsed = parsePrivacySettings(JSON.parse(raw));
      return parsed ?? { ...DEFAULT_PRIVACY_SETTINGS };
    } catch {
      return { ...DEFAULT_PRIVACY_SETTINGS };
    }
  }

  async setSettings(accountId: string, settings: PrivacySettings): Promise<PrivacySettings> {
    const validated = parsePrivacySettings(settings);
    if (validated === undefined) throw new Error('INVALID_PRIVACY_SETTINGS');
    await this.valkey.set(privacyKey(accountId), JSON.stringify(validated));
    return validated;
  }

  /** True iff `subscriberAccountId` shares at least one Conversation with `targetAccountId`. */
  async isAuthorizedPeer(subscriberAccountId: string, targetAccountId: string): Promise<boolean> {
    if (subscriberAccountId === targetAccountId) return false;
    const { peerAccountIds } = await this.messaging.listConversationPeers({ accountId: subscriberAccountId });
    return peerAccountIds.includes(targetAccountId);
  }

  /** Returns the set of peer Device IDs sharing at least one Conversation with `accountId`. */
  async getPeerDeviceIds(accountId: string): Promise<Set<string>> {
    const { peerDevices } = await this.messaging.listConversationPeers({ accountId });
    return new Set(peerDevices.map((p) => p.deviceId));
  }
}
