import { ApiError, type AuthApi, type KeysApi, type Notice, type NoticesApi, type PublishEnvelope, type SessionBody, type VerifyRequest } from '@wisetalk/client-api';
import { SECRET_KEYS, type MlsStateStore } from '@wisetalk/client-store';

import { createAuthService, type AuthService } from './auth-service';
import type { KeyCrypto } from './register-device';
import { memorySecrets } from './test-support/memory-secrets';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 6, 12);
const PUBLIC_KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const SECRET_KEY = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

const session = (n: number, over: Partial<SessionBody> = {}): SessionBody => ({
  accessToken: `access-${n}`,
  accessExpiresAt: Math.floor(NOW / 1000) + 900,
  refreshToken: `refresh-${n}`,
  refreshExpiresAt: Math.floor(NOW / 1000) + 30 * 86400,
  ...over,
});

interface Calls {
  requestCode: string[];
  verify: VerifyRequest[];
  refresh: Array<string | undefined>;
  setPin: Array<{ accessToken: string; pin: string; currentPin?: string }>;
}

function fakeApi(over: Partial<AuthApi> = {}): { api: AuthApi; calls: Calls } {
  const calls: Calls = { requestCode: [], verify: [], refresh: [], setPin: [] };
  const api: AuthApi = {
    requestCode: async (phone) => void calls.requestCode.push(phone),
    verify: async (req) => {
      calls.verify.push(req);
      return { accountId: 'acc-1', deviceId: 'dev-1', session: session(1) };
    },
    refresh: async (token) => {
      calls.refresh.push(token);
      return session(calls.refresh.length + 1);
    },
    setPin: async (accessToken, pins) => void calls.setPin.push({ accessToken, ...pins }),
    verifyPin: async () => ({ pinRequired: false }),
    ...over,
  };
  return { api, calls };
}

type Secrets = ReturnType<typeof memorySecrets>;
const isStore = (value: Record<string, string> | Secrets | undefined): value is Secrets => typeof (value as Secrets | undefined)?.get === 'function';

interface KeyCalls {
  published: Array<{ accessToken: string; envelope: PublishEnvelope; statusAtPublish: string }>;
  counted: string[];
  created: Array<{ n: number; keys?: { publicKey: Uint8Array; secretKey: Uint8Array } }>;
  restored: Array<{ keys: { publicKey: Uint8Array; secretKey: Uint8Array }; state: Uint8Array }>;
  savedState: Uint8Array[];
  notices: { list: string[]; final: Array<string | undefined> };
}

interface KeyOptions {
  keys?: Partial<KeysApi>;
  notices?: Partial<NoticesApi>;
  /** What the server says the Device still has. */
  held?: { available: number; hasLastResort: boolean };
  /** What the server lists for a signed-in Device, and what the final read returns. */
  listed?: Notice[];
  final?: Notice[];
  /** Optional persisted MLS state store to seed or share across simulated restarts. */
  mlsState?: MlsStateStore;
}

const FAKE_MLS_STATE = Uint8Array.of(87, 84, 77, 83, 1, 0, 0, 0, 0);

/** Crypto, KeysApi and NoticesApi stand-ins that record what they were asked. */
function fakeKeys(getStatus: () => string, over: KeyOptions) {
  const calls: KeyCalls = { published: [], counted: [], created: [], restored: [], savedState: [], notices: { list: [], final: [] } };
  let persisted: Uint8Array | null = null;
  const mlsState: MlsStateStore = over.mlsState ?? {
    save: async (blob) => {
      calls.savedState.push(blob);
      persisted = blob;
    },
    load: async () => persisted,
  };
  const crypto: KeyCrypto = {
    createKeyPackages: async (n, keys) => {
      calls.created.push({ n, keys });
      return Array.from({ length: n }, (_, i) => ({ bytes: Uint8Array.of(i, 1), lastResort: false }));
    },
    createLastResortKeyPackage: async () => ({ bytes: Uint8Array.of(9), lastResort: true }),
    signPublish: async (_keys, deviceId, packages) => ({
      deviceId,
      packages: packages.filter((p) => !p.lastResort).map((p) => p.bytes),
      lastResort: packages.find((p) => p.lastResort)!.bytes,
      signature: new Uint8Array(64),
    }),
    exportDeviceState: async () => FAKE_MLS_STATE,
    restoreDeviceState: async (keys, state) => {
      calls.restored.push({ keys, state });
    },
  };
  const keys: KeysApi = {
    publish: async (accessToken, envelope) => {
      calls.published.push({ accessToken, envelope, statusAtPublish: getStatus() });
      return { available: envelope.packages.length };
    },
    count: async (accessToken) => {
      calls.counted.push(accessToken);
      return over.held ?? { available: 100, hasLastResort: true };
    },
    claim: async () => ({ package: Uint8Array.of(1), lastResort: false }),
    ...over.keys,
  };
  const notices: NoticesApi = {
    list: async (accessToken) => {
      calls.notices.list.push(accessToken);
      return over.listed ?? [];
    },
    readFinal: async (token) => {
      calls.notices.final.push(token);
      return over.final ?? [];
    },
    ...over.notices,
  };
  return { crypto, keys, notices, mlsState, calls };
}

