import { bigint, bigserial, check, index, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-media owns this schema; no other service reads or writes it. */
export const SCHEMA = 'media';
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

/**
 * Encrypted Media Blob metadata.
 * Deliberately zero MIME type, filename, dimensions, or plaintext metadata columns:
 * all attachment metadata travels strictly inside the E2EE MLS message payload.
 */
export const mediaBlobs = serviceSchema.table(
  'media_blobs',
  {
    blobId: uuid('blob_id').primaryKey(),
    conversationId: text('conversation_id').notNull(),
    ownerAccountId: text('owner_account_id').notNull(),
    ownerDeviceId: text('owner_device_id').notNull(),
    s3Key: text('s3_key').notNull(),
    mediaClass: text('media_class').notNull(),
    uploadMode: text('upload_mode').notNull(),
    uploadState: text('upload_state').notNull(),
    declaredSizeBytes: bigint('declared_size_bytes', { mode: 'number' }).notNull(),
    actualSizeBytes: bigint('actual_size_bytes', { mode: 'number' }),
    s3UploadId: text('s3_upload_id'),
    partSizeBytes: integer('part_size_bytes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    check('media_blobs_class_ck', sql`${t.mediaClass} in ('small', 'large')`),
    check('media_blobs_mode_ck', sql`${t.uploadMode} in ('single', 'multipart')`),
    check('media_blobs_state_ck', sql`${t.uploadState} in ('uploading', 'ready', 'aborted', 'failed')`),
    index('media_blobs_expires_at_idx').on(t.expiresAt),
    index('media_blobs_conversation_idx').on(t.conversationId),
  ],
);

/** Short-lived (15 min TTL) E2EE history-transfer blobs between own devices (ADR 0015). Deleted immediately on ack. */
export const transferBlobs = serviceSchema.table(
  'transfer_blobs',
  {
    transferId: uuid('transfer_id').primaryKey(),
    accountId: text('account_id').notNull(),
    ownerDeviceId: text('owner_device_id').notNull(),
    targetDeviceId: text('target_device_id').notNull(),
    s3Key: text('s3_key').notNull(),
    ciphertextSizeBytes: bigint('ciphertext_size_bytes', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('transfer_blobs_expires_at_idx').on(t.expiresAt)],
);
