import { bigserial, check, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-calls owns this schema; no other service reads or writes it. */
export const SCHEMA = 'calls';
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
 * 1:1 and Group E2EE Call records. Stores only opaque IDs and timestamps — zero phone numbers,
 * display names, or media keys (ADR 0012, ADR 0014).
 */
export const calls = serviceSchema.table(
  'calls',
  {
    callId: text('call_id').primaryKey(),
    conversationId: text('conversation_id').notNull(),
    kind: text('kind').notNull().default('dm'),
    callerAccountId: text('caller_account_id').notNull(),
    callerDeviceId: text('caller_device_id').notNull(),
    calleeAccountId: text('callee_account_id'),
    calleeDeviceIds: text('callee_device_ids').array().notNull(),
    acceptedDeviceId: text('accepted_device_id'),
    callType: text('call_type').notNull(),
    mlsEpoch: integer('mls_epoch').notNull(),
    roomName: text('room_name').notNull(),
    state: text('state').notNull(),
    endReason: text('end_reason'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    check('calls_kind_ck', sql`${t.kind} in ('dm', 'group')`),
    check('calls_type_ck', sql`${t.callType} in ('audio', 'video')`),
    check('calls_state_ck', sql`${t.state} in ('RINGING', 'ACTIVE', 'ENDED')`),
    check('calls_end_reason_ck', sql`${t.endReason} is null or ${t.endReason} in ('completed', 'declined', 'cancelled', 'missed')`),
    check('calls_mls_epoch_ck', sql`${t.mlsEpoch} >= 0`),
    index('calls_ringing_expires_idx').on(t.expiresAt).where(sql`state = 'RINGING'`),
    index('calls_conversation_idx').on(t.conversationId),
    uniqueIndex('calls_one_active_group_call_idx')
      .on(t.conversationId)
      .where(sql`kind = 'group' and state = 'ACTIVE'`),
  ],
);

/** Active and historical per-Device participants in Group Calls (ADR 0014). */
export const callParticipants = serviceSchema.table(
  'call_participants',
  {
    callId: text('call_id')
      .notNull()
      .references(() => calls.callId, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    deviceId: text('device_id').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull(),
    leftAt: timestamp('left_at', { withTimezone: true }),
    leaveReason: text('leave_reason'),
  },
  (t) => [
    primaryKey({ columns: [t.callId, t.deviceId] }),
    index('call_participants_active_idx').on(t.callId).where(sql`left_at is null`),
    index('call_participants_heartbeat_idx').on(t.lastHeartbeatAt).where(sql`left_at is null`),
  ],
);
