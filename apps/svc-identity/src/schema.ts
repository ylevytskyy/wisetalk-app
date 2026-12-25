import { bigserial, check, customType, index, integer, jsonb, pgSchema, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** svc-identity owns this schema; no other service reads or writes it. */
export const SCHEMA = 'identity';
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
 * One-time sign-in codes. Neither the number nor the code is stored in clear: `phone_hash` is HMAC(number) and
 * `code_hash` is HMAC(number hash, code), both under OTP_HMAC_KEY. A code is valid until `expires_at` and until
 * `consumed_at` is set (single use); `attempts` counts wrong entries (S3a).
 */
export const codes = serviceSchema.table(
  'codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneHash: text('phone_hash').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('codes_phone_idx').on(t.phoneHash)],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/** Devices an Account may hold: 1 Primary (slot 0) plus 4 Linked (slots 1-4). */
export const MAX_DEVICES = 5;

/** A person. The phone number is stored only as `phone_hash` = HMAC(number) under OTP_HMAC_KEY. */
export const accounts = serviceSchema.table('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  phoneHash: text('phone_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One installation holding its own Ed25519 identity key. `slot` is the cap: the check allows 0-4 and the partial unique
 * index allows each slot once per Account among Devices that are not revoked, so no Account holds more than 5 live Devices
 * and slot 0 (the Primary) is live at most once. A revoked Device keeps its row (and its slot number) as history, which
 * lets re-registration (ADR 0009) give the new Primary slot 0.
 */
export const devices = serviceSchema.table(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    slot: smallint('slot').notNull(),
    name: text('name').notNull(),
    /** Raw 32-byte Ed25519 public key (RFC 8032). */
    identityPublicKey: bytea('identity_public_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set by RevokeDevice; a revoked Device never gets another refresh token. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('devices_account_slot_uq').on(t.accountId, t.slot).where(sql`revoked_at is null`),
    check('devices_slot_ck', sql`${t.slot} between 0 and ${sql.raw(String(MAX_DEVICES - 1))}`),
    check('devices_key_len_ck', sql`octet_length(${t.identityPublicKey}) = 32`),
  ],
);

/**
 * Opaque rotating refresh tokens (ADR 0008), bound to one Device. Only `token_hash` = SHA-256 of the token (256 random
 * bits, so a plain hash suffices) is stored. A token is spent by setting `rotated_at`; presenting a spent token again is
 * theft and revokes every token of the Device (`revoked_at`).
 */
export const refreshTokens = serviceSchema.table(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('refresh_tokens_device_idx').on(t.deviceId)],
);

/**
 * Registration Lock (M3 S5): one row per Account that set a PIN. `pin_hash` is the Argon2id PHC string (own random salt,
 * parameters inside), the only form of the PIN that is stored. `failed_attempts` counts wrong PINs since the last lock or
 * correct PIN; the 5th wrong one sets `locked_until` and raises `lock_level` (each lock lasts 24 h x 2^level, at most 7 days).
 * The lock is enforced only while the Account is active (see lock.service.ts), so no activity column lives here.
 */
export const registrationLocks = serviceSchema.table(
  'registration_locks',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => accounts.id),
    pinHash: text('pin_hash').notNull(),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockLevel: integer('lock_level').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('registration_locks_attempts_ck', sql`${t.failedAttempts} between 0 and 4`), check('registration_locks_level_ck', sql`${t.lockLevel} >= 0`)],
);

/** What a Notice tells (see notices/notices.service.ts); the check keeps the column to these. */
export const NOTICE_OUTCOMES = ['REGISTRATION_COMPLETED', 'REGISTRATION_REFUSED_PIN_REQUIRED', 'REGISTRATION_REFUSED_INVALID_PIN', 'REGISTRATION_REFUSED_LOCKED', 'PIN_CHECKED'] as const;
export type NoticeOutcome = (typeof NOTICE_OUTCOMES)[number];

/**
 * Notices (M3 S6): the Account's Primary Device is told of every registration attempt on its number that proved the
 * one-time code, including attempts the Registration Lock then held back. A Notice is addressed to one Device (the
 * Primary at the time of the attempt) and holds nothing about the attempter: no number, no IP, no device name.
 */
export const notices = serviceSchema.table(
  'notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The Device the Notice is for. */
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id),
    outcome: text('outcome').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('notices_outcome_ck', sql`${t.outcome} in (${sql.raw(NOTICE_OUTCOMES.map((o) => `'${o}'`).join(', '))})`),
    index('notices_device_idx').on(t.deviceId, t.createdAt),
  ],
);
