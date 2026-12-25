import { Inject, Injectable } from '@nestjs/common';
import type { Valkey } from '@wisetalk/server-kernel';
import { REALTIME_CONFIG, REALTIME_VALKEY, type RealtimeConfig } from '../realtime.config';
import { PrivacyService, type PrivacySettings } from './privacy.service';

/** R4: 5-minute floor buckets for coarse `lastSeen` timestamps. */
export const LAST_SEEN_BUCKET_SECONDS = 300;
/** R4: 30-day TTL for `lastSeen` in Valkey. */
export const LAST_SEEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const ONLINE_SET_TTL_SECONDS = 24 * 60 * 60;

export const onlineKey = (accountId: string): string => `presence:online:${accountId}`;
export const lastSeenKey = (accountId: string): string => `presence:last_seen:${accountId}`;
export const presenceChannel = (accountId: string): string => `presence:${accountId}`;

export function floorLastSeenBucket(nowMs: number): number {
  const epochSec = Math.floor(nowMs / 1000);
  return Math.floor(epochSec / LAST_SEEN_BUCKET_SECONDS) * LAST_SEEN_BUCKET_SECONDS;
}

export type PresenceStatus = 'online' | 'offline' | 'hidden';

export interface PresenceUpdate {
  accountId: string;
  status: PresenceStatus;
  /** Coarse 5-minute floor-bucketed Unix epoch seconds; only set when status is `offline`. */
  lastSeen?: number;
}

/**
 * Ephemeral presence tracker in Valkey:
 * - `presence:online:<accountId>` SET of active connection IDs
 * - `presence:last_seen:<accountId>` 5-minute floor-bucketed Unix seconds (30-day TTL)
 * - Publishes updates on `presence:<accountId>` respecting per-Account privacy settings.
 */
@Injectable()
export class PresenceService {
  private readonly now: () => number;

  constructor(
    @Inject(REALTIME_VALKEY) private readonly valkey: Valkey,
    @Inject(PrivacyService) private readonly privacy: PrivacyService,
    @Inject(REALTIME_CONFIG) config: RealtimeConfig,
  ) {
    this.now = config.now ?? Date.now;
  }

  async onConnect(accountId: string, connectionId: string): Promise<void> {
    const key = onlineKey(accountId);
    if (typeof this.valkey.pipeline === 'function') {
      await this.valkey.pipeline().sadd(key, connectionId).expire(key, ONLINE_SET_TTL_SECONDS).exec();
    } else {
      await this.valkey.sadd(key, connectionId);
      await this.valkey.expire(key, ONLINE_SET_TTL_SECONDS);
    }

    const settings = await this.privacy.getSettings(accountId);
    if (settings.presence === 'contacts') {
      await this.publish({ accountId, status: 'online' });
    }
  }

  async onDisconnect(accountId: string, connectionId: string): Promise<void> {
    const key = onlineKey(accountId);
    await this.valkey.srem(key, connectionId);
    const remaining = await this.valkey.scard(key);
    if (remaining > 0) return;

    const lastSeen = floorLastSeenBucket(this.now());
    await this.valkey.set(lastSeenKey(accountId), String(lastSeen), 'EX', LAST_SEEN_TTL_SECONDS);

    const settings = await this.privacy.getSettings(accountId);
    if (settings.presence === 'contacts') {
      await this.publish({ accountId, status: 'offline', lastSeen });
    }
  }

  async getPresence(accountId: string): Promise<PresenceUpdate> {
    const settings = await this.privacy.getSettings(accountId);
    if (settings.presence === 'nobody') {
      return { accountId, status: 'hidden' };
    }
    const onlineCount = await this.valkey.scard(onlineKey(accountId));
    if (onlineCount > 0) {
      return { accountId, status: 'online' };
    }
    const rawLastSeen = await this.valkey.get(lastSeenKey(accountId));
    const parsedLastSeen = rawLastSeen === null ? Number.NaN : Number(rawLastSeen);
    if (Number.isSafeInteger(parsedLastSeen) && parsedLastSeen >= 0) {
      return { accountId, status: 'offline', lastSeen: parsedLastSeen };
    }
    return { accountId, status: 'offline' };
  }

  async onPrivacyChanged(accountId: string, settings: PrivacySettings): Promise<void> {
    if (settings.presence === 'nobody') {
      await this.publish({ accountId, status: 'hidden' });
      return;
    }
    const current = await this.getPresence(accountId);
    await this.publish(current);
  }

  private async publish(update: PresenceUpdate): Promise<void> {
    await this.valkey.publish(presenceChannel(update.accountId), JSON.stringify(update));
  }
}
