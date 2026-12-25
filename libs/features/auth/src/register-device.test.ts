import type { KeysApi, PublishEnvelope } from '@wisetalk/client-api';
import type { DeviceKeys, Envelope, KeyPackage } from '@wisetalk/client-crypto';
import type { MlsStateStore } from '@wisetalk/client-store';

import { POOL_TARGET, registerDevice, topUpKeyPackages, TOP_UP_BELOW, type KeyCrypto } from './register-device';

const KEYS: DeviceKeys = { publicKey: Uint8Array.from({ length: 32 }, (_, i) => i), secretKey: Uint8Array.from({ length: 32 }, (_, i) => 255 - i) };
const SIGNATURE = Uint8Array.from({ length: 64 }, (_, i) => i + 100);
const STATE_BLOB = Uint8Array.of(87, 84, 77, 83, 1, 0, 0, 0, 0);

interface Calls {
  created: Array<{ n: number; keys?: DeviceKeys }>;
  lastResort: number;
  signed: Array<{ keys: DeviceKeys; deviceId: string; packages: KeyPackage[] }>;
  published: Array<{ accessToken: string; envelope: PublishEnvelope }>;
  counted: string[];
  restored: Array<{ keys: DeviceKeys; state: Uint8Array }>;
  saved: Uint8Array[];
  order: string[];
}

/** Packages are numbered so an assertion can say which ones went where: package i is the 4 bytes of i. */
function setup(
  held: { available: number; hasLastResort: boolean } = { available: 0, hasLastResort: false },
  over: Partial<KeysApi> = {},
  initialState: Uint8Array | null = null,
  mlsOver: Partial<MlsStateStore> = {},
) {
  const calls: Calls = { created: [], lastResort: 0, signed: [], published: [], counted: [], restored: [], saved: [], order: [] };
  let next = 0;
  let storedState: Uint8Array | null = initialState;
  const crypto: KeyCrypto = {
    createKeyPackages: async (n, keys) => {
      calls.order.push('create');
      calls.created.push({ n, keys });
      return Array.from({ length: n }, () => ({ bytes: Uint8Array.of(0, 0, 0, (next += 1)), lastResort: false }));
    },
    createLastResortKeyPackage: async () => {
      calls.order.push('lastResort');
      calls.lastResort += 1;
      return { bytes: Uint8Array.of(9, 9, 9, 9), lastResort: true };
    },
    signPublish: async (keys, deviceId, packages): Promise<Envelope> => {
      calls.order.push('sign');
      calls.signed.push({ keys, deviceId, packages });
      const lastResort = packages.find((p) => p.lastResort)!.bytes;
      return { deviceId, packages: packages.filter((p) => !p.lastResort).map((p) => p.bytes), lastResort, signature: SIGNATURE };
    },
    exportDeviceState: async () => {
      calls.order.push('export');
      return STATE_BLOB;
    },
    restoreDeviceState: async (keys, state) => {
      calls.order.push('restore');
      calls.restored.push({ keys, state });
    },
  };
  const mlsState: MlsStateStore = {
    save: async (blob) => {
      calls.order.push('save');
      calls.saved.push(blob);
      storedState = blob;
    },
    load: async () => {
      calls.order.push('load');
      return storedState;
    },
    ...mlsOver,
  };
  const api: KeysApi = {
    publish: async (accessToken, envelope) => {
      calls.order.push('publish');
      calls.published.push({ accessToken, envelope });
      return { available: envelope.packages.length + held.available };
    },
    count: async (accessToken) => {
      calls.counted.push(accessToken);
      return held;
    },
    claim: async () => ({ package: Uint8Array.of(1), lastResort: false }),
    ...over,
  };
  return { api, crypto, mlsState, calls };
}

