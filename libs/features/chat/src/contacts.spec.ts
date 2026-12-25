import { oprfBlind, oprfEvaluate, oprfFinalize, oprfHashDirect } from '@wisetalk/client-crypto';
import { describe, expect, it, vi } from 'vitest';
import { discoverContacts, MAX_OPRF_BATCH_SIZE, normalizeUaPhone, tokenPrefixHex } from './contacts';
import { fromBase64, toBase64 } from './encoding';

describe('normalizeUaPhone', () => {
  it('normalizes valid +380 numbers and rejects invalid ones', () => {
    expect(normalizeUaPhone('+380501234567')).toBe('+380501234567');
    expect(normalizeUaPhone('  +380 (50) 123-45-67 ')).toBe('+380501234567');
    expect(normalizeUaPhone('380671112233')).toBe('+380671112233');
    expect(normalizeUaPhone('0931112233')).toBe('+380931112233');
    expect(normalizeUaPhone('+14155550100')).toBeNull();
    expect(normalizeUaPhone('not-a-phone')).toBeNull();
    expect(normalizeUaPhone('')).toBeNull();
  });
});

describe('discoverContacts (real RFC 9497 OPRF WASM)', () => {
  it('matches registered numbers and filters out unregistered ones', async () => {
    const serverKey = new Uint8Array(32).fill(0x42);
    const bobPhone = '+380501234567';
    const carolPhone = '+380671112233';
    const unregisteredPhone = '+380939998877';

    const bobToken = await oprfHashDirect(serverKey, bobPhone);
    const carolToken = await oprfHashDirect(serverKey, carolPhone);
    const directory = [
      { prefix: tokenPrefixHex(bobToken), token: toBase64(bobToken), accountId: 'acc-bob', deviceIds: ['dev-bob-1'] },
      { prefix: tokenPrefixHex(carolToken), token: toBase64(carolToken), accountId: 'acc-carol', deviceIds: ['dev-carol-1', 'dev-carol-2'] },
    ];

    const evaluateOprf = vi.fn(async (_tok: string, blindedB64: string[]) => {
      const evaluated = await oprfEvaluate(serverKey, blindedB64.map(fromBase64));
      return { evaluatedElements: evaluated.map(toBase64) };
    });
    const lookupContactBuckets = vi.fn(async (_tok: string, prefixes: string[]) => {
      const set = new Set(prefixes);
      return {
        matches: directory
          .filter((entry) => set.has(entry.prefix))
          .map(({ token, accountId, deviceIds }) => ({ token, accountId, deviceIds })),
      };
    });

    const found = await discoverContacts(
      ['050 123-45-67', bobPhone, unregisteredPhone, 'invalid', carolPhone],
      {
        contactsApi: { evaluateOprf, lookupContactBuckets },
        getAccessToken: async () => 'jwt-token',
        crypto: { oprfBlind, oprfFinalize },
      },
    );

    expect(evaluateOprf).toHaveBeenCalledTimes(1);
    expect(lookupContactBuckets).toHaveBeenCalledTimes(1);
    expect(found).toEqual([
      { phone: bobPhone, accountId: 'acc-bob', deviceIds: ['dev-bob-1'] },
      { phone: carolPhone, accountId: 'acc-carol', deviceIds: ['dev-carol-1', 'dev-carol-2'] },
    ]);
  });

  it('chunks large phone lists into batches of at most 500 elements', async () => {
    const phones = Array.from({ length: 505 }, (_, i) => `+38050${String(i).padStart(7, '0')}`);
    const batchSizes: number[] = [];

    const found = await discoverContacts(phones, {
      contactsApi: {
        evaluateOprf: async (_tok, blinded) => {
          batchSizes.push(blinded.length);
          return { evaluatedElements: blinded };
        },
        lookupContactBuckets: async () => ({ matches: [] }),
      },
      getAccessToken: async () => 'jwt',
      crypto: {
        oprfBlind: async (inputs) => ({
          blinded: inputs.map(() => new Uint8Array(32).fill(1)),
          states: inputs.map(() => new Uint8Array(32).fill(2)),
        }),
        oprfFinalize: async (states) => states.map(() => new Uint8Array(64).fill(3)),
      },
    });

    expect(found).toEqual([]);
    expect(batchSizes).toEqual([MAX_OPRF_BATCH_SIZE, 5]);
  });
});
