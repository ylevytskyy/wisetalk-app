import { ApiError, type AuthApi, type KeysApi, type Notice, type NoticesApi, type SessionBody } from '@wisetalk/client-api';
import type { DeviceKeys } from '@wisetalk/client-crypto';
import { SECRET_KEYS, type MlsStateStore, type SecretStore } from '@wisetalk/client-store';

import { fromBase64, toBase64 } from './base64';
import { PIN_REMINDER_INTERVAL_DAYS, shouldRemindPin, type PinState } from './pin-reminder';
import { registerDevice, topUpKeyPackages, type KeyCrypto } from './register-device';

/** Secret store keys of this feature (the refresh token uses client-store's SECRET_KEYS). */
const DEVICE_KEY = 'device';
const PIN_STATE_KEY = 'pin-state';
const NOTICES_KEY = 'notices';
/** The Account whose history this install holds. Outlives the session, so the next sign-in knows whether the history is its own. */
const HISTORY_OWNER_KEY = 'history-owner';
/** Set while the local history has to go; still there at the next start when the wipe failed or the app was closed. */
const WIPE_KEY = 'wipe-pending';
/** Dismissed Notice ids are remembered so a Notice the server lists again stays gone; the oldest are forgotten past this many. */
const MAX_DISMISSED = 200;
/** Refresh an access token that expires within this many ms before using it. */
const ACCESS_SKEW_MS = 30_000;
/**
 * A token received this recently is used as it is. The server issued it a moment ago, so if the device clock says it already
 * expired, the clock is wrong; spending another refresh token would only rotate the Session for nothing.
 */
const FRESH_MS = 60_000;

export interface AuthState {
  /** `loading` until the first `restore()` settles. */
  status: 'loading' | 'signedOut' | 'signedIn';
  /** The number a code was requested for; held in memory only, so it never reaches a URL or storage. */
  pendingPhone?: string;
  accountId?: string;
  deviceId?: string;
  pinSet: boolean;
  /** True when the PIN reminder interval has passed. Showing the reminder is optional for the person. */
  pinReminderDue: boolean;
  /** Registration attempts on this Account's number that the person has not dismissed, newest first (ADR 0009). */
  notices: Notice[];
}

export interface AuthService {
  getState(): AuthState;
  subscribe(listener: () => void): () => void;
  /** Signs in again from the stored session (native: stored refresh token; web: the cookie). Safe to call many times. */
  restore(): Promise<void>;
  requestCode(phone: string): Promise<void>;
  /** Registers this Device for the number given to `requestCode`. A wrong code or a missing PIN throws ApiError and can be retried. */
  verifyCode(code: string, pin?: string): Promise<void>;
  /** Forgets the pending number and the Device key made for it. */
  cancelSignup(): void;
  /** Sets the Registration Lock PIN of the signed-in Account. */
  setPin(pin: string): Promise<void>;
  /**
   * Checks a PIN typed at the reminder. There is no read-only check for a signed-in Account, so it asks the server to replace the PIN
   * with itself (`currentPin` = `pin`): a right PIN changes nothing, a wrong one is counted like any wrong try.
   */
  confirmPin(pin: string): Promise<void>;
  /** The person skipped the reminder; ask again after the interval. */
  deferPinReminder(): Promise<void>;
  /**
   * Refills this Device's KeyPackage pool to 100 when fewer than 25 remain. Needs a session. Throws when the server can not be
   * reached or refuses; the caller may try again at the next start. Safe to call many times at once.
   */
  topUpKeys(): Promise<void>;
  /** The person has read a Notice; it is not shown again. */
  dismissNotice(id: string): Promise<void>;
  /** Returns a valid Device access JWT, refreshing it first if close to expiry. */
  getAccessToken(): Promise<string>;
  /** Adopts a newly linked Device session (M9 QR linking), persists keys, publishes KeyPackages, and enters signedIn state. */
  adoptLinkedSession(input: { accountId: string; deviceId: string; session: SessionBody; keys: DeviceKeys }): Promise<void>;
  /** Clears all local auth secrets, MLS state, and in-memory tokens (M9 logout / revocation wipe), entering signedOut state. */
  clearSession(): Promise<void>;
}