function setup(opts: KeyOptions & { wipeHistory?: () => Promise<void>; api?: Partial<AuthApi>; web?: boolean; secrets?: Record<string, string> | Secrets; now?: () => number } = {}) {
  const { api, calls } = fakeApi(opts.api);
  const secrets = isStore(opts.secrets) ? opts.secrets : memorySecrets(opts.secrets);
  let generated = 0;
  /** The status shown at each wipe of the local history. */
  const wipes: string[] = [];
  // Assigned right below; the stand-ins read the service's status only when called.
  // eslint-disable-next-line prefer-const
  let service: AuthService;
  const fake = fakeKeys(() => service.getState().status, opts);
  service = createAuthService({
    api,
    keys: fake.keys,
    notices: fake.notices,
    crypto: fake.crypto,
    secrets,
    mlsState: fake.mlsState,
    wipeHistory: async () => {
      wipes.push(service.getState().status);
      await opts.wipeHistory?.();
    },
    generateDevice: async () => {
      generated += 1;
      return { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY };
    },
    deviceName: 'WiseTalk test',
    clientType: opts.web ? 'web' : 'native',
    now: opts.now ?? (() => NOW),
  });
  return { service, calls, secrets, mlsState: fake.mlsState, generated: () => generated, keyCalls: fake.calls, wipes };
}

const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ApiError);

describe('AuthService signup', () => {
  it('asks for a code, remembers the number for the next step and starts signed out', async () => {
    const { service, calls } = setup();
    await service.restore();

    await service.requestCode('+380501234567');

    expect(calls.requestCode).toEqual(['+380501234567']);
    expect(service.getState()).toMatchObject({ status: 'signedOut', pendingPhone: '+380501234567' });
  });

  it('does not remember the number when the code request is refused', async () => {
    const { service } = setup({ api: { requestCode: async () => Promise.reject(new ApiError('RATE_LIMITED', 429)) } });
    await service.restore();

    const err = await failure(service.requestCode('+380501234567'));

    expect(err).toMatchObject({ code: 'RATE_LIMITED' });
    expect(service.getState().pendingPhone).toBeUndefined();
  });

  it('registers a Device with a freshly generated identity key and signs in', async () => {
    const { service, calls } = setup();
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(calls.verify).toEqual([{ phone: '+380501234567', code: '123456', deviceName: 'WiseTalk test', identityPublicKey: PUBLIC_KEY }]);
    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-1', deviceId: 'dev-1', pendingPhone: undefined, pinSet: false });
  });

  it('keeps the refresh token and the Device keys in the SecretStore', async () => {
    const { service, secrets } = setup();
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    const stored = secrets.dump();
    expect(stored[SECRET_KEYS.refreshToken]).toBe('refresh-1');
    // Independent expected value: base64 of bytes 0..31 and 255..224.
    expect(JSON.parse(stored['device'])).toEqual({
      accountId: 'acc-1',
      deviceId: 'dev-1',
      publicKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
      secretKey: '//79/Pv6+fj39vX08/Lx8O/u7ezr6uno5+bl5OPi4eA=',
    });
  });

  it('stores no refresh token for a web client, whose token lives in an HttpOnly cookie', async () => {
    const { service, secrets } = setup({ web: true, api: { verify: async () => ({ accountId: 'a', deviceId: 'd', session: session(1, { refreshToken: undefined }) }) } });
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(service.getState().status).toBe('signedIn');
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBeUndefined();
  });

  it('stays at the code step on a wrong code and reuses the same Device key for the retry', async () => {
    let attempt = 0;
    const { service, generated, calls } = setup({
      api: {
        verify: async () => {
          attempt += 1;
          if (attempt === 1) throw new ApiError('INVALID_CODE', 400);
          return { accountId: 'acc-1', deviceId: 'dev-1', session: session(1) };
        },
      },
    });
    await service.restore();
    await service.requestCode('+380501234567');

    const err = await failure(service.verifyCode('000000'));
    expect(err).toMatchObject({ code: 'INVALID_CODE' });
    expect(service.getState()).toMatchObject({ status: 'signedOut', pendingPhone: '+380501234567' });

    await service.verifyCode('123456');
    expect(generated()).toBe(1);
    expect(service.getState().status).toBe('signedIn');
  });

  it('asks for the PIN when the number has a Registration Lock and sends it with the same code on the retry', async () => {
    const verify = jest.fn<Promise<{ accountId: string; deviceId: string; session: SessionBody }>, [VerifyRequest]>(async (req) => {
      if (req.pin === undefined) throw new ApiError('PIN_REQUIRED', 403);
      return { accountId: 'acc-1', deviceId: 'dev-1', session: session(1) };
    });
    const { service, generated } = setup({ api: { verify } });
    await service.restore();
    await service.requestCode('+380501234567');

    const err = await failure(service.verifyCode('123456'));
    expect(err).toMatchObject({ code: 'PIN_REQUIRED', status: 403 });
    expect(service.getState().status).toBe('signedOut');

    await service.verifyCode('123456', '482913');

    expect(verify.mock.calls.map(([req]) => req.pin)).toEqual([undefined, '482913']);
    expect(generated()).toBe(1);
    expect(service.getState().status).toBe('signedIn');
  });

  it('counts the PIN as set after a registration that needed it, so the person is not asked to set one again', async () => {
    const verify = jest.fn<Promise<{ accountId: string; deviceId: string; session: SessionBody }>, [VerifyRequest]>(async (req) => {
      if (req.pin === undefined) throw new ApiError('PIN_REQUIRED', 403);
      return { accountId: 'acc-1', deviceId: 'dev-1', session: session(1) };
    });
    const { service, secrets } = setup({ api: { verify } });
    await service.restore();
    await service.requestCode('+380501234567');
    await failure(service.verifyCode('123456'));

    await service.verifyCode('123456', '482913');

    expect(service.getState()).toMatchObject({ pinSet: true, pinReminderDue: false });
    expect(JSON.parse(secrets.dump()['pin-state'])).toEqual({ setAt: NOW });
  });

  it('never writes the phone number to storage, at the code step or after signup', async () => {
    const { service, secrets } = setup();
    await service.requestCode('+380501234567');
    expect(JSON.stringify(secrets.dump())).not.toContain('380501234567');

    await service.verifyCode('123456');

    expect(JSON.stringify(secrets.dump())).not.toContain('380501234567');
    expect(JSON.stringify(service.getState())).not.toContain('380501234567');
  });

  it('is signed in with its refresh token stored even when a Notices write fails after the server registered the Device', async () => {
    const secrets = memorySecrets();
    const failing: typeof secrets = { ...secrets, set: async (key, value) => (key === 'notices' ? Promise.reject(new Error('disk full')) : secrets.set(key, value)) };
    const { service } = setup({ secrets: failing });
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(service.getState()).toMatchObject({ status: 'signedIn', deviceId: 'dev-1' });
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-1');
    expect(secrets.dump()['device']).toBeDefined();
  });

  it('forgets the pending number and key when the person goes back', async () => {
    const { service, generated } = setup();
    await service.requestCode('+380501234567');
    await failure(service.verifyCode('1'));
    service.cancelSignup();

    expect(service.getState().pendingPhone).toBeUndefined();

    await service.requestCode('+380509999999');
    await service.verifyCode('123456');
    expect(generated()).toBe(2);
  });

  it('refuses a code before a number was given', async () => {
    const { service } = setup();

    expect(await failure(service.verifyCode('123456'))).toMatchObject({ code: 'INVALID_PHONE' });
  });
});

