import type { MlsStateStore, SecretStore } from './secret-store';

export interface WebDeps {
  indexedDB?: IDBFactory;
  crypto?: Crypto;
}

const DB_NAME = 'wisetalk-secure';
const KEYS = 'keys';
const SECRETS = 'secrets';
const MLS = 'mls';
const VAULT_KEY = 'vault';
const MLS_RECORD = 'state';
const IV_BYTES = 12;

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });

/**
 * AES-GCM vault. The CryptoKey is generated non-extractable and kept in IndexedDB
 * (structured clone keeps it opaque); records hold only iv + ciphertext. The record
 * location is bound as additional data so a ciphertext cannot be moved to another slot.
 * Limit: script in the page can still ask the browser to decrypt (XSS), per the spec.
 */
class Vault {
  private readonly idb: IDBFactory;
  private readonly subtle: SubtleCrypto;
  private readonly rng: Crypto;
  private db?: Promise<IDBDatabase>;
  private key?: Promise<CryptoKey>;

  constructor(deps: WebDeps) {
    const idb = deps.indexedDB ?? globalThis.indexedDB;
    const c = deps.crypto ?? globalThis.crypto;
    if (!idb || !c?.subtle) throw new Error('client-store: IndexedDB and WebCrypto are required');
    this.idb = idb;
    this.rng = c;
    this.subtle = c.subtle;
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((res, rej) => {
      const req = this.idb.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        for (const s of [KEYS, SECRETS, MLS]) req.result.createObjectStore(s);
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return this.db;
  }

  private async cryptoKey(): Promise<CryptoKey> {
    this.key ??= (async () => {
      const db = await this.open();
      const existing = await wrap<CryptoKey | undefined>(
        db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY),
      );
      if (existing) return existing;
      const fresh = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      // add() fails if another instance won the race; then use theirs.
      const tx = db.transaction(KEYS, 'readwrite');
      tx.objectStore(KEYS).add(fresh, VAULT_KEY).onerror = (e) => e.preventDefault();
      await done(tx);
      return wrap<CryptoKey>(db.transaction(KEYS, 'readonly').objectStore(KEYS).get(VAULT_KEY));
    })();
    return this.key;
  }

  async put(store: string, name: string, plain: Uint8Array): Promise<void> {
    const key = await this.cryptoKey();
    const iv = this.rng.getRandomValues(new Uint8Array(IV_BYTES));
    const additionalData = new TextEncoder().encode(`${store}/${name}`);
    const ct = new Uint8Array(
      await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, new Uint8Array(plain)),
    );
    const db = await this.open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put({ iv, ct } satisfies Sealed, name);
    await done(tx);
  }

  async get(store: string, name: string): Promise<Uint8Array | null> {
    const db = await this.open();
    const sealed = await wrap<Sealed | undefined>(
      db.transaction(store, 'readonly').objectStore(store).get(name),
    );
    if (!sealed) return null;
    const key = await this.cryptoKey();
    const additionalData = new TextEncoder().encode(`${store}/${name}`);
    return new Uint8Array(
      await this.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData }, key, sealed.ct),
    );
  }

  async delete(store: string, name: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(name);
    await done(tx);
  }
}

export function createSecretStore(deps: WebDeps = {}): SecretStore {
  const vault = new Vault(deps);
  return {
    async get(key) {
      const bytes = await vault.get(SECRETS, key);
      return bytes && new TextDecoder().decode(bytes);
    },
    set: (key, value) => vault.put(SECRETS, key, new TextEncoder().encode(value)),
    delete: (key) => vault.delete(SECRETS, key),
  };
}

export function createMlsStateStore(deps: WebDeps = {}): MlsStateStore {
  const vault = new Vault(deps);
  return {
    save: (blob) => vault.put(MLS, MLS_RECORD, blob),
    load: () => vault.get(MLS, MLS_RECORD),
    clear: () => vault.delete(MLS, MLS_RECORD),
  };
}
