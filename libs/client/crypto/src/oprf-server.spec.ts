import { describe, expect, it } from 'vitest';
import { oprfBlind, oprfFinalize } from './crypto.web';
import { oprfEvaluate, oprfHashDirect } from './oprf-server';

describe('oprf-server (Node WASM helper)', () => {
  const key = new Uint8Array(32).fill(0x33);

  it('produces identical 64-byte tokens for direct evaluation and blinded round-trip without browser globals', async () => {
    expect(typeof globalThis.window).toBe('undefined');
    const phone = '+380501234567';
    const direct = await oprfHashDirect(key, phone);
    expect(direct).toBeInstanceOf(Uint8Array);
    expect(direct).toHaveLength(64);

    const { blinded, states } = await oprfBlind([phone]);
    const evaluated = await oprfEvaluate(key, blinded);
    const [finalized] = await oprfFinalize(states, evaluated);
    expect(finalized).toEqual(direct);
  });

  it('rejects wrong-length server keys and empty inputs', async () => {
    await expect(oprfHashDirect(new Uint8Array(16), '+380501234567')).rejects.toThrow(/CryptoError/);
    await expect(oprfHashDirect(key, '')).rejects.toThrow(/CryptoError/);
    await expect(oprfEvaluate(new Uint8Array(16), [])).rejects.toThrow(/CryptoError/);
  });
});