describe('AuthService Registration Lock PIN', () => {
  async function signedIn(extra: Parameters<typeof setup>[0] = {}) {
    // `now` is read lazily by the closures, so tests can move the clock after signup.
    const ctx = setup(extra);
    await ctx.service.requestCode('+380501234567');
    await ctx.service.verifyCode('123456');
    return ctx;
  }

  it('sets the PIN with the access token and starts the reminder clock', async () => {
    const { service, calls, secrets } = await signedIn();

    await service.setPin('482913');

    expect(calls.setPin).toEqual([{ accessToken: 'access-1', pin: '482913' }]);
    expect(JSON.parse(secrets.dump()['pin-state'])).toEqual({ setAt: NOW });
    expect(service.getState()).toMatchObject({ pinSet: true, pinReminderDue: false });
  });

  it('does not store a PIN the server refused', async () => {
    const { service, secrets } = await signedIn({ api: { setPin: async () => Promise.reject(new ApiError('INVALID_PIN_FORMAT', 400)) } });

    expect(await failure(service.setPin('482913'))).toMatchObject({ code: 'INVALID_PIN_FORMAT' });
    expect(secrets.dump()['pin-state']).toBeUndefined();
    expect(service.getState().pinSet).toBe(false);
  });

  it('never sends the PIN anywhere but the PUT body (not into state or storage)', async () => {
    const { service, secrets } = await signedIn();

    await service.setPin('482913');

    expect(JSON.stringify(service.getState())).not.toContain('482913');
    expect(JSON.stringify(secrets.dump())).not.toContain('482913');
  });

  it('refreshes an access token that is about to expire before it sets the PIN', async () => {
    let now = NOW;
    const { service, calls } = await signedIn({ now: () => now });
    // Within 30 s of the 15-minute expiry.
    now += 14 * 60 * 1000 + 40 * 1000;

    await service.setPin('482913');

    expect(calls.refresh).toEqual(['refresh-1']);
    expect(calls.setPin[0].accessToken).toBe('access-2');
  });

  it('does not spend another refresh token on an access token it has just received, even when the device clock is far ahead', async () => {
    let now = NOW;
    const { service, calls, keyCalls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, now: () => now, held: { available: 10, hasLastResort: true } });
    // The device clock reads 13 days later than the server's: the token's expiry looks long past.
    now += 13 * DAY;
    await service.restore();

    await service.topUpKeys();

    expect(calls.refresh).toEqual(['refresh-old']);
    expect(keyCalls.counted).toEqual(['access-2']);
  });

  it('becomes due for a reminder after 14 days and stays usable when skipped', async () => {
    let now = NOW;
    const { service, secrets } = await signedIn({ now: () => now });
    await service.setPin('482913');

    // The app is opened again 14 days later.
    const reopened = setup({ now: () => now + 14 * DAY, secrets });
    await reopened.service.restore();
    expect(reopened.service.getState()).toMatchObject({ status: 'signedIn', pinReminderDue: true });

    await reopened.service.deferPinReminder();

    expect(reopened.service.getState()).toMatchObject({ status: 'signedIn', pinReminderDue: false });
    expect(JSON.parse(secrets.dump()['pin-state'])).toEqual({ setAt: NOW, lastPromptAt: NOW + 14 * DAY });
  });

  it('checks a PIN typed at the reminder against the one on the server and counts it as answered', async () => {
    let now = NOW;
    const first = await signedIn({ now: () => now });
    await first.service.setPin('482913');
    now += 15 * DAY;
    const { service, calls, secrets } = setup({ now: () => now, secrets: first.secrets });
    await service.restore();
    expect(service.getState().pinReminderDue).toBe(true);

    await service.confirmPin('482913');

    expect(calls.setPin.at(-1)).toMatchObject({ pin: '482913', currentPin: '482913' });
    expect(service.getState().pinReminderDue).toBe(false);
    expect(JSON.parse(secrets.dump()['pin-state']).lastPromptAt).toBe(now);
  });

  it('keeps the reminder due and reports a wrong PIN, leaving skip available', async () => {
    let now = NOW;
    const wrongPin: Partial<AuthApi> = {
      setPin: async (_t, pins) => {
        if (pins.currentPin !== undefined) throw new ApiError('INVALID_PIN', 403);
      },
    };
    const first = await signedIn({ now: () => now, api: wrongPin });
    await first.service.setPin('482913');
    now += 15 * DAY;
    const { service, secrets } = setup({ now: () => now, secrets: first.secrets, api: wrongPin });
    await service.restore();

    expect(await failure(service.confirmPin('111111'))).toMatchObject({ code: 'INVALID_PIN', status: 403 });
    expect(service.getState()).toMatchObject({ status: 'signedIn', pinReminderDue: true });
    expect(JSON.parse(secrets.dump()['pin-state'])).toEqual({ setAt: NOW });

    await service.deferPinReminder();
    expect(service.getState().pinReminderDue).toBe(false);
  });
});

