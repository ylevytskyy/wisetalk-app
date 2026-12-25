import { bigserial, check, index, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-notifications owns this schema; no other service reads or writes it. */
export const SCHEMA = 'notifications';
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

/** Per-Device push tokens (APNs VoIP, APNs Alert, FCM). Primary key is (device_id, token_kind). */
export const pushTokens = serviceSchema.table(
  'push_tokens',
  {
    deviceId: text('device_id').notNull(),
    accountId: text('account_id').notNull(),
    platform: text('platform').notNull(),
    tokenKind: text('token_kind').notNull(),
    token: text('token').notNull(),
    bundleId: text('bundle_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.tokenKind] }),
    check('push_tokens_platform_ck', sql`${t.platform} in ('ios', 'android', 'web')`),
    check('push_tokens_kind_ck', sql`${t.tokenKind} in ('apns_voip', 'apns_alert', 'fcm')`),
    index('push_tokens_account_idx').on(t.accountId),
  ],
);

/** Captured VoIP pushes recorded when PUSH_PROVIDER=capture (CI / Compose). */
export const capturedPushes = serviceSchema.table(
  'captured_pushes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deviceId: text('device_id').notNull(),
    tokenKind: text('token_kind').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('captured_pushes_kind_ck', sql`${t.tokenKind} in ('apns_voip', 'apns_alert', 'fcm')`),
    index('captured_pushes_device_idx').on(t.deviceId, t.id),
  ],
);