export interface AuthServiceDeps {
  api: AuthApi;
  keys: KeysApi;
  notices: NoticesApi;
  /** Makes and signs the KeyPackages a Device publishes. */
  crypto: KeyCrypto;
  secrets: SecretStore;
  mlsState: MlsStateStore;
  /** Removes every message and media file kept on this install; rejects when it could not. */
  wipeHistory: () => Promise<void>;
  generateDevice: () => Promise<DeviceKeys>;
  deviceName: string;
  /** Web keeps its refresh token in a cookie, so nothing is stored for it. */
  clientType: 'web' | 'native';
  now?: () => number;
  pinReminderIntervalDays?: number;
}

/** Notices kept on this install: the ones not yet dismissed, and the ids that were. */
interface NoticeRecord {
  items: Notice[];
  dismissed: string[];
}

interface DeviceRecord {
  accountId: string;
  deviceId: string;
  /** Raw Ed25519 public key, standard base64. */
  publicKey: string;
  /** Raw Ed25519 secret seed, standard base64: only ever held in the SecretStore. */
  secretKey: string;
  /** A Linked Device (ADR 0015); absent on the Primary Device. */
  linked?: true;
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { api, secrets } = deps;
  const now = deps.now ?? Date.now;
  const intervalDays = deps.pinReminderIntervalDays ?? PIN_REMINDER_INTERVAL_DAYS;
  const listeners = new Set<() => void>();

  let state: AuthState = { status: 'loading', pinSet: false, pinReminderDue: false, notices: [] };
  let access: { token: string; expiresAtMs: number; receivedAtMs: number } | undefined;
  let pendingKeys: DeviceKeys | undefined;
  let pinState: PinState | undefined;
  let restoring: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let toppingUp: Promise<void> | undefined;
  let noticeRecord: NoticeRecord | undefined;
  let wiping: Promise<void> | undefined;
  /** The local clean-up after a refused session. A sign-in waits for it, or it could remove what the sign-in stores. */
  let dropping: Promise<void> | undefined;
  /** Above zero while a sign-in stores its Device. */
  let storing = 0;
  /** Bumped when signup stores a new session. A refresh that began under an older one must not touch what signup wrote. */
  let sessionGeneration = 0;

  function update(patch: Partial<AuthState>): void {
    state = { ...state, ...patch, pinSet: pinState !== undefined, pinReminderDue: shouldRemindPin(pinState, now(), intervalDays) };
    for (const listener of [...listeners]) listener();
  }