describe('AuthService restore', () => {
  it('signs a web client in again from the cookie, sending no token', async () => {
    const { service, calls } = setup({ web: true, api: { refresh: async () => session(7, { refreshToken: undefined }) } });

    await service.restore();

    expect(service.getState().status).toBe('signedIn');
    expect(calls.refresh).toEqual([]);
  });

  it('signs a native client in again with the stored refresh token and stores the rotated one', async () => {
    const { service, calls, secrets } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: JSON.stringify({ accountId: 'acc-9', deviceId: 'dev-9', publicKey: 'x', secretKey: 'y' }) } });

    await service.restore();

    expect(calls.refresh).toEqual(['refresh-old']);
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-2');
    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-9', deviceId: 'dev-9' });
  });

  it('is signed out without a request when a native client has no refresh token', async () => {
    const { service, calls } = setup();

    await service.restore();

    expect(calls.refresh).toEqual([]);
    expect(service.getState().status).toBe('signedOut');
  });

  it('drops a refresh token the server refused and signs out', async () => {
    const { service, secrets } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old' },
      api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) },
    });

    await service.restore();

    expect(service.getState().status).toBe('signedOut');
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBeUndefined();
  });

  it('keeps the refresh token when the server can not be reached', async () => {
    const { service, secrets } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old' },
      api: { refresh: async () => Promise.reject(new ApiError('NETWORK', 0)) },
    });

    await service.restore();

    expect(service.getState().status).toBe('signedOut');
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-old');
  });

  it('spends a refresh token once however many callers ask at the same time', async () => {
    const { service, calls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old' } });

    await Promise.all([service.restore(), service.restore(), service.restore()]);

    expect(calls.refresh).toEqual(['refresh-old']);
  });

  it('keeps the Device signup just stored when a stale restore is refused late', async () => {
    let rejectStale!: (e: unknown) => void;
    const stale = new Promise<SessionBody>((_, reject) => (rejectStale = reject));
    let markSent!: () => void;
    const sent = new Promise<void>((resolve) => (markSent = resolve));
    const { service, secrets, calls, keyCalls } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-stale', device: DEVICE_RECORD },
      api: {
        refresh: (token) => {
          markSent();
          return token === 'refresh-stale' ? stale : Promise.resolve(session(5));
        },
      },
      final: [NOTICE],
    });
    const restoring = service.restore();
    await sent;
    await service.requestCode('+380501234567');
    await service.verifyCode('123456');
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-1');

    rejectStale(new ApiError('INVALID_REFRESH', 401));
    await restoring;

    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-1');
    expect(JSON.parse(secrets.dump()['device'])).toMatchObject({ deviceId: 'dev-1' });
    expect(service.getState()).toMatchObject({ status: 'signedIn', deviceId: 'dev-1', notices: [] });
    expect(keyCalls.notices.final).toEqual([]);
    // The new session still works: the stale failure did not drop its access token.
    await service.setPin('482913');
    expect(calls.setPin).toEqual([{ accessToken: 'access-1', pin: '482913' }]);
  });

  it('does not let a late success of a stale restore overwrite the refresh token signup just stored', async () => {
    let resolveStale!: (s: SessionBody) => void;
    const stale = new Promise<SessionBody>((resolve) => (resolveStale = resolve));
    let markSent!: () => void;
    const sent = new Promise<void>((resolve) => (markSent = resolve));
    const { service, secrets } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-stale' },
      api: {
        refresh: () => {
          markSent();
          return stale;
        },
      },
    });
    const restoring = service.restore();
    await sent;
    await service.requestCode('+380501234567');
    await service.verifyCode('123456');

    resolveStale(session(9));
    await restoring;

    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-1');
  });

  it('can restore again after the server could not be reached, so an offline start does not stay signed out for the whole run', async () => {
    let online = false;
    const { service, calls } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD },
      api: {
        refresh: async (token) => {
          calls.refresh.push(token);
          if (!online) throw new ApiError('NETWORK', 0);
          return session(2);
        },
      },
    });
    await service.restore();
    expect(service.getState().status).toBe('signedOut');

    online = true;
    await service.restore();

    expect(service.getState()).toMatchObject({ status: 'signedIn', deviceId: 'dev-9' });
    expect(calls.refresh).toEqual(['refresh-old', 'refresh-old']);
  });

  it('keeps a refused token final: a second restore does not ask the server again', async () => {
    const { service, calls } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old' },
      api: { refresh: async (token) => (calls.refresh.push(token), Promise.reject(new ApiError('INVALID_REFRESH', 401))) },
    });

    await service.restore();
    await service.restore();

    expect(calls.refresh).toEqual(['refresh-old']);
  });

  it('spends one refresh token when several operations find the access token expired at the same time', async () => {
    let now = NOW;
    const { service, calls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, now: () => now });
    await service.restore();
    calls.refresh.length = 0;
    // Past the 15-minute expiry and past the freshness window of the token restore received.
    now += 20 * 60 * 1000;

    await Promise.all([service.setPin('111111'), service.setPin('222222'), service.setPin('333333')]);

    expect(calls.refresh).toHaveLength(1);
  });

  it('tells subscribers when the state changes', async () => {
    const { service } = setup();
    const seen: string[] = [];
    service.subscribe(() => seen.push(service.getState().status));

    await service.restore();

    expect(seen).toContain('signedOut');
  });
});

