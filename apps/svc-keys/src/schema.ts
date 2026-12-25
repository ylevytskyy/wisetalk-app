import { bigserial, check, customType, index, jsonb, pgSchema, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-keys owns this schema; no other service reads or writes it. */
export const SCHEMA = 'keys';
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
 * Opaque MLS KeyPackages per Device (the server never parses them). A claimed one-time row stays as a tombstone
 * (`claimed_at`) so a replayed envelope cannot bring a used package back: `(device_id, digest)` is unique. At most one
 * `last_resort` row per Device; a publish replaces it.
 */
export const keyPackages = serviceSchema.table(
  'key_packages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deviceId: text('device_id').notNull(),
    kind: text('kind').notNull(),
    /** SHA-256 of the package, hex. */
    digest: text('digest').notNull(),
    package: bytea('package').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
  },
  (t) => [
    unique('key_packages_device_digest_uq').on(t.deviceId, t.digest),
    check('key_packages_kind_ck', sql`${t.kind} in ('one_time', 'last_resort')`),
    index('key_packages_claim_idx').on(t.deviceId, t.id).where(sql`kind = 'one_time' and claimed_at is null`),
  ],
);
