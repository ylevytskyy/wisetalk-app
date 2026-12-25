/**
 * Platform files are picked by the bundler (`secret-store.native.ts`, `secret-store.web.ts`); this file holds the shared
 * contract and the fallback used where neither applies. Values that every platform needs live in `secret-keys.ts`: a platform
 * file can not import a value from `./secret-store`, because there that name resolves to the platform file itself.
 */
export { SECRET_KEYS } from './secret-keys';

export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface MlsStateStore {
  save(blob: Uint8Array): Promise<void>;
  load(): Promise<Uint8Array | null>;
  clear?(): Promise<void>;
}

const unsupported = (): never => {
  throw new Error('client-store: no platform implementation (expected .native or .web)');
};

export function createSecretStore(): SecretStore {
  return unsupported();
}

export function createMlsStateStore(): MlsStateStore {
  return unsupported();
}