const DEVICE_RECORD = JSON.stringify({
  accountId: 'acc-9',
  deviceId: 'dev-9',
  // Base64 of bytes 0..31 and 255..224 (the keys the fake crypto generates).
  publicKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
  secretKey: '//79/Pv6+fj39vX08/Lx8O/u7ezr6uno5+bl5OPi4eA=',
});
const NOTICE: Notice = { id: 'n-1', outcome: 'REGISTRATION_COMPLETED', createdAt: 1_900_000_000 };
const NOTICE_2: Notice = { id: 'n-2', outcome: 'REGISTRATION_REFUSED_INVALID_PIN', createdAt: 1_900_000_500 };

describe('AuthService KeyPackages after signup', () => {
  it('publishes 100 one-time KeyPackages and 1 last-resort package for the new Device with its session token', async () => {
    const { service, keyCalls } = setup();
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(keyCalls.published).toHaveLength(1);
    const { accessToken, envelope } = keyCalls.published[0];
    expect(accessToken).toBe('access-1');
    expect(envelope.deviceId).toBe('dev-1');
    expect(envelope.packages).toHaveLength(100);
    expect(Array.from(envelope.lastResort)).toEqual([9]);
    expect(envelope.signature).toHaveLength(64);
    expect(keyCalls.created).toEqual([{ n: 100, keys: { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY } }]);
  });

  it('has published before it reports signed in, so a person never sees the signed-in screen without keys', async () => {
    const { service, keyCalls } = setup();
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(keyCalls.published[0].statusAtPublish).not.toBe('signedIn');
    expect(service.getState().status).toBe('signedIn');
  });

  it('publishes for a web client too', async () => {
    const { service, keyCalls } = setup({ web: true, api: { verify: async () => ({ accountId: 'a', deviceId: 'd', session: session(1, { refreshToken: undefined }) }) } });
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(keyCalls.published).toHaveLength(1);
    expect(keyCalls.published[0].envelope.deviceId).toBe('d');
  });

  it('stays signed in with its Device stored when the publish fails, and says nothing it could leak', async () => {
    const { service, secrets, keyCalls } = setup({ keys: { publish: async () => Promise.reject(new ApiError('NETWORK', 0)) } });
    await service.requestCode('+380501234567');

    await service.verifyCode('123456');

    expect(service.getState()).toMatchObject({ status: 'signedIn', deviceId: 'dev-1' });
    expect(secrets.dump()['device']).toBeDefined();
    expect(keyCalls.published).toEqual([]);
  });
});

describe('AuthService.topUpKeys', () => {
  it('counts with a fresh access token and, below 25, publishes up to 100 with the stored Device keys', async () => {
    const { service, keyCalls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, held: { available: 10, hasLastResort: true } });
    await service.restore();

    await service.topUpKeys();

    expect(keyCalls.counted).toEqual(['access-2']);
    expect(keyCalls.published).toHaveLength(1);
    expect(keyCalls.published[0].envelope).toMatchObject({ deviceId: 'dev-9' });
    expect(keyCalls.published[0].envelope.packages).toHaveLength(90);
    expect(keyCalls.created).toEqual([{ n: 90, keys: { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY } }]);
  });

  it('publishes nothing while 25 or more are left', async () => {
    const { service, keyCalls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, held: { available: 25, hasLastResort: true } });
    await service.restore();

    await service.topUpKeys();

    expect(keyCalls.counted).toHaveLength(1);
    expect(keyCalls.published).toEqual([]);
  });

  it('does nothing when no Device is stored on this install', async () => {
    const { service, keyCalls } = setup({ web: true });
    await service.restore();

    await service.topUpKeys();

    expect(keyCalls.counted).toEqual([]);
  });

  it('asks the server once however many callers ask at the same time', async () => {
    const { service, keyCalls } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD } });
    await service.restore();

    await Promise.all([service.topUpKeys(), service.topUpKeys(), service.topUpKeys()]);

    expect(keyCalls.counted).toHaveLength(1);
  });

  it('lets a failure through, so the app can try again at the next start', async () => {
    const { service } = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, keys: { count: async () => Promise.reject(new ApiError('NETWORK', 0)) } });
    await service.restore();

    expect(await failure(service.topUpKeys())).toMatchObject({ code: 'NETWORK' });
  });
});

