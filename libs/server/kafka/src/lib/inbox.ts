import type pg from 'pg';
import { quoteIdent } from '@wisetalk/server-kernel';

/**
 * Idempotent-consumer helper. In one transaction: record `messageId` in `<schema>.inbox`
 * (`INSERT … ON CONFLICT DO NOTHING`, unique on message_id) and, only if the row is new, run
 * `effect` on the same transaction. A repeat delivery changes nothing and returns false; a failing
 * effect rolls the inbox row back too, so a redelivery can apply it. Keyed on message_id, never on
 * the Kafka offset.
 */
export async function applyOnce(
  pool: pg.Pool,
  schema: string,
  messageId: string,
  effect: (tx: pg.PoolClient) => Promise<void>,
): Promise<boolean> {
  const inbox = `${quoteIdent('schema', schema)}."inbox"`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(`INSERT INTO ${inbox} (message_id) VALUES ($1) ON CONFLICT DO NOTHING`, [messageId]);
    const isNew = inserted.rowCount === 1;
    if (isNew) await effect(client);
    await client.query('COMMIT');
    return isNew;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
