import { bigint, bigserial, check, customType, index, jsonb, pgSchema, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-messaging owns this schema; no other service reads or writes it. */
export const SCHEMA = 'messaging';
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
 * Opaque Conversations tracked only by `conversation_id`, `kind` (`dm` | `group`), and MLS `epoch`.
 * Deliberately no Account-pair table: `svc-messaging` never enforces canonical 1:1 Account pairs.
 */
export const conversations = serviceSchema.table(
  'conversations',
  {
    conversationId: text('conversation_id').primaryKey(),
    kind: text('kind').notNull().default('dm'),
    epoch: bigint('epoch', { mode: 'number' }).notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('conversations_kind_ck', sql`${t.kind} in ('dm', 'group')`)],
);

/** Member Devices participating in a Conversation. `account_id` is stored only to answer `ListConversationPeers` for presence authorization. */
export const conversationMembers = serviceSchema.table(
  'conversation_members',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.conversationId, { onDelete: 'cascade' }),
    deviceId: text('device_id').notNull(),
    accountId: text('account_id').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'conversation_members_pk', columns: [t.conversationId, t.deviceId] }),
    index('conversation_members_account_idx').on(t.accountId),
    index('conversation_members_device_idx').on(t.deviceId),
  ],
);

/**
 * Store-and-forward per-Device Mailbox. Rows are hard-deleted immediately on Device ack and expire after 30 days.
 * Payloads are opaque MLS ciphertext bytes — never inspected or logged by the server.
 */
export const mailbox = serviceSchema.table(
  'mailbox',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    deviceId: text('device_id').notNull(),
    envelopeId: text('envelope_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    senderDeviceId: text('sender_device_id').notNull(),
    kind: text('kind').notNull(),
    payload: bytea('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    unique('mailbox_device_envelope_uq').on(t.deviceId, t.envelopeId),
    check('mailbox_kind_ck', sql`${t.kind} in ('application', 'commit', 'welcome')`),
    index('mailbox_device_seq_idx').on(t.deviceId, t.seq),
    index('mailbox_device_expires_idx').on(t.deviceId, t.expiresAt),
    index('mailbox_expires_at_idx').on(t.expiresAt),
  ],
);

/**
 * Lightweight replay-guard tombstones (no payload/ciphertext) so a duplicate `envelope_id` cannot be
 * re-injected even after the original Mailbox row was hard-deleted on ack. Cleaned up after 30 days.
 */
export const envelopeDedup = serviceSchema.table(
  'envelope_dedup',
  {
    deviceId: text('device_id').notNull(),
    envelopeId: text('envelope_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'envelope_dedup_pk', columns: [t.deviceId, t.envelopeId] }),
    index('envelope_dedup_expires_at_idx').on(t.expiresAt),
  ],
);

/**
 * Accepted commits, so that a repeated request gets its first result. `request_digest` is opaque and
 * comes from the caller; no payload is kept. Cleaned up after 30 days.
 */
export const acceptedCommits = serviceSchema.table(
  'accepted_commits',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.conversationId, { onDelete: 'cascade' }),
    senderDeviceId: text('sender_device_id').notNull(),
    envelopeId: text('envelope_id').notNull(),
    requestDigest: bytea('request_digest').notNull(),
    resultEpoch: bigint('result_epoch', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'accepted_commits_pk', columns: [t.conversationId, t.senderDeviceId, t.envelopeId] }),
    index('accepted_commits_expires_at_idx').on(t.expiresAt),
  ],
);