describe('AuthService Notices', () => {
  const revoked = (over: Parameters<typeof setup>[0] = {}) =>
    setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'last-refresh', device: DEVICE_RECORD },
      api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) },
      ...over,
    });

  it('reads its Notices once with its last refresh token when the server refuses it, and shows them while signed out', async () => {
    const { service, keyCalls, secrets } = revoked({ final: [NOTICE] });

    await service.restore();

    expect(keyCalls.notices.final).toEqual(['last-refresh']);
    expect(service.getState()).toMatchObject({ status: 'signedOut', notices: [NOTICE] });
    // The token is spent and the dead Device forgotten, so it is read once.
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBeUndefined();
    expect(secrets.dump()['device']).toBeUndefined();
  });

  it('does not ask again at the next start', async () => {
    const first = revoked({ final: [NOTICE] });
    await first.service.restore();
    const second = setup({ secrets: first.secrets, api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) } });

    await second.service.restore();

    expect(second.keyCalls.notices.final).toEqual([]);
  });

  it('keeps the Notices it read across a restart until the person dismisses them', async () => {
    const first = revoked({ final: [NOTICE, NOTICE_2] });
    await first.service.restore();

    const second = setup({ secrets: first.secrets });
    await second.service.restore();

    // Newest first.
    expect(second.service.getState().notices).toEqual([NOTICE_2, NOTICE]);
  });

  it('forgets a dismissed Notice for good', async () => {
    const first = revoked({ final: [NOTICE, NOTICE_2] });
    await first.service.restore();

    await first.service.dismissNotice('n-1');

    expect(first.service.getState().notices).toEqual([NOTICE_2]);
    const second = setup({ secrets: first.secrets });
    await second.service.restore();
    expect(second.service.getState().notices).toEqual([NOTICE_2]);
  });

  it('forgets the Notices kept for an earlier Device once a new Device is registered on this install', async () => {
    const first = revoked({ final: [NOTICE] });
    await first.service.restore();
    expect(first.service.getState().notices).toEqual([NOTICE]);
    await first.service.requestCode('+380509999999');

    await first.service.verifyCode('123456');

    expect(first.service.getState()).toMatchObject({ status: 'signedIn', notices: [] });
    const reopened = setup({ secrets: first.secrets });
    await reopened.service.restore();
    expect(reopened.service.getState().notices).toEqual([]);
  });

  it('shows no Notice and does not loop when the final read is refused too', async () => {
    const { service, secrets, keyCalls } = revoked({ notices: { readFinal: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) } });

    await service.restore();

    expect(service.getState()).toMatchObject({ status: 'signedOut', notices: [] });
    expect(keyCalls.notices.final).toEqual([]);
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBeUndefined();
    expect(secrets.dump()['device']).toBeUndefined();
  });

  it('keeps the refresh token and the Device for the next start when the final read could not reach the server', async () => {
    const { service, secrets } = revoked({ notices: { readFinal: async () => Promise.reject(new ApiError('NETWORK', 0)) } });

    await service.restore();

    expect(service.getState()).toMatchObject({ status: 'signedOut', notices: [] });
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('last-refresh');
    expect(secrets.dump()['device']).toBe(DEVICE_RECORD);
  });

  it('does not read final Notices on a native install that never held a refresh token', async () => {
    const { service, keyCalls } = setup({ api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) } });

    await service.restore();

    expect(keyCalls.notices.final).toEqual([]);
  });

  it('reads them for a web install that had a Device, with no token because the cookie carries it', async () => {
    const { service, keyCalls } = setup({ web: true, secrets: { device: DEVICE_RECORD }, api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) } });

    await service.restore();

    // toStrictEqual: toEqual treats [] and [undefined] as equal, which would pass without any read.
    expect(keyCalls.notices.final).toStrictEqual([undefined]);
  });

  it('does not read them for a web visitor that never registered a Device', async () => {
    const { service, keyCalls } = setup({ web: true, api: { refresh: async () => Promise.reject(new ApiError('INVALID_REFRESH', 401)) } });

    await service.restore();

    expect(keyCalls.notices.final).toEqual([]);
  });

  it('lists the Notices of a signed-in Device at start', async () => {
    const { service, keyCalls } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD },
      listed: [NOTICE_2],
    });

    await service.restore();

    expect(service.getState()).toMatchObject({ status: 'signedIn', notices: [NOTICE_2] });
    expect(keyCalls.notices.final).toEqual([]);
  });

  it('starts signed in even when the Notices can not be listed', async () => {
    const { service } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD },
      notices: { list: async () => Promise.reject(new ApiError('NETWORK', 0)) },
    });

    await service.restore();

    expect(service.getState()).toMatchObject({ status: 'signedIn', notices: [] });
  });

  it('does not show again a Notice the person dismissed when the server lists it once more', async () => {
    const first = setup({ secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD }, listed: [NOTICE, NOTICE_2] });
    await first.service.restore();
    await first.service.dismissNotice('n-1');

    const second = setup({ secrets: first.secrets, listed: [NOTICE, NOTICE_2] });
    await second.service.restore();

    expect(second.service.getState().notices).toEqual([NOTICE_2]);
  });
});

describe('AuthService MLS state persistence', () => {
  it('persists MLS state on signup and hydrates it on restore after a restart', async () => {
    const first = setup();
    await first.service.requestCode('+380501234567');
    await first.service.verifyCode('123456');

    expect(first.keyCalls.savedState).toEqual([FAKE_MLS_STATE]);

    const reopened = setup({ secrets: first.secrets, mlsState: first.mlsState });
    await reopened.service.restore();

    expect(reopened.service.getState().status).toBe('signedIn');
    expect(reopened.keyCalls.restored).toEqual([{ keys: { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY }, state: FAKE_MLS_STATE }]);
  });

  it('stays signed in on restore even if hydrating MLS state throws', async () => {
    const { service } = setup({
      secrets: { [SECRET_KEYS.refreshToken]: 'refresh-old', device: DEVICE_RECORD },
      mlsState: { save: async () => undefined, load: async () => Promise.reject(new Error('storage locked')) },
    });

    await service.restore();

    expect(service.getState().status).toBe('signedIn');
  });
});

