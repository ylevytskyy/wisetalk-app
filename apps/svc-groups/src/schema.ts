import { bigint, bigserial, check, customType, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-groups owns this schema; no other service reads or writes it. */
export const SCHEMA = 'groups';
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
 * Opaque Group state (ADR 0013). Stores only conversation_id, opaque AEAD encrypted_metadata,
 * monotonic meta_version, current_epoch, and latest MLS GroupInfo — never plaintext titles or avatars.
 */
export const groups = serviceSchema.table('groups', {
  conversationId: text('conversation_id').primaryKey(),
  encryptedMetadata: bytea('encrypted_metadata').notNull(),
  metaVersion: integer('meta_version').notNull().default(1),
  currentEpoch: bigint('current_epoch', { mode: 'number' }).notNull().default(0),
  groupInfo: bytea('group_info').notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Group membership and role authority (`ADMIN` | `MEMBER`). */
export const members = serviceSchema.table(
  'members',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => groups.conversationId, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    role: text('role').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: 'members_pk', columns: [t.conversationId, t.accountId] }),
    check('members_role_ck', sql`${t.role} in ('ADMIN', 'MEMBER')`),
    index('members_account_active_idx').on(t.accountId).where(sql`removed_at is null`),
    index('members_conv_active_idx').on(t.conversationId, t.joinedAt).where(sql`removed_at is null`),
  ],
);

/** Revocable Group Invite Links backed by MLS External Commits; stores only SHA-256 token_hash. */
export const invites = serviceSchema.table(
  'invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => groups.conversationId, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    createdByAccountId: text('created_by_account_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    useCount: integer('use_count').notNull().default(0),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('invites_conv_active_idx').on(t.conversationId).where(sql`revoked_at is null`)],
);

/**
 * Uses of an invite link taken by joins that svc-messaging has not answered yet. They are already counted in
 * `use_count`; the row lets a join that did not happen give its use back.
 */
export const inviteReservations = serviceSchema.table(
  'invite_reservations',
  {
    inviteId: uuid('invite_id')
      .notNull()
      .references(() => invites.id, { onDelete: 'cascade' }),
    requestDigest: bytea('request_digest').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ name: 'invite_reservations_pk', columns: [t.inviteId, t.requestDigest] })],
);

/**
 * Recorded commits, to prevent split-brain retries across svc-messaging. The digest of the whole request is part
 * of the key, because every member of a group sees the envelope ids of its commits and could use one again.
 */
export const commitIdempotency = serviceSchema.table(
  'commit_idempotency',
  {
    envelopeId: text('envelope_id').notNull(),
    requestDigest: bytea('request_digest').notNull().default(sql`''`),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => groups.conversationId, { onDelete: 'cascade' }),
    resultEpoch: bigint('result_epoch', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'commit_idempotency_pk', columns: [t.envelopeId, t.requestDigest] })],
);
