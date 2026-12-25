import { SECRET_KEYS } from './secret-keys';
import type { MlsStateStore, SecretStore } from './secret-store';

/** The slice of op-sqlite's `DB` that this module uses. */
export interface EncryptedDb {
  execute(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  close(): void;
  /** Removes the database file from disk. */
  delete(): void;
}
export type OpenDb = (opts: { name: string; encryptionKey: string }) => EncryptedDb | Promise<EncryptedDb>;

/** The slice of expo-secure-store that this module uses. */
export interface SecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export function createSecretStore(deps: { secureStore?: SecureStoreLike } = {}): SecretStore {
  const store = async () => deps.secureStore ?? (await import('expo-secure-store'));
  return {
    get: async (key) => (await store()).getItemAsync(key),
    set: async (key, value) => (await store()).setItemAsync(key, value),
    delete: async (key) => (await store()).deleteItemAsync(key),
  };
}

/**
 * Fails closed: without the SQLCipher build flag op-sqlite would open a plain file and
 * ignore the key. Needs `"op-sqlite": { "sqlcipher": true }` in the app's package.json.
 */
const openWithOpSqlite: OpenDb = async ({ name, encryptionKey }) => {
  const sqlite = await import('@op-engineering/op-sqlite');
  if (!sqlite.isSQLCipher()) {
    throw new Error('client-store: op-sqlite was built without SQLCipher; refusing to store MLS state');
  }
  return sqlite.open({ name, encryptionKey });
};

export interface NativeMlsDeps {
  /** Holds the storage key. Defaults to the expo-secure-store backed store. */
  secrets?: SecretStore;
  openDb?: OpenDb;
  /** Hermes has no WebCrypto by default; the app must polyfill or pass one in. */
  randomBytes?: (n: number) => Uint8Array;
  dbName?: string;
}

const KEY_BYTES = 32;

const defaultRandomBytes = (n: number): Uint8Array => {
  const c = globalThis.crypto;
  if (!c?.getRandomValues) throw new Error('client-store: no secure random source available');
  return c.getRandomValues(new Uint8Array(n));
};

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function createMlsStateStore(deps: NativeMlsDeps = {}): MlsStateStore {
  const secrets = deps.secrets ?? createSecretStore();
  const openDb = deps.openDb ?? openWithOpSqlite;
  const randomBytes = deps.randomBytes ?? defaultRandomBytes;
  const name = deps.dbName ?? 'mls-state.db';

  async function open(): Promise<EncryptedDb> {
    let key = await secrets.get(SECRET_KEYS.storageKey);
    const minted = key === null;
    if (minted) {
      key = toHex(randomBytes(KEY_BYTES));
      await secrets.set(SECRET_KEYS.storageKey, key);
    }
    const db = await openDb({ name, encryptionKey: key! });
    const init = 'CREATE TABLE IF NOT EXISTS mls_state (id INTEGER PRIMARY KEY CHECK (id = 1), blob BLOB NOT NULL)';
    try {
      await db.execute(init);
    } catch (err) {
      if (!minted) {
        db.close();
        throw err;
      }
      // Fresh key, so any existing file was sealed under a key that is gone: unreadable by definition.
      db.delete();
      const fresh = await openDb({ name, encryptionKey: key! });
      await fresh.execute(init);
      return fresh;
    }
    return db;
  }

  return {
    async save(blob) {
      const db = await open();
      try {
        await db.execute('INSERT OR REPLACE INTO mls_state (id, blob) VALUES (1, ?)', [blob]);
      } finally {
        db.close();
      }
    },
    async load() {
      const db = await open();
      try {
        const { rows } = await db.execute('SELECT blob FROM mls_state WHERE id = 1');
        const raw = rows[0]?.blob;
        if (raw == null) return null;
        return raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as ArrayLike<number>);
      } finally {
        db.close();
      }
    },
    async clear() {
      const db = await open();
      try {
        await db.execute('DELETE FROM mls_state WHERE id = 1');
      } finally {
        db.close();
      }
    },
  };
}
