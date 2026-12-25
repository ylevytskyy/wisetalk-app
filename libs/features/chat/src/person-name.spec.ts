import { describe, expect, it } from 'vitest';

import { resolvePersonName, type PersonNameSource } from './person-name';

const source = (overrides: Partial<PersonNameSource> = {}): PersonNameSource => ({
  conversations: [
    { kind: 'dm', peerAccountId: 'acc-alice', peerDisplayName: '+380501112233' },
    { kind: 'dm', peerAccountId: 'acc-carol' },
  ],
  profileNamesByAccount: { 'acc-alice': 'Alice', 'acc-bob': 'Bob' },
  ...overrides,
});

describe('resolvePersonName', () => {
  it('prefers the profile name over the label the user gave', () => {
    expect(resolvePersonName('acc-alice', source())).toBe('Alice');
  });

  it('uses the profile name of a person who has no conversation', () => {
    expect(resolvePersonName('acc-bob', source())).toBe('Bob');
  });

  it('falls back to the label from the 1:1 conversation when there is no profile name', () => {
    expect(resolvePersonName('acc-alice', source({ profileNamesByAccount: {} }))).toBe('+380501112233');
  });

  it('treats a conversation without a kind as 1:1', () => {
    const legacy = { peerAccountId: 'acc-dave', peerDisplayName: 'Dave label' };
    expect(resolvePersonName('acc-dave', source({ conversations: [legacy] }))).toBe('Dave label');
  });

  it('returns undefined when there is neither a profile name nor a label, never the account id', () => {
    expect(resolvePersonName('acc-carol', source())).toBeUndefined();
    expect(resolvePersonName('acc-unknown', source())).toBeUndefined();
  });

  it('ignores the label of a group conversation', () => {
    const groupConv = { kind: 'group' as const, peerAccountId: 'acc-erin', peerDisplayName: 'Team chat' };
    expect(resolvePersonName('acc-erin', source({ conversations: [groupConv] }))).toBeUndefined();
  });

  it('returns undefined for a missing or empty account id', () => {
    expect(resolvePersonName('', source())).toBeUndefined();
    expect(resolvePersonName(null, source())).toBeUndefined();
    expect(resolvePersonName(undefined, source())).toBeUndefined();
  });

  it('does not mistake inherited object keys for profile names', () => {
    expect(resolvePersonName('constructor', source())).toBeUndefined();
    expect(resolvePersonName('toString', source())).toBeUndefined();
  });
});
