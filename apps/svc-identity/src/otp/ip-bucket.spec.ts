import { describe, expect, it } from 'vitest';
import { ipBucket } from './ip-bucket';

describe('ipBucket', () => {
  it.each([
    ['198.51.100.9', '198.51.100.9'],
    ['::ffff:198.51.100.9', '198.51.100.9'],
    ['::FFFF:198.51.100.9', '198.51.100.9'],
    ['::ffff:c633:6409', '198.51.100.9'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:0:0:0:0:0:1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', '0:0:0:0::/64'.replace('0:0:0:0', 'fe80:0:0:0')],
  ])('buckets %s as %s', (ip, bucket) => {
    expect(ipBucket(ip)).toBe(bucket);
  });

  it('keeps two different /64s apart', () => {
    expect(ipBucket('2001:db8:1:2::1')).not.toBe(ipBucket('2001:db8:1:3::1'));
  });

  it('leaves an empty or unparseable value in one fixed bucket instead of throwing', () => {
    expect(ipBucket('')).toBe('unknown');
    expect(ipBucket('not-an-ip')).toBe('unknown');
  });
});
