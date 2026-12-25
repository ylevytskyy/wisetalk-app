import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { EncryptedDb } from '../secret-store.native';

// The package's typings do not resolve under moduleResolution=bundler; describe only what is used.
interface Stmt {
  reader: boolean;
  all(...p: unknown[]): unknown[];
  run(...p: unknown[]): unknown;
}
interface Db {
  pragma(s: string): unknown;
  prepare(sql: string): Stmt;
  close(): void;
}
const Database = createRequire(import.meta.url)('better-sqlite3-multiple-ciphers') as new (file: string) => Db;

/**
 * Test double for op-sqlite's `open`, backed by a real SQLCipher-format engine
 * (better-sqlite3-multiple-ciphers, cipher=sqlcipher) so the file on disk is genuinely
 * encrypted or not. Mirrors op-sqlite: `encryptionKey` is the SQLCipher passphrase;
 * without it the file is plain SQLite.
 */
export function nodeOpenDb(
  dir: string,
  opened: Array<{ name: string; encryptionKey?: string }> = [],
): (opts: { name: string; encryptionKey?: string }) => EncryptedDb {
  return ({ name, encryptionKey }: { name: string; encryptionKey?: string }) => {
    opened.push({ name, encryptionKey });
    const db = new Database(`${dir}/${name}`);
    if (encryptionKey) {
      db.pragma("cipher='sqlcipher'");
      db.pragma(`key='${encryptionKey.replaceAll("'", "''")}'`);
    }
    const handle: EncryptedDb = {
      async execute(sql, params = []) {
        const stmt = db.prepare(sql);
        const bound = params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : p));
        if (stmt.reader) return { rows: stmt.all(...bound) as Array<Record<string, unknown>> };
        stmt.run(...bound);
        return { rows: [] };
      },
      close: () => void db.close(),
      delete: () => {
        db.close();
        rmSync(`${dir}/${name}`, { force: true });
      },
    };
    return handle;
  };
}