  async function readJson<T>(key: string): Promise<T | undefined> {
    const raw = await secrets.get(key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  async function writePinState(next: PinState): Promise<void> {
    await secrets.set(PIN_STATE_KEY, JSON.stringify(next));
    pinState = next;
  }

  async function loadNoticeRecord(): Promise<NoticeRecord> {
    noticeRecord ??= (await readJson<NoticeRecord>(NOTICES_KEY)) ?? { items: [], dismissed: [] };
    return noticeRecord;
  }

  /** Merges Notices from the server into the kept ones (dropping dismissed ones), stores them and shows them. */
  async function rememberNotices(found: Notice[]): Promise<void> {
    const record = await loadNoticeRecord();
    const byId = new Map([...record.items, ...found].filter((n) => !record.dismissed.includes(n.id)).map((n) => [n.id, n]));
    const items = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
    noticeRecord = { ...record, items };
    await secrets.set(NOTICES_KEY, JSON.stringify(noticeRecord));
    update({ notices: items });
  }

  /**
   * A refresh token the server refused may belong to a Device a re-registration revoked. Present it once to read the Notice that
   * says so (ADR 0009). Native holds the token; web's cookie carries it, and a web install is worth asking for only if it had a Device.
   * `read`: the server answers only a Device that a completed re-registration revoked. `refused`: the token is dead for another
   * reason, which the server does not tell. `unreachable`: ask again at the next start.
   */
  async function readFinalNotices(token: string | null, hadDevice: boolean): Promise<'read' | 'refused' | 'unreachable'> {
    if (deps.clientType === 'web' ? !hadDevice : token === null) return 'refused';
    let found: Notice[];
    try {
      found = await deps.notices.readFinal(token ?? undefined);
    } catch (err) {
      return err instanceof ApiError && err.code === 'INVALID_REFRESH' ? 'refused' : 'unreachable';
    }
    // The answer comes once; a failing write must not hide what it says about the Device.
    await rememberNotices(found).catch(() => undefined);
    return 'read';
  }

  /** Removes the local history and the MLS state. The marker is set first, so an interrupted wipe is finished at the next start. */
  function wipe(): Promise<void> {
    wiping ??= (async () => {
      try {
        await secrets.set(WIPE_KEY, '1');
        await secrets.delete(HISTORY_OWNER_KEY);
        await deps.mlsState.clear?.();
        await deps.wipeHistory();
        await secrets.delete(WIPE_KEY);
      } finally {
        wiping = undefined;
      }
    })();
    return wiping;
  }

  /**
   * Forgets the Device of a refused session, and its history when the Device was revoked. The server gives every refusal the same
   * answer (ADR 0009), so that is known only for a Primary Device that could read its final Notices. A Linked Device is wiped on
   * any refusal: it can not come back without being linked again, and then gets recent history from the Primary Device. The
   * history of a Primary Device whose session just ran out has no other copy, so it waits for the same Account to sign in.
   */
  async function dropDevice(device: DeviceRecord | undefined, revoked: boolean): Promise<void> {
    if (revoked) {
      await secrets.set(WIPE_KEY, '1');
      // Off the signed-in screens first: their engines would write to the stores again.
      if (state.status === 'signedIn') update({ status: 'signedOut', accountId: undefined, deviceId: undefined });
    } else if (device !== undefined) {
      await secrets.set(HISTORY_OWNER_KEY, device.accountId);
    }
    await secrets.delete(SECRET_KEYS.refreshToken);
    await secrets.delete(DEVICE_KEY);
    if (revoked) await wipe().catch(() => undefined);
  }

  /**
   * Stores a new session's Device. History that is not known to be this Account's own is wiped first; rejects when that fails.
   * The server already holds the Device and web its cookie, so the Device is stored before the wipe: a wipe that fails or is cut
   * short is tried again at the next start, which signs in only once it is done.
   */
  async function storeDevice(record: DeviceRecord, refreshToken: string | undefined): Promise<void> {
    storing += 1;
    try {
      await dropping?.catch(() => undefined);
      const owner = (await secrets.get(HISTORY_OWNER_KEY)) ?? (await readJson<DeviceRecord>(DEVICE_KEY))?.accountId;
      const foreign = owner !== record.accountId || (await secrets.get(WIPE_KEY)) !== null;
      if (foreign) await secrets.set(WIPE_KEY, '1');
      // First: an earlier session must never be found beside the new Device.
      await secrets.delete(SECRET_KEYS.refreshToken);
      await secrets.set(DEVICE_KEY, JSON.stringify(record));
      if (refreshToken !== undefined) await secrets.set(SECRET_KEYS.refreshToken, refreshToken);
      if (foreign) await wipe();
      await secrets.set(HISTORY_OWNER_KEY, record.accountId);
    } finally {
      storing -= 1;
    }
  }

  function takeSession(session: SessionBody): void {
    access = { token: session.accessToken, expiresAtMs: session.accessExpiresAt * 1000, receivedAtMs: now() };
  }

  /**
   * Spends the refresh token (once at a time) and stores the next one. Drops the session when the server refuses the token.
   * If signup stored a new session while this call was in flight, the call was made with a token that is no longer current:
   * its answer, success or refusal, is ignored so it cannot overwrite or delete the new session and Device.
   */
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      const generation = sessionGeneration;
      let token: string | null | undefined;
      try {
        token = deps.clientType === 'web' ? undefined : await secrets.get(SECRET_KEYS.refreshToken);
        if (deps.clientType === 'native' && token === null) throw new ApiError('INVALID_REFRESH', 401);
        const session = await api.refresh(token ?? undefined);
        if (generation !== sessionGeneration) return;
        takeSession(session);
        if (session.refreshToken !== undefined) await secrets.set(SECRET_KEYS.refreshToken, session.refreshToken);
      } catch (err) {
        if (generation !== sessionGeneration) throw err;
        if (err instanceof ApiError && err.code === 'INVALID_REFRESH') {
          access = undefined;
          // Once: after the final read the token and the dead Device are dropped, so the next start asks for nothing.
          const device = await readJson<DeviceRecord>(DEVICE_KEY);
          const final = await readFinalNotices(token ?? null, device !== undefined);
          const revoked = final === 'read' || device?.linked === true;
          if (generation === sessionGeneration && (revoked || final === 'refused')) {
            dropping = dropDevice(device, revoked).finally(() => {
              dropping = undefined;
            });
            await dropping;
          }
        }
        throw err;
      } finally {
        refreshing = undefined;
      }
    })();
    return refreshing;
  }

  async function accessToken(): Promise<string> {
    if (access === undefined) throw new ApiError('UNAUTHENTICATED', 401);
    if (access.expiresAtMs - ACCESS_SKEW_MS <= now() && now() - access.receivedAtMs >= FRESH_MS) {
      await refresh();
      if (access === undefined) throw new ApiError('UNAUTHENTICATED', 401);
    }
    return access.token;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    restore() {
      restoring ??= (async () => {
        const generation = sessionGeneration;
        // A sign-in took over while this start was under way: the Device stored now is its own, and only it says when it is done.
        const overtaken = () => {
          if (generation === sessionGeneration && storing === 0) return false;
          if (state.status === 'loading') update({ status: 'signedOut' });
          return true;
        };
        pinState = await readJson<PinState>(PIN_STATE_KEY);
        // Notices kept from an earlier start (a final read cannot be repeated) show at once, signed in or not.
        update({ notices: (await loadNoticeRecord()).items });
        try {
          // Nobody is signed in over a history that has to go: when it can not be wiped, the next call tries again.
          if ((await secrets.get(WIPE_KEY)) !== null) await wipe();
          if (overtaken()) return;
          await refresh();
          if (overtaken()) return;
          const device = await readJson<DeviceRecord>(DEVICE_KEY);
          if (device !== undefined) {
            try {
              const saved = await deps.mlsState.load();
              if (saved !== null && generation === sessionGeneration) {
                await deps.crypto.restoreDeviceState(
                  { publicKey: fromBase64(device.publicKey), secretKey: fromBase64(device.secretKey) },
                  saved,
                );
              }
            } catch {
              // Best-effort hydrate: leave the person signed in; topUpKeys will try again when needed.
            }
          }
          if (overtaken()) return;
          if (state.status !== 'signedIn') update({ status: 'signedIn', accountId: device?.accountId, deviceId: device?.deviceId });
        } catch (err) {
          // Refused or unreachable: the person signs in again. A refused token was already dropped by refresh().
          if (state.status === 'loading') update({ status: 'signedOut' });
          // A refusal is final for this run; any other failure (offline, server down) may pass, so the next call asks again.
          if (!(err instanceof ApiError && err.code === 'INVALID_REFRESH')) restoring = undefined;
          return;
        }
        try {
          await rememberNotices(await deps.notices.list(await accessToken()));
        } catch {
          // Notices are news, not a gate: a failed list leaves the person signed in, and the next start asks again.
        }
      })();
      return restoring;
    },

    async requestCode(phone) {
      await api.requestCode(phone);
      update({ pendingPhone: phone });
    },

    async verifyCode(code, pin) {
      const phone = state.pendingPhone;
      if (phone === undefined) throw new ApiError('INVALID_PHONE', 400);
      pendingKeys ??= await deps.generateDevice();
      const keys = pendingKeys;
      const { accountId, deviceId, session } = await api.verify({
        phone,
        code,
        deviceName: deps.deviceName,
        identityPublicKey: keys.publicKey,
        ...(pin === undefined ? {} : { pin }),
      });
      sessionGeneration += 1;
      try {
        // Notices kept from an earlier Device (maybe another Account's) are about that one, not this Device: forget them. Best effort:
        // the server already holds this Device, so a failing write must not leave it without the token stored below.
        noticeRecord = { items: [], dismissed: (await loadNoticeRecord()).dismissed };
        await secrets.set(NOTICES_KEY, JSON.stringify(noticeRecord));
      } catch {
        // Kept Notices of the earlier Device may show again at the next start; that is news, not a gate.
      }
      await storeDevice({ accountId, deviceId, publicKey: toBase64(keys.publicKey), secretKey: toBase64(keys.secretKey) }, session.refreshToken);
      takeSession(session);
      pendingKeys = undefined;
      // The server accepted the PIN, so the Account has one: the person has no PIN to set, and a new `setPin` would be refused.
      if (pin !== undefined) await writePinState({ setAt: now() }).catch(() => undefined);
      try {
        await registerDevice({ api: deps.keys, crypto: deps.crypto, mlsState: deps.mlsState, keys, deviceId, accessToken: session.accessToken });
      } catch {
        // The Device exists and the person is in; `topUpKeys` sees an empty pool at the next start and publishes then.
      }
      update({ status: 'signedIn', pendingPhone: undefined, accountId, deviceId, notices: [] });
    },

    cancelSignup() {
      pendingKeys = undefined;
      update({ pendingPhone: undefined });
    },

    async setPin(pin) {
      await api.setPin(await accessToken(), { pin });
      await writePinState({ setAt: now() });
      update({});
    },

    async confirmPin(pin) {
      await api.setPin(await accessToken(), { pin, currentPin: pin });
      if (pinState !== undefined) await writePinState({ ...pinState, lastPromptAt: now() });
      update({});
    },

    async deferPinReminder() {
      if (pinState !== undefined) await writePinState({ ...pinState, lastPromptAt: now() });
      update({});
    },

    topUpKeys() {
      toppingUp ??= (async () => {
        try {
          const device = await readJson<DeviceRecord>(DEVICE_KEY);
          if (device === undefined) return;
          const keys = { publicKey: fromBase64(device.publicKey), secretKey: fromBase64(device.secretKey) };
          await topUpKeyPackages({ api: deps.keys, crypto: deps.crypto, mlsState: deps.mlsState, keys, deviceId: device.deviceId, accessToken: await accessToken() });
        } finally {
          toppingUp = undefined;
        }
      })();
      return toppingUp;
    },

    async dismissNotice(id) {
      const record = await loadNoticeRecord();
      noticeRecord = { items: record.items.filter((n) => n.id !== id), dismissed: [...record.dismissed.filter((d) => d !== id), id].slice(-MAX_DISMISSED) };
      await secrets.set(NOTICES_KEY, JSON.stringify(noticeRecord));
      update({ notices: noticeRecord.items });
    },

    getAccessToken: accessToken,

    async adoptLinkedSession({ accountId, deviceId, session, keys }) {
      sessionGeneration += 1;
      await storeDevice(
        { accountId, deviceId, publicKey: toBase64(keys.publicKey), secretKey: toBase64(keys.secretKey), linked: true },
        deps.clientType === 'native' ? session.refreshToken : undefined,
      );
      takeSession(session);
      pendingKeys = undefined;
      try {
        await registerDevice({
          api: deps.keys,
          crypto: deps.crypto,
          mlsState: deps.mlsState,
          keys,
          deviceId,
          accessToken: session.accessToken,
        });
      } catch {
        // KeyPackages can be topped up on next tick/start.
      }
      update({ status: 'signedIn', pendingPhone: undefined, accountId, deviceId, notices: [] });
    },

    async clearSession() {
      sessionGeneration += 1;
      access = undefined;
      pendingKeys = undefined;
      pinState = undefined;
      noticeRecord = undefined;
      await Promise.allSettled([
        secrets.delete(DEVICE_KEY),
        secrets.delete(SECRET_KEYS.refreshToken),
        secrets.delete(PIN_STATE_KEY),
        secrets.delete(NOTICES_KEY),
        secrets.delete(HISTORY_OWNER_KEY),
        deps.mlsState.clear?.(),
      ]);
      update({ status: 'signedOut', pendingPhone: undefined, accountId: undefined, deviceId: undefined, notices: [] });
    },
  };
}
