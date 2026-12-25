import { Logger } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import pg from 'pg';

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;

/** Validates and double-quotes a schema/role/table identifier for use in DDL (identifiers cannot be bound as parameters). */
export function quoteIdent(kind: string, value: string): string {
  if (!IDENT.test(value)) throw new Error(`Invalid ${kind} identifier`);
  return `"${value}"`;
}

export interface ServiceDb<S extends Record<string, unknown> = Record<string, never>> {
  pool: pg.Pool;
  db: NodePgDatabase<S>;
}

/** Upper bound on waiting for sockets to close after `end()`; a client that never connected emits no 'remove'. */
const CLOSE_TIMEOUT_MS = 5_000;

/**
 * A `pg.Pool` whose `end()` resolves only once every client's socket has closed. Stock
 * `pg.Pool.end()` resolves as soon as the Terminate messages are written, so stopping the
 * server right after can still reach a connection with a FATAL 57P01 `terminating connection
 * due to administrator command`, which a pool without an 'error' listener turns into an
 * uncaught exception.
 */
export class ClosingPool extends pg.Pool {
  override end(): Promise<void>;
  override end(callback: () => void): void;
  override end(callback?: () => void): Promise<void> | void {
    let remaining = this.totalCount;
    const closed = new Promise<void>((resolve) => {
      if (remaining === 0) return resolve();
      const finish = () => {
        clearTimeout(timer);
        this.off('remove', onRemove);
        resolve();
      };
      const onRemove = () => {
        remaining -= 1;
        if (remaining === 0) finish();
      };
      const timer = setTimeout(finish, CLOSE_TIMEOUT_MS);
      this.on('remove', onRemove);
    });
    const ended = super.end().then(() => closed);
    if (!callback) return ended;
    ended.then(callback, callback);
  }
}

/** Logs a pool 'error' (an idle client dropped by the server) without the message, which may carry host or SQL detail. */
export function logIdleClientError(err: Error & { code?: string }): void {
  new Logger('db').error(`idle client error: ${err.name}${err.code ? ` code=${err.code}` : ''}`);
}

export interface ServiceDbOptions {
  /** Max pg.Pool connections (default: DB_POOL_MAX env or 20). */
  max?: number;
  /** Connection acquisition timeout in ms (default: DB_POOL_CONNECTION_TIMEOUT_MS env or 5000). */
  connectionTimeoutMillis?: number;
}

function positiveIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function createServiceDb<S extends Record<string, unknown> = Record<string, never>>(
  connectionString: string,
  schema?: S,
  options: ServiceDbOptions = {},
): ServiceDb<S> {
  const max = options.max ?? positiveIntEnv(process.env['DB_POOL_MAX'], 20);
  const connectionTimeoutMillis =
    options.connectionTimeoutMillis ?? positiveIntEnv(process.env['DB_POOL_CONNECTION_TIMEOUT_MS'], 5_000);
  const pool = new ClosingPool({ connectionString, max, connectionTimeoutMillis });
  // An idle client dropped by the server emits 'error'; unhandled, it would kill the process.
  pool.on('error', logIdleClientError);
  return { pool, db: drizzle(pool, { schema }) };
}

export interface ServiceSchemaSpec {
  /** Postgres schema the service owns, e.g. `echo`. */
  schema: string;
  /** Login role the service connects as, e.g. `svc_echo`. */
  role: string;
  password: string;
}

/**
 * Admin step, run once per service by an operator (never by the service itself):
 * creates the login role and a schema owned by it. The role gets no privilege on any
 * other schema, so cross-service SQL fails with "permission denied".
 */
export async function provisionServiceSchema(admin: pg.Pool, spec: ServiceSchemaSpec): Promise<void> {
  const schema = quoteIdent('schema', spec.schema);
  const role = quoteIdent('role', spec.role);
  const client = await admin.connect();
  try {
    const password = client.escapeLiteral(spec.password);
    const exists = await client.query('select 1 from pg_roles where rolname = $1', [spec.role]);
    const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
    if (exists.rowCount === 0) {
      await client.query(`CREATE ROLE ${role} ${attrs} PASSWORD ${password}`);
    } else {
      await client.query(`ALTER ROLE ${role} ${attrs} PASSWORD ${password}`);
    }
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema} AUTHORIZATION ${role}`);
    await client.query(`ALTER SCHEMA ${schema} OWNER TO ${role}`);
    await client.query(`ALTER ROLE ${role} SET search_path = ${schema}`);
  } finally {
    client.release();
  }
}

/**
 * Applies drizzle-kit migrations as the service role itself. drizzle's own migrator runs
 * `CREATE SCHEMA IF NOT EXISTS`, which needs CREATE on the database; the service role must
 * not have that, so the journal lives in `<schema>.__migrations` and we apply the files here.
 */
export async function runMigrations(
  pool: pg.Pool,
  options: { migrationsFolder: string; schema: string },
): Promise<void> {
  const schema = quoteIdent('schema', options.schema);
  const migrations = readMigrationFiles({ migrationsFolder: options.migrationsFolder });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`migrate:${options.schema}`]);
    await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.__migrations (hash text PRIMARY KEY, created_at bigint NOT NULL)`);
    const applied = await client.query(`SELECT hash FROM ${schema}.__migrations`);
    const done = new Set(applied.rows.map((r: { hash: string }) => r.hash));
    for (const m of migrations) {
      if (done.has(m.hash)) continue;
      for (const statement of m.sql) await client.query(statement);
      await client.query(`INSERT INTO ${schema}.__migrations (hash, created_at) VALUES ($1, $2)`, [m.hash, m.folderMillis]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
