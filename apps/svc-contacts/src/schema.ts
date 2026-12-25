import { bigserial, check, customType, index, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-contacts owns this schema; no other service reads or writes it. */
export const SCHEMA = 'contacts';
export const serviceSchema = pgSchema(SCHEMA);

/** Transactional outbox: rows are written in the business transaction and published by the relay. */
export const outbox = serviceSchema.table(
  'outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Stable event id; consumers dedupe on it. */
    messageId: uuid('message_id').notNull().unique().defaultRandom(),
    topic: text('topic').notNull(),
    key: text('key').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** W3C trace context of the request that wrote the row; the relay continues that trace (it selects this column unconditionally). */
    traceparent: text('traceparent'),
  },
  (t) => [index('outbox_pending_idx').on(t.id).where(sql`published_at is null`)],
);

/** Message ids the consumer has applied (idempotent consumer, see applyOnce in @wisetalk/server-kafka). */
export const inbox = serviceSchema.table('inbox', {
  messageId: uuid('message_id').primaryKey(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/**
 * Privacy-preserving contact discovery directory (ADR 0010).
 * Stores ONLY the OPRF-evaluated 64-byte token, its 2-byte (4-char lowercase hex) prefix bucket,
 * and the Account ID. Plaintext phone numbers are NEVER stored here.
 */
export const directory = serviceSchema.table(
  'directory',
  {
    accountId: text('account_id').primaryKey(),
    /** First 2 bytes of `token`, encoded as 4 lowercase hex characters. */
    tokenPrefix: text('token_prefix').notNull(),
    /** Full 64-byte RFC 9497 ristretto255-SHA512 OPRF output. */
    token: bytea('token').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('directory_token_prefix_idx').on(t.tokenPrefix),
    check('directory_token_len_ck', sql`octet_length(${t.token}) = 64`),
    check('directory_prefix_len_ck', sql`char_length(${t.tokenPrefix}) = 4`),
  ],
);
