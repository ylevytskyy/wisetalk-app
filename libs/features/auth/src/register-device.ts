import type { KeysApi } from '@wisetalk/client-api';
import type { DeviceKeys, Envelope, KeyPackage } from '@wisetalk/client-crypto';
import type { MlsStateStore } from '@wisetalk/client-store';

/** One-time KeyPackages a Device keeps published (spec: pool of 100). */
export const POOL_TARGET = 100;
/** The client tops the pool up when fewer than this many remain (spec: below 25). */
export const TOP_UP_BELOW = 25;

/** The part of client-crypto this feature uses; the app passes the real module, tests pass a fake. */
export interface KeyCrypto {
  createKeyPackages(n: number, keys?: DeviceKeys): Promise<KeyPackage[]>;
  createLastResortKeyPackage(keys?: DeviceKeys): Promise<KeyPackage>;
  signPublish(keys: DeviceKeys, deviceId: string, packages: KeyPackage[]): Promise<Envelope>;
  exportDeviceState(): Promise<Uint8Array>;
  restoreDeviceState(keys: DeviceKeys, state: Uint8Array): Promise<void>;
}

interface PublishInput {
  api: KeysApi;
  crypto: KeyCrypto;
  mlsState: MlsStateStore;
  /** The Device's identity key. Used only to make and sign packages; never sent. */
  keys: DeviceKeys;
  deviceId: string;
  accessToken: string;
}

/**
 * Makes `count` one-time packages plus a last-resort one, signs them as one envelope, persists the
 * Device's MLS state (KeyPackage private halves) before publishing so no unrecoverable package ever
 * reaches the server, and publishes the envelope.
 */
async function publish({ api, crypto, mlsState, keys, deviceId, accessToken }: PublishInput, count: number): Promise<void> {
  const oneTime = count === 0 ? [] : await crypto.createKeyPackages(count, keys);
  const lastResort = await crypto.createLastResortKeyPackage(keys);
  const envelope = await crypto.signPublish(keys, deviceId, [...oneTime, lastResort]);
  await mlsState.save(await crypto.exportDeviceState());
  await api.publish(accessToken, envelope);
}

/**
 * After signup: the new Device publishes 100 one-time KeyPackages and 1 last-resort package (`PUT /v1/keys`), signed with its
 * identity key so the server can check them without parsing MLS. Throws what the call throws; the caller decides whether
 * a failed publish ends the signup (it does not: `topUpKeyPackages` retries at the next start).
 */
export async function registerDevice(input: PublishInput): Promise<void> {
  await publish(input, POOL_TARGET);
}

/**
 * Keeps the pool full: asks the server how many one-time packages are left and, when fewer than 25 remain, publishes enough
 * to reach 100 (with a fresh last-resort package, which replaces the old one). A missing last-resort package is replaced
 * even when the pool is healthy. Restores persisted MLS state first so earlier KeyPackage private halves are kept.
 * Resolves to how many one-time packages it published.
 */
export async function topUpKeyPackages(input: PublishInput): Promise<{ published: number }> {
  const { available, hasLastResort } = await input.api.count(input.accessToken);
  const missing = available < TOP_UP_BELOW ? POOL_TARGET - available : 0;
  if (missing === 0 && hasLastResort) return { published: 0 };
  const saved = await input.mlsState.load();
  if (saved !== null) await input.crypto.restoreDeviceState(input.keys, saved);
  await publish(input, missing);
  return { published: missing };
}
