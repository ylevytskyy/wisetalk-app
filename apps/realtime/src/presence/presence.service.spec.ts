import { describe, expect, it } from 'vitest';
import { floorLastSeenBucket, LAST_SEEN_TTL_SECONDS } from './presence.service';
import { DEFAULT_PRIVACY_SETTINGS, parsePrivacySettings } from './privacy.service';

describe('presence & privacy pure rules', () => {
  it('floor-buckets lastSeen to 5-minute intervals (R4)', () => {
    // 1_700_000_123 sec -> 1_700_000_100 (divisible by 300)
    expect(floorLastSeenBucket(1_700_000_123_456)).toBe(1_700_000_100);
    expect(floorLastSeenBucket(1_700_000_100_000)).toBe(1_700_000_100);
    expect(floorLastSeenBucket(1_700_000_399_999)).toBe(1_700_000_100);
    expect(floorLastSeenBucket(1_700_000_400_000)).toBe(1_700_000_400);
    expect(LAST_SEEN_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it('validates privacy settings and provides defaults', () => {
    expect(DEFAULT_PRIVACY_SETTINGS).toEqual({ readReceipts: true, presence: 'contacts' });
    expect(parsePrivacySettings({ readReceipts: false, presence: 'nobody' })).toEqual({ readReceipts: false, presence: 'nobody' });
    expect(parsePrivacySettings({ readReceipts: true, presence: 'contacts' })).toEqual({ readReceipts: true, presence: 'contacts' });
    expect(parsePrivacySettings({ readReceipts: 'yes', presence: 'contacts' })).toBeUndefined();
    expect(parsePrivacySettings({ readReceipts: true, presence: 'everyone' })).toBeUndefined();
    expect(parsePrivacySettings(null)).toBeUndefined();
  });
});