describe('AuthService local history', () => {
  const REFUSED = () => Promise.reject(new ApiError('INVALID_REFRESH', 401));
  const NO_NOTICE: KeyOptions = { notices: { readFinal: REFUSED } };
  const RECORD = { accountId: 'acc-old', deviceId: 'dev-old', publicKey: 'AAAA', secretKey: 'AAAA' };
  const PRIMARY = { [SECRET_KEYS.refreshToken]: 'last-refresh', device: JSON.stringify(RECORD) };
  const LINKED = { ...PRIMARY, device: JSON.stringify({ ...RECORD, linked: true }) };
  const NOTICE: Notice = { id: 'n-1', kind: 'REREGISTRATION', outcome: 'REGISTRATION_COMPLETED', createdAt: 1 } as unknown as Notice;
  const answer = (accountId: string): Partial<AuthApi> => ({ refresh: REFUSED, verify: async () => ({ accountId, deviceId: 'dev-new', session: session(1) }) });
  const memoryMls = () => {
    let blob: Uint8Array | null = Uint8Array.of(1);
    return { save: async (b: Uint8Array) => void (blob = b), load: async () => blob, clear: async () => void (blob = null) };
  };
  const signIn = async (service: AuthService) => {
    await service.requestCode('+380501234567');
    await service.verifyCode('123456');
  };

  it('is wiped at start when a Linked Device was revoked while the app was closed', async () => {
    const mlsState = memoryMls();
    const { service, secrets, wipes } = setup({ ...NO_NOTICE, mlsState, secrets: LINKED, api: { refresh: REFUSED } });

    await service.restore();

    expect(service.getState().status).toBe('signedOut');
    expect(wipes).toHaveLength(1);
    expect(await mlsState.load()).toBeNull();
    expect(secrets.dump()).toEqual({});
  });

  it('is wiped for a Linked Device even when the final Notices can not be asked for', async () => {
    const { service, wipes } = setup({ notices: { readFinal: async () => Promise.reject(new ApiError('NETWORK', 0)) }, secrets: LINKED, api: { refresh: REFUSED } });

    await service.restore();

    expect(wipes).toHaveLength(1);
  });

  it('leaves the signed-in screens before it is wiped when the refusal comes while the app runs', async () => {
    let time = NOW;
    let refused = false;
    const { service, wipes } = setup({ ...NO_NOTICE, secrets: LINKED, now: () => time, api: { refresh: async () => (refused ? REFUSED() : session(2)) } });
    await service.restore();
    expect(service.getState().status).toBe('signedIn');
    refused = true;
    time += DAY;

    expect(await failure(service.getAccessToken())).toMatchObject({ code: 'INVALID_REFRESH' });

    expect(wipes).toEqual(['signedOut']);
    expect(service.getState()).toMatchObject({ status: 'signedOut', accountId: undefined, deviceId: undefined });
  });

  it('is wiped on a Primary Device whose number was registered again elsewhere, and the Notice about it stays', async () => {
    const { service, wipes } = setup({ final: [NOTICE], secrets: PRIMARY, api: { refresh: REFUSED } });

    await service.restore();

    expect(wipes).toHaveLength(1);
    expect(service.getState()).toMatchObject({ status: 'signedOut', notices: [NOTICE] });
  });

  it('is kept on a Primary Device whose session only ran out, and is there when the same Account signs in again', async () => {
    const { service, wipes } = setup({ ...NO_NOTICE, secrets: PRIMARY, api: answer('acc-old') });

    await service.restore();
    await signIn(service);

    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-old' });
    expect(wipes).toEqual([]);
  });

  it('is kept when the server can not be reached', async () => {
    const { service, wipes } = setup({ secrets: LINKED, api: { refresh: async () => Promise.reject(new ApiError('NETWORK', 0)) } });

    await service.restore();

    expect(wipes).toEqual([]);
  });

  it('is wiped before another Account signs in on this install', async () => {
    const mlsState = memoryMls();
    const first = setup({ ...NO_NOTICE, secrets: PRIMARY, api: { refresh: REFUSED } });
    await first.service.restore();
    const { service, wipes } = setup({ ...NO_NOTICE, mlsState, secrets: first.secrets, api: answer('acc-new'), keys: { publish: async () => Promise.reject(new ApiError('NETWORK', 0)) } });
    await service.restore();

    await signIn(service);

    expect(wipes).toEqual(['signedOut']);
    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-new' });
    expect(await mlsState.load()).toEqual(FAKE_MLS_STATE);
  });

  it('is wiped before a Device of another Account is linked on this install', async () => {
    const { service, secrets, wipes } = setup({ ...NO_NOTICE, secrets: PRIMARY, api: { refresh: REFUSED } });
    await service.restore();

    await service.adoptLinkedSession({ accountId: 'acc-new', deviceId: 'dev-new', session: session(1), keys: { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY } });

    expect(wipes).toEqual(['signedOut']);
    expect(JSON.parse(secrets.dump()['device']!)).toMatchObject({ accountId: 'acc-new', linked: true });
  });

  it('is wiped at sign-in when nobody knows whose it is', async () => {
    const { service, wipes } = setup({ secrets: { [SECRET_KEYS.storageKey]: 'k' } });
    await service.restore();

    await signIn(service);

    expect(wipes).toEqual(['signedOut']);
  });

  it('is wiped at the next start when the first try failed', async () => {
    const first = setup({ final: [NOTICE], secrets: PRIMARY, api: { refresh: REFUSED }, wipeHistory: async () => Promise.reject(new Error('disk')) });
    await first.service.restore();
    expect(first.service.getState().status).toBe('signedOut');

    const second = setup({ secrets: first.secrets });
    await second.service.restore();
    const third = setup({ secrets: first.secrets });
    await third.service.restore();

    expect(second.wipes).toHaveLength(1);
    expect(third.wipes).toEqual([]);
  });

  it('keeps another Account out while it can not be wiped', async () => {
    let broken = true;
    const { service } = setup({ ...NO_NOTICE, secrets: PRIMARY, api: answer('acc-new'), wipeHistory: async () => (broken ? Promise.reject(new Error('disk')) : undefined) });
    await service.restore();

    expect(await failure(signIn(service))).toBeDefined();
    expect(service.getState().status).toBe('signedOut');

    broken = false;
    await signIn(service);
    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-new' });
  });

  it.each([{ web: true }, { web: false }])('signs the new Account in at a later start, once the wipe its sign-in could not finish is done (web: $web)', async ({ web }) => {
    const BROKEN = async () => Promise.reject(new Error('disk'));
    const first = setup({ ...NO_NOTICE, web, secrets: PRIMARY, api: answer('acc-new'), wipeHistory: BROKEN });
    await first.service.restore();
    expect(await failure(signIn(first.service))).toBeDefined();

    // The server keeps the new session alive, so a refresh succeeds from here on.
    const second = setup({ web, secrets: first.secrets, wipeHistory: BROKEN });
    await second.service.restore();
    expect(second.service.getState().status).toBe('signedOut');
    expect(second.calls.refresh).toEqual([]);

    const third = setup({ web, secrets: first.secrets });
    await third.service.restore();
    expect(third.wipes).toHaveLength(1);
    expect(third.service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-new', deviceId: 'dev-new' });
  });

  it.each([{ broken: true }, { broken: false }])('is not shown to a new Account when a slow start of the earlier one ends during its sign-in (wipe fails: $broken)', async ({ broken }) => {
    let answerRefresh: (s: SessionBody) => void = () => undefined;
    let endWipe: () => void = () => undefined;
    const { service, wipes } = setup({
      secrets: PRIMARY,
      api: { ...answer('acc-new'), refresh: () => new Promise<SessionBody>((resolve) => (answerRefresh = resolve)) },
      wipeHistory: () => new Promise<void>((resolve, reject) => (endWipe = () => (broken ? reject(new Error('disk')) : resolve()))),
    });
    const seen: string[] = [];
    service.subscribe(() => seen.push(`${service.getState().status}:${service.getState().accountId}`));
    const restoring = service.restore();
    const signingIn = failure(signIn(service));
    for (let i = 0; i < 100 && wipes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));

    answerRefresh(session(9));
    await restoring;

    expect(service.getState().status).toBe('signedOut');
    expect(seen.filter((s) => s.startsWith('signedIn'))).toEqual([]);
    endWipe();
    expect((await signingIn) === undefined).toBe(!broken);
    expect(service.getState().status).toBe(broken ? 'signedOut' : 'signedIn');
  });

  it('never leaves the earlier session beside the new Device, and forgets the earlier Notices, when a sign-in is cut short', async () => {
    const inner = memorySecrets({ ...PRIMARY, notices: JSON.stringify({ items: [NOTICE], dismissed: [] }) });
    const atWipe: Array<Record<string, string>> = [];
    const { service } = setup({
      secrets: { ...inner, set: async (key, value) => {
        await inner.set(key, value);
        if (key === 'device') atWipe.push(inner.dump());
      } },
      api: { ...answer('acc-new'), refresh: async () => Promise.reject(new ApiError('NETWORK', 0)) },
      wipeHistory: async () => Promise.reject(new Error('disk')),
    });
    await service.restore();

    expect(await failure(signIn(service))).toBeDefined();

    expect(atWipe).toHaveLength(1);
    expect(atWipe[0]![SECRET_KEYS.refreshToken]).toBeUndefined();
    const next = setup({ secrets: inner });
    await next.service.restore();
    expect(next.service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-new', notices: [] });
  });

  it('never leaves the earlier session beside a new Device of the same Account either', async () => {
    const inner = memorySecrets(PRIMARY);
    const besideDevice: Array<string | undefined> = [];
    const { service } = setup({
      secrets: { ...inner, set: async (key, value) => {
        await inner.set(key, value);
        if (key === 'device') besideDevice.push(inner.dump()[SECRET_KEYS.refreshToken]);
      } },
      api: { ...answer('acc-old'), refresh: async () => Promise.reject(new ApiError('NETWORK', 0)) },
    });
    await service.restore();

    await signIn(service);

    expect(besideDevice).toEqual([undefined]);
  });

  it('is not shown by a start that begins while a sign-in is being stored', async () => {
    const inner = memorySecrets(PRIMARY);
    const seen: string[] = [];
    let begin: (() => void) | undefined;
    let online = false;
    const { service } = setup({
      secrets: { ...inner, get: async (key) => {
        if (key === 'history-owner') begin?.();
        return inner.get(key);
      } },
      api: { ...answer('acc-new'), refresh: async () => (online ? session(9) : Promise.reject(new ApiError('NETWORK', 0))) },
      wipeHistory: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error('disk');
      },
    });
    await service.restore();
    online = true;
    begin = () => {
      begin = undefined;
      void service.restore();
    };
    service.subscribe(() => seen.push(service.getState().status));

    expect(await failure(signIn(service))).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(seen).not.toContain('signedIn');
  });

  it('keeps the Device a sign-in stored while a pending wipe from the start was still running', async () => {
    const inner = memorySecrets({ 'wipe-pending': '1' });
    let endWipe: () => void = () => undefined;
    const { service, wipes } = setup({
      secrets: { ...inner, set: async (key, value) => {
        await inner.set(key, value);
        if (key !== 'device') return;
        endWipe();
        await new Promise((resolve) => setTimeout(resolve, 20));
      } },
      api: answer('acc-new'),
      wipeHistory: () => new Promise<void>((resolve) => (endWipe = resolve)),
    });
    const restoring = service.restore();
    for (let i = 0; i < 100 && wipes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const signingIn = signIn(service);
    await restoring;
    for (let i = 0; i < 100 && wipes.length === 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
    endWipe();
    await signingIn;

    expect(service.getState()).toMatchObject({ status: 'signedIn', accountId: 'acc-new' });
    expect(inner.dump()['device']).toBeDefined();
  });

  it('is not wiped under a new sign-in: that one waits for a wipe already running', async () => {
    let finish: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (finish = resolve));
    const { service, secrets, wipes } = setup({ ...NO_NOTICE, secrets: LINKED, api: answer('acc-old'), wipeHistory: () => running });
    const restoring = service.restore();
    for (let i = 0; i < 100 && wipes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(wipes).toHaveLength(1);

    const signingIn = signIn(service);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(service.getState().status).not.toBe('signedIn');
    finish();
    await Promise.all([restoring, signingIn]);

    expect(service.getState()).toMatchObject({ status: 'signedIn', deviceId: 'dev-new' });
    expect(JSON.parse(secrets.dump()['device']!)).toMatchObject({ deviceId: 'dev-new' });
    expect(secrets.dump()[SECRET_KEYS.refreshToken]).toBe('refresh-1');
  });
});