describe('registerDevice', () => {
  it('publishes 100 one-time KeyPackages and 1 last-resort package, signed by the Device key, with the session token', async () => {
    const { api, crypto, mlsState, calls } = setup();

    await registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 'access.jwt' });

    expect(calls.published).toHaveLength(1);
    const { accessToken, envelope } = calls.published[0];
    expect(accessToken).toBe('access.jwt');
    expect(envelope.deviceId).toBe('dev-1');
    expect(envelope.packages).toHaveLength(100);
    expect(new Set(envelope.packages.map((p) => p.join(','))).size).toBe(100);
    expect(Array.from(envelope.lastResort)).toEqual([9, 9, 9, 9]);
    expect(envelope.signature).toBe(SIGNATURE);
  });

  it('persists MLS state before publishing, and does not publish when saving fails', async () => {
    const { api, crypto, mlsState, calls } = setup();
    await registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 't' });
    expect(calls.saved).toEqual([STATE_BLOB]);
    expect(calls.order.indexOf('save')).toBeLessThan(calls.order.indexOf('publish'));

    const boom = new Error('disk full');
    const failing = setup(undefined, undefined, null, { save: async () => Promise.reject(boom) });
    await expect(
      registerDevice({ api: failing.api, crypto: failing.crypto, mlsState: failing.mlsState, keys: KEYS, deviceId: 'd', accessToken: 't' }),
    ).rejects.toBe(boom);
    expect(failing.calls.published).toEqual([]);
  });

  it('signs exactly what it publishes: 100 one-time packages and one last-resort package, with the Device keys and id', async () => {
    const { api, crypto, mlsState, calls } = setup();

    await registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 't' });

    expect(calls.signed).toHaveLength(1);
    const { keys, deviceId, packages } = calls.signed[0];
    expect(keys).toBe(KEYS);
    expect(deviceId).toBe('dev-1');
    expect(packages.filter((p) => !p.lastResort)).toHaveLength(100);
    expect(packages.filter((p) => p.lastResort)).toHaveLength(1);
    expect(calls.published[0].envelope.packages).toEqual(packages.filter((p) => !p.lastResort).map((p) => p.bytes));
  });

  it('makes the packages for the keys it was given, so a restarted app does not depend on an active Device', async () => {
    const { api, crypto, mlsState, calls } = setup();

    await registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 't' });

    expect(calls.created).toEqual([{ n: 100, keys: KEYS }]);
  });

  it('never sends the secret key to the server', async () => {
    const { api, crypto, mlsState, calls } = setup();

    await registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 't' });

    const sent = JSON.stringify(calls.published[0].envelope, (_k, v: unknown) => (v instanceof Uint8Array ? Array.from(v).join(',') : v));
    expect(sent).not.toContain(Array.from(KEYS.secretKey).join(','));
  });

  it('lets a refused publish through to the caller', async () => {
    const boom = new Error('refused');
    const { api, crypto, mlsState } = setup(undefined, { publish: async () => Promise.reject(boom) });

    await expect(registerDevice({ api, crypto, mlsState, keys: KEYS, deviceId: 'd', accessToken: 't' })).rejects.toBe(boom);
  });

  it('uses a pool of 100 and refills below 25', () => {
    expect([POOL_TARGET, TOP_UP_BELOW]).toEqual([100, 25]);
  });
});

describe('topUpKeyPackages', () => {
  const run = (held: { available: number; hasLastResort: boolean }, initialState: Uint8Array | null = null) => {
    const s = setup(held, undefined, initialState);
    return topUpKeyPackages({ api: s.api, crypto: s.crypto, mlsState: s.mlsState, keys: KEYS, deviceId: 'dev-1', accessToken: 'access.jwt' }).then((result) => ({ ...s, result }));
  };

  it('restores previously persisted MLS state before creating top-up packages and saves the merged state before publishing', async () => {
    const prior = Uint8Array.of(87, 84, 77, 83, 1, 0, 0, 0, 1);
    const { calls } = await run({ available: 20, hasLastResort: true }, prior);

    expect(calls.restored).toEqual([{ keys: KEYS, state: prior }]);
    expect(calls.saved).toEqual([STATE_BLOB]);
    expect(calls.order.indexOf('restore')).toBeLessThan(calls.order.indexOf('create'));
    expect(calls.order.indexOf('save')).toBeLessThan(calls.order.indexOf('publish'));
  });

  it('does nothing while the pool is full', async () => {
    const { calls, result } = await run({ available: 100, hasLastResort: true });

    expect(calls.counted).toEqual(['access.jwt']);
    expect(calls.published).toEqual([]);
    expect(calls.created).toEqual([]);
    expect(result).toEqual({ published: 0 });
  });

  it('does nothing at exactly 25 left: the pool is refilled only when fewer than 25 remain', async () => {
    const { calls } = await run({ available: 25, hasLastResort: true });

    expect(calls.published).toEqual([]);
  });

  it('tops the pool up to 100 when 24 are left: 76 new one-time packages and a fresh last-resort package', async () => {
    const { calls, result } = await run({ available: 24, hasLastResort: true });

    expect(calls.created).toEqual([{ n: 76, keys: KEYS }]);
    expect(calls.published).toHaveLength(1);
    expect(calls.published[0].envelope.packages).toHaveLength(76);
    expect(calls.published[0].envelope.deviceId).toBe('dev-1');
    expect(calls.published[0].accessToken).toBe('access.jwt');
    expect(calls.signed[0].packages.filter((p) => p.lastResort)).toHaveLength(1);
    expect(result).toEqual({ published: 76 });
  });

  it('publishes a full pool of 100 when none are left', async () => {
    const { calls } = await run({ available: 0, hasLastResort: false });

    expect(calls.published[0].envelope.packages).toHaveLength(100);
  });

  it('replaces a missing last-resort package even when the pool is healthy', async () => {
    const { calls, result } = await run({ available: 80, hasLastResort: false });

    expect(calls.created).toEqual([]);
    expect(calls.published).toHaveLength(1);
    expect(calls.published[0].envelope.packages).toEqual([]);
    expect(Array.from(calls.published[0].envelope.lastResort)).toEqual([9, 9, 9, 9]);
    expect(result).toEqual({ published: 0 });
  });

  it('lets a failed count through to the caller and publishes nothing', async () => {
    const boom = new Error('offline');
    const s = setup(undefined, { count: async () => Promise.reject(boom) });

    await expect(topUpKeyPackages({ api: s.api, crypto: s.crypto, mlsState: s.mlsState, keys: KEYS, deviceId: 'd', accessToken: 't' })).rejects.toBe(boom);
    expect(s.calls.published).toEqual([]);
  });
});
