import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServiceDb, createValkey, provisionServiceSchema, runMigrations, type ServiceDb, type Valkey } from '@wisetalk/server-kernel';
import { startPostgres, startValkey, type TestPostgres, type TestValkey } from '@wisetalk/server-testing';
import { ConversationsService } from './conversations/conversations.service';
import { MAILBOX_CAP, MAILBOX_TTL_MS, MailboxService } from './mailbox/mailbox.service';
import { TtlCleanupService } from './mailbox/ttl-cleanup';
import { MessagingError } from './messaging.errors';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('svc-messaging services (Postgres + Valkey Testcontainers)', () => {
  let pg: TestPostgres;
  let vk: TestValkey;
  let db: ServiceDb;
  let valkey: Valkey;
  let clockMs: number;
  let mailbox: MailboxService;
  let conversations: ConversationsService;
  let cleanup: TtlCleanupService;

  beforeAll(async () => {
    [pg, vk] = await Promise.all([startPostgres(), startValkey()]);
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_messaging', password: ROLE_PASSWORD });
    db = createServiceDb(pg.urlFor('svc_messaging', ROLE_PASSWORD));
    await runMigrations(db.pool, { migrationsFolder, schema: SCHEMA });
    valkey = createValkey(vk.url);
  });

  beforeEach(async () => {
    clockMs = Date.now();
    await db.pool.query('TRUNCATE messaging.mailbox, messaging.envelope_dedup, messaging.conversation_members, messaging.conversations RESTART IDENTITY CASCADE');
    mailbox = new MailboxService({ pool: db.pool, valkey, now: () => clockMs });
    conversations = new ConversationsService({ pool: db.pool, mailbox, now: () => clockMs });
    cleanup = new TtlCleanupService({ pool: db.pool, now: () => clockMs });
  });

  afterAll(async () => {
    valkey?.disconnect();
    await db?.pool.end();
    await Promise.all([pg?.stop(), vk?.stop()]);
  });

  it('creates opaque conversations without an Account-pair constraint (dual concurrent 1:1 starts both succeed)', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convA = randomUUID();
    const convB = randomUUID();

    const r1 = await conversations.createConversation({
      conversationId: convA,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: bobDev, payload: randomBytes(64) }],
    });
    const r2 = await conversations.createConversation({
      conversationId: convB,
      creatorAccountId: bobAcc,
      creatorDeviceId: bobDev,
      members: [
        { accountId: bobAcc, deviceId: bobDev },
        { accountId: aliceAcc, deviceId: aliceDev },
      ],
      welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: aliceDev, payload: randomBytes(64) }],
    });

    expect(r1).toEqual({ conversationId: convA, epoch: 0 });
    expect(r2).toEqual({ conversationId: convB, epoch: 0 });
    expect((await mailbox.fetchMailbox({ deviceId: bobDev })).envelopes).toHaveLength(1);
    expect((await mailbox.fetchMailbox({ deviceId: aliceDev })).envelopes).toHaveLength(1);
  });

  it('serializes concurrent SubmitCommit calls: exactly one advances epoch and one fails with EPOCH_CONFLICT', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    const results = await Promise.allSettled([
      conversations.submitCommit({
        conversationId: convId,
        senderDeviceId: aliceDev,
        expectedEpoch: 0,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(96),
        welcomes: [],
        addMembers: [],
        removeDeviceIds: [],
      }),
      conversations.submitCommit({
        conversationId: convId,
        senderDeviceId: bobDev,
        expectedEpoch: 0,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(96),
        welcomes: [],
        addMembers: [],
        removeDeviceIds: [],
      }),
    ]);

    const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ conversationId: string; epoch: number; deliveredCount: number }> => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]!.value).toEqual({ conversationId: convId, epoch: 1, deliveredCount: 1 });
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(MessagingError);
    expect((rejected[0]!.reason as MessagingError).code).toBe('EPOCH_CONFLICT');

    const { rows } = await db.pool.query<{ epoch: string }>('SELECT epoch FROM messaging.conversations WHERE conversation_id = $1', [convId]);
    expect(Number(rows[0]!.epoch)).toBe(1);
  });

  it('fans out envelopes, publishes Valkey mailbox:<deviceId> notifications, enforces replay guard, and hard-deletes on ack', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();
    const envId = randomUUID();
    const payload = randomBytes(128);

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    const sub = createValkey(vk.url);
    const received: string[] = [];
    const gotMessage = new Promise<void>((resolve) => {
      sub.on('message', (_channel: string, msg: string) => {
        received.push(msg);
        resolve();
      });
    });
    await sub.subscribe(`mailbox:${bobDev}`);

    try {
      const first = await mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: envId,
        kind: 'application',
        payload,
      });
      expect(first).toEqual({ envelopeId: envId, deliveredCount: 1 });

      await gotMessage;
      expect(received).toHaveLength(1);
      const parsed = JSON.parse(received[0]!) as { envelopeId: string; conversationId: string; senderDeviceId: string; kind: string; payload: string };
      expect(parsed.envelopeId).toBe(envId);
      expect(parsed.conversationId).toBe(convId);
      expect(parsed.senderDeviceId).toBe(aliceDev);
      expect(parsed.kind).toBe('application');
      expect(Buffer.from(parsed.payload, 'base64').equals(payload)).toBe(true);

      // Replay with same envelopeId does not create a duplicate Mailbox row
      const dup = await mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: envId,
        kind: 'application',
        payload,
      });
      expect(dup).toEqual({ envelopeId: envId, deliveredCount: 0 });

      const fetched = await mailbox.fetchMailbox({ deviceId: bobDev });
      expect(fetched.envelopes).toHaveLength(1);
      expect(fetched.envelopes[0]!.envelopeId).toBe(envId);
      expect(fetched.envelopes[0]!.payload.equals(payload)).toBe(true);

      // Ack hard-deletes from mailbox
      const acked = await mailbox.ackEnvelopes({ deviceId: bobDev, envelopeIds: [envId] });
      expect(acked).toEqual({ deletedCount: 1 });

      const { rows: remaining } = await db.pool.query('SELECT * FROM messaging.mailbox WHERE device_id = $1', [bobDev]);
      expect(remaining).toHaveLength(0);

      // Replay after ack is still blocked by envelope_dedup
      const afterAckDup = await mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: envId,
        kind: 'application',
        payload,
      });
      expect(afterAckDup).toEqual({ envelopeId: envId, deliveredCount: 0 });
      expect((await mailbox.fetchMailbox({ deviceId: bobDev })).envelopes).toHaveLength(0);
    } finally {
      sub.disconnect();
    }
  });

  it('rejects the 10,001st Envelope with MAILBOX_FULL and deletes expired rows past 30 days via TTL cleanup', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    // Seed exactly MAILBOX_CAP (10,000) live rows for bobDev in a single fast SQL statement
    const now = new Date(clockMs);
    const expiresAt = new Date(clockMs + MAILBOX_TTL_MS);
    await db.pool.query(
      `INSERT INTO messaging.mailbox (device_id, envelope_id, conversation_id, sender_device_id, kind, payload, created_at, expires_at)
       SELECT $1, 'seed-' || g::text, $2, $3, 'application', decode('deadbeef', 'hex'), $4, $5
       FROM generate_series(1, $6) AS g`,
      [bobDev, convId, aliceDev, now, expiresAt, MAILBOX_CAP],
    );

    // 10,001st envelope fails with MAILBOX_FULL
    await expect(
      mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: randomUUID(),
        kind: 'application',
        payload: randomBytes(32),
      }),
    ).rejects.toMatchObject({ code: 'MAILBOX_FULL' });

    // Advance clock past 30 days + 1 second
    clockMs += MAILBOX_TTL_MS + 1000;

    // FetchMailbox excludes expired rows even before cleanup runs
    expect((await mailbox.fetchMailbox({ deviceId: bobDev })).envelopes).toHaveLength(0);

    // Insert one fresh envelope at the new time so we prove cleanup keeps live rows
    const freshId = randomUUID();
    await mailbox.sendEnvelope({
      conversationId: convId,
      senderDeviceId: aliceDev,
      envelopeId: freshId,
      kind: 'application',
      payload: randomBytes(32),
    });

    const purged = await cleanup.purgeExpired();
    expect(purged.mailboxDeleted).toBe(MAILBOX_CAP);

    const { rows } = await db.pool.query<{ envelope_id: string }>('SELECT envelope_id FROM messaging.mailbox WHERE device_id = $1', [bobDev]);
    expect(rows.map((r) => r.envelope_id)).toEqual([freshId]);
  });

  it('returns peer accounts and devices via ListConversationPeers and rejects non-members with NOT_A_MEMBER', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const carolAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const carolDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    await expect(
      mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: carolDev,
        envelopeId: randomUUID(),
        kind: 'application',
        payload: randomBytes(32),
      }),
    ).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });

    const peers = await conversations.listConversationPeers(aliceAcc);
    expect(peers).toEqual({
      peerAccountIds: [bobAcc],
      peerDevices: [{ accountId: bobAcc, deviceId: bobDev }],
    });
    expect(await conversations.listConversationPeers(carolAcc)).toEqual({
      peerAccountIds: [],
      peerDevices: [],
    });
  });

  it('checks conversation membership accurately for members, non-members, and unknown conversations', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const carolDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    expect(await conversations.checkMembership(convId, aliceDev)).toBe(true);
    expect(await conversations.checkMembership(convId, bobDev)).toBe(true);
    expect(await conversations.checkMembership(convId, carolDev)).toBe(false);
    expect(await conversations.checkMembership(randomUUID(), aliceDev)).toBe(false);
    await expect(conversations.checkMembership('', aliceDev)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('lists all member devices when requester is a member and rejects non-members with NOT_A_MEMBER', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev1 = randomUUID();
    const bobDev2 = randomUUID();
    const carolDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev1 },
        { accountId: bobAcc, deviceId: bobDev2 },
      ],
      welcomes: [],
    });

    const listed = await conversations.listConversationMembers(convId, aliceDev);
    expect(listed.members).toEqual(
      expect.arrayContaining([
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev1 },
        { accountId: bobAcc, deviceId: bobDev2 },
      ]),
    );
    expect(listed.members).toHaveLength(3);
    expect(listed.kind).toBe('dm');
    expect(listed.currentEpoch).toBe(0);

    await expect(conversations.listConversationMembers(convId, carolDev)).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
    await expect(conversations.listConversationMembers(randomUUID(), aliceDev)).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
    await expect(conversations.listConversationMembers('', aliceDev)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('creates kind=group conversations at initialEpoch=1, accepts 256 KiB Welcome/Commit from svc-groups, and blocks non-svc-groups SubmitCommit with USE_GROUPS_API', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const charlieAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const charlieDev = randomUUID();
    const convId = randomUUID();
    const largeWelcome = randomBytes(256 * 1024);
    const largeCommit = randomBytes(256 * 1024);

    const created = await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      kind: 'group',
      initialEpoch: 1,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: bobDev, payload: largeWelcome }],
    });
    expect(created).toEqual({ conversationId: convId, epoch: 1 });

    const { rows: convRows } = await db.pool.query<{ kind: string; epoch: string }>(
      'SELECT kind, epoch FROM messaging.conversations WHERE conversation_id = $1',
      [convId],
    );
    expect(convRows[0]).toEqual({ kind: 'group', epoch: '1' });

    // Direct SubmitCommit without svc-groups authority is rejected with USE_GROUPS_API
    await expect(
      conversations.submitCommit({
        conversationId: convId,
        senderDeviceId: aliceDev,
        expectedEpoch: 1,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(64),
        welcomes: [],
        addMembers: [],
        removeDeviceIds: [],
      }),
    ).rejects.toMatchObject({ code: 'USE_GROUPS_API' });

    // SubmitCommit from svc-groups succeeds with 256 KiB Commit and 256 KiB Welcome, advancing epoch 1 -> 2
    const committed = await conversations.submitCommit({
      conversationId: convId,
      senderDeviceId: aliceDev,
      expectedEpoch: 1,
      envelopeId: randomUUID(),
      commitPayload: largeCommit,
      welcomes: [{ envelopeId: randomUUID(), recipientDeviceId: charlieDev, payload: largeWelcome }],
      addMembers: [{ accountId: charlieAcc, deviceId: charlieDev }],
      removeDeviceIds: [],
      callerService: 'svc-groups',
    });
    expect(committed).toEqual({ conversationId: convId, epoch: 2, deliveredCount: 2 });

    // External Commit from svc-groups where joiner is in addMembers (not yet in conversation_members) succeeds
    const daveAcc = randomUUID();
    const daveDev = randomUUID();
    const extCommit = await conversations.submitCommit({
      conversationId: convId,
      senderDeviceId: daveDev,
      expectedEpoch: 2,
      envelopeId: randomUUID(),
      commitPayload: randomBytes(128 * 1024),
      welcomes: [],
      addMembers: [{ accountId: daveAcc, deviceId: daveDev }],
      removeDeviceIds: [],
      callerService: 'svc-groups',
    });
    expect(extCommit).toEqual({ conversationId: convId, epoch: 3, deliveredCount: 3 });
    expect(await conversations.checkMembership(convId, daveDev)).toBe(true);
  });

  it('rejects application envelopes > 64 KiB and commit/welcome payloads > 512 KiB with PAYLOAD_TOO_LARGE', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    // Application envelope > 64 KiB rejected with PAYLOAD_TOO_LARGE
    await expect(
      mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: randomUUID(),
        kind: 'application',
        payload: randomBytes(64 * 1024 + 1),
      }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });

    // Application envelope at exact 64 KiB cap succeeds
    const atCap = await mailbox.sendEnvelope({
      conversationId: convId,
      senderDeviceId: aliceDev,
      envelopeId: randomUUID(),
      kind: 'application',
      payload: randomBytes(64 * 1024),
    });
    expect(atCap.deliveredCount).toBe(1);

    // Commit payload > 512 KiB rejected with PAYLOAD_TOO_LARGE
    await expect(
      conversations.submitCommit({
        conversationId: convId,
        senderDeviceId: aliceDev,
        expectedEpoch: 0,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(512 * 1024 + 1),
        welcomes: [],
        addMembers: [],
        removeDeviceIds: [],
      }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('rejects sendEnvelope with kind=commit or kind=welcome on kind=group conversations with USE_GROUPS_API while allowing application', async () => {
    const aliceAcc = randomUUID();
    const bobAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobDev = randomUUID();
    const convId = randomUUID();

    await conversations.createConversation({
      conversationId: convId,
      creatorAccountId: aliceAcc,
      creatorDeviceId: aliceDev,
      kind: 'group',
      initialEpoch: 1,
      members: [
        { accountId: aliceAcc, deviceId: aliceDev },
        { accountId: bobAcc, deviceId: bobDev },
      ],
      welcomes: [],
    });

    await expect(
      mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: randomUUID(),
        kind: 'commit',
        payload: randomBytes(64),
      }),
    ).rejects.toMatchObject({ code: 'USE_GROUPS_API' });

    await expect(
      mailbox.sendEnvelope({
        conversationId: convId,
        senderDeviceId: aliceDev,
        envelopeId: randomUUID(),
        kind: 'welcome',
        payload: randomBytes(64),
      }),
    ).rejects.toMatchObject({ code: 'USE_GROUPS_API' });

    const appRes = await mailbox.sendEnvelope({
      conversationId: convId,
      senderDeviceId: aliceDev,
      envelopeId: randomUUID(),
      kind: 'application',
      payload: randomBytes(64),
    });
    expect(appRes.deliveredCount).toBe(1);
  });

  describe('remembered commits', () => {
    const digest = randomBytes(32);
    const setup = async () => {
      const ids = { convId: randomUUID(), alice: randomUUID(), aliceDev: randomUUID(), bob: randomUUID(), bobDev: randomUUID() };
      await conversations.createConversation({
        conversationId: ids.convId,
        creatorAccountId: ids.alice,
        creatorDeviceId: ids.aliceDev,
        kind: 'group',
        initialEpoch: 1,
        members: [{ accountId: ids.bob, deviceId: ids.bobDev }],
        welcomes: [],
      });
      const leave = {
        conversationId: ids.convId,
        senderDeviceId: ids.bobDev,
        expectedEpoch: 1,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(64),
        welcomes: [],
        addMembers: [],
        removeDeviceIds: [ids.bobDev],
        callerService: 'svc-groups',
        requestDigest: digest,
      };
      const { conversationId, senderDeviceId, envelopeId } = leave;
      return { ...ids, leave, key: { conversationId, senderDeviceId, envelopeId, requestDigest: digest } };
    };

    it('answers a repeated commit with its first result, even from a sender it removed', async () => {
      const { convId, aliceDev, leave } = await setup();
      expect(await conversations.submitCommit(leave)).toMatchObject({ epoch: 2, deliveredCount: 1 });

      expect(await conversations.submitCommit(leave)).toEqual({ conversationId: convId, epoch: 2, deliveredCount: 0 });
      expect((await conversations.listConversationMembers(convId, aliceDev)).currentEpoch).toBe(2);
      expect((await mailbox.fetchMailbox({ deviceId: aliceDev })).envelopes).toHaveLength(1);
    });

    it('applies a commit once when repeats arrive together', async () => {
      const { convId, aliceDev, leave } = await setup();
      const results = await Promise.all([leave, leave, leave].map((l) => conversations.submitCommit(l)));

      expect(results.map((r) => r.epoch)).toEqual([2, 2, 2]);
      expect((await conversations.listConversationMembers(convId, aliceDev)).currentEpoch).toBe(2);
    });

    it('refuses a commit that reuses the id with another digest, or with none', async () => {
      const { leave } = await setup();
      const update = { ...leave, removeDeviceIds: [] };
      await conversations.submitCommit(update);

      await expect(conversations.submitCommit({ ...update, requestDigest: randomBytes(32) })).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });
      await expect(conversations.submitCommit({ ...update, requestDigest: undefined })).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });
      await expect(conversations.submitCommit({ ...update, callerService: 'edge' })).rejects.toMatchObject({ code: 'USE_GROUPS_API' });
    });

    it('finds an accepted commit only for the same conversation, sender, id and digest', async () => {
      const { alice, aliceDev, key, leave } = await setup();
      expect(await conversations.findAcceptedCommit(key)).toBeUndefined();
      await conversations.submitCommit(leave);

      expect(await conversations.findAcceptedCommit(key)).toEqual({
        epoch: 2,
        members: [{ accountId: alice, deviceId: aliceDev }],
        joinedLaterDeviceIds: [],
      });
      for (const other of [
        { conversationId: randomUUID() },
        { senderDeviceId: aliceDev },
        { envelopeId: randomUUID() },
        { requestDigest: randomBytes(32) },
      ]) {
        expect(await conversations.findAcceptedCommit({ ...key, ...other })).toBeUndefined();
      }
    });

    it('names the devices that joined after the commit', async () => {
      const { convId, aliceDev, bob, bobDev, key, leave } = await setup();
      await conversations.submitCommit(leave);
      clockMs += 1000;
      await conversations.submitCommit({
        ...leave,
        senderDeviceId: aliceDev,
        expectedEpoch: 2,
        envelopeId: randomUUID(),
        addMembers: [{ accountId: bob, deviceId: bobDev }],
        removeDeviceIds: [],
      });

      expect((await conversations.listConversationMembers(convId, aliceDev)).currentEpoch).toBe(3);
      expect(await conversations.findAcceptedCommit(key)).toMatchObject({ epoch: 2, joinedLaterDeviceIds: [bobDev] });
    });

    it('does not remember a refused commit', async () => {
      const { key, leave } = await setup();
      await expect(conversations.submitCommit({ ...leave, expectedEpoch: 7 })).rejects.toMatchObject({ code: 'EPOCH_CONFLICT' });
      expect(await conversations.findAcceptedCommit(key)).toBeUndefined();
    });

    it('forgets accepted commits after 30 days', async () => {
      const { key, leave } = await setup();
      await conversations.submitCommit(leave);
      expect((await cleanup.purgeExpired()).commitsDeleted).toBe(0);
      clockMs += MAILBOX_TTL_MS + 1000;

      expect((await cleanup.purgeExpired()).commitsDeleted).toBe(1);
      expect(await conversations.findAcceptedCommit(key)).toBeUndefined();
    });
  });
});
