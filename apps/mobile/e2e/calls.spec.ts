import { createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Client, credentials, Metadata } from '@grpc/grpc-js';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

import { createE2eAdminPool } from './db';

const ROOT = resolve(__dirname, '../../..');
const BASE = process.env['CALLS_E2E_BASE_URL'] ?? '';
const LIVEKIT_URL = process.env['CALLS_E2E_LIVEKIT_URL'] ?? '';
const LIVEKIT_API_URL = process.env['CALLS_E2E_LIVEKIT_API_URL'] ?? '';
const LIVEKIT_API_KEY = process.env['CALLS_E2E_LIVEKIT_API_KEY'] ?? '';
const LIVEKIT_API_SECRET = process.env['CALLS_E2E_LIVEKIT_API_SECRET'] ?? '';
const NOTIFICATIONS_GRPC_ADDR = process.env['CALLS_E2E_NOTIFICATIONS_GRPC_ADDR'] ?? '';
const INTERNAL_SIGNING_KEY = process.env['CALLS_E2E_INTERNAL_SIGNING_KEY'] ?? '';
const INTERNAL_KID = process.env['CALLS_E2E_INTERNAL_KID'] ?? 'e2e-internal';
const ARTIFACTS = process.env['CALLS_E2E_ARTIFACTS'] ?? resolve(__dirname, '../../../.workspace/logs/calls-e2e');
const SERVICE_LOG_PATHS: readonly string[] = process.env['CALLS_E2E_SERVICE_LOGS']
  ? (JSON.parse(process.env['CALLS_E2E_SERVICE_LOGS']) as string[])
  : [
      'svc-identity.log',
      'svc-keys.log',
      'svc-contacts.log',
      'svc-messaging.log',
      'svc-groups.log',
      'svc-media.log',
      'svc-notifications.log',
      'svc-calls.log',
      'realtime.log',
      'edge.log',
    ].map((f) => join(ARTIFACTS, f));

const LIVEKIT_UMD_PATH = join(ROOT, 'node_modules/livekit-client/dist/livekit-client.umd.js');

const PHONE_ALICE = '+380509911001';
const PHONE_BOB = '+380509911002';
const PHONE_CHARLIE = '+380509911003';
const INIT_TEXT_SENTINEL = 'CALLS_E2E_INIT_SECRET_9001';
const CHARLIE_TEXT_SENTINEL = 'CALLS_E2E_CHARLIE_SECRET_9002';

const db = () => createE2eAdminPool(process.env['CALLS_E2E_POSTGRES_URL']);

function signInternalJwt(aud: string): string {
  const b64 = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: 'EdDSA', typ: 'JWT', kid: INTERNAL_KID })}.${b64({
    iss: 'calls-e2e',
    aud,
    iat,
    exp: iat + 60,
  })}`;
  const sig = sign(null, Buffer.from(data), createPrivateKey(INTERNAL_SIGNING_KEY)).toString('base64url');
  return `${data}.${sig}`;
}

interface CapturedPush {
  deviceId: string;
  tokenKind: number;
  payloadJson: string;
  createdAtMs: number;
}

function encodeVarint(n: number): Buffer {
  const bytes: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function readVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7;
  }
  throw new Error('Truncated varint in protobuf response');
}

function encodeListCapturedPushesRequest(deviceId: string): Buffer {
  const str = Buffer.from(deviceId, 'utf8');
  return Buffer.concat([Buffer.from([0x0a]), encodeVarint(str.length), str]);
}

function decodeCapturedPush(buf: Buffer): CapturedPush {
  let deviceId = '';
  let tokenKind = 0;
  let payloadJson = '';
  let createdAtMs = 0;
  let pos = 0;
  while (pos < buf.length) {
    const { value: tag, next } = readVarint(buf, pos);
    pos = next;
    const field = tag >>> 3;
    const wire = tag & 0x07;
    if (wire === 2) {
      const { value: len, next: dataStart } = readVarint(buf, pos);
      const slice = buf.subarray(dataStart, dataStart + len);
      pos = dataStart + len;
      if (field === 1) deviceId = slice.toString('utf8');
      else if (field === 3) payloadJson = slice.toString('utf8');
    } else if (wire === 0) {
      const { value, next: afterVal } = readVarint(buf, pos);
      pos = afterVal;
      if (field === 2) tokenKind = value;
      else if (field === 4) createdAtMs = value;
    } else {
      throw new Error(`Unexpected protobuf wire type ${wire} on field ${field}`);
    }
  }
  return { deviceId, tokenKind, payloadJson, createdAtMs };
}

function decodeListCapturedPushesResponse(buf: Buffer): CapturedPush[] {
  const pushes: CapturedPush[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const { value: tag, next } = readVarint(buf, pos);
    pos = next;
    const field = tag >>> 3;
    const wire = tag & 0x07;
    if (field === 1 && wire === 2) {
      const { value: len, next: dataStart } = readVarint(buf, pos);
      pushes.push(decodeCapturedPush(buf.subarray(dataStart, dataStart + len)));
      pos = dataStart + len;
    } else if (wire === 2) {
      const { value: len, next: dataStart } = readVarint(buf, pos);
      pos = dataStart + len;
    } else if (wire === 0) {
      const { next: afterVal } = readVarint(buf, pos);
      pos = afterVal;
    }
  }
  return pushes;
}

async function listCapturedPushes(deviceId: string): Promise<CapturedPush[]> {
  const client = new Client(NOTIFICATIONS_GRPC_ADDR, credentials.createInsecure());
  const meta = new Metadata();
  meta.set('authorization', `Bearer ${signInternalJwt('svc-notifications')}`);
  try {
    return await new Promise<CapturedPush[]>((resolvePushes, rejectPushes) => {
      client.makeUnaryRequest(
        '/wisetalk.notifications.v1.NotificationsService/ListCapturedPushes',
        (id: string) => encodeListCapturedPushesRequest(id),
        (raw: Buffer) => decodeListCapturedPushesResponse(raw),
        deviceId,
        meta,
        (err, res) => {
          if (err) {
            rejectPushes(err);
            return;
          }
          resolvePushes(res ?? []);
        },
      );
    });
  } finally {
    client.close();
  }
}

async function mintLiveKitToken(roomName: string, identity: string): Promise<string> {
  const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity, ttl: 120 });
  token.addGrant({
    room: roomName,
    roomJoin: true,
    roomCreate: false,
    canPublish: true,
    canSubscribe: true,
  });
  return await token.toJwt();
}

function watch(page: Page, ignorePatterns: readonly RegExp[] = []): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      if (ignorePatterns.some((re) => re.test(msg.text()))) return;
      problems.push(`console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

async function readOtpCode(request: APIRequestContext, phone: string): Promise<string> {
  const res = await request.post(`${BASE}/v1/dev/otp-sink`, { data: { phone } });
  expect(res.ok(), `dev otp sink answered for ${phone}`).toBe(true);
  const { code } = (await res.json()) as { code: string };
  expect(code).toMatch(/^\d{6}$/);
  return code;
}

async function signUpUser(
  browser: Browser,
  request: APIRequestContext,
  phone: string,
  ignoreConsolePatterns: readonly RegExp[] = [],
): Promise<{
  context: BrowserContext;
  page: Page;
  problems: string[];
  accountId: string;
  deviceId: string;
  accessToken: string;
}> {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 420, height: 800 },
    permissions: ['camera', 'microphone'],
  });
  const page = await context.newPage();
  const problems = watch(page, ignoreConsolePatterns);

  let capturedToken = '';
  let chatEngineStarted = false;
  page.on('request', (req) => {
    const auth = req.headers()['authorization'];
    if (auth && auth.startsWith('Bearer ') && req.url().startsWith(`${BASE}/v1/`)) {
      capturedToken = auth.slice('Bearer '.length).trim();
    }
    if (req.url().startsWith(`${BASE}/v1/mailbox`)) {
      chatEngineStarted = true;
    }
  });

  await page.goto(`${BASE}/phone`);
  await page.getByTestId('phone-input').fill(phone);
  await page.getByTestId('phone-submit').click();
  await expect(page.getByTestId('code-screen')).toBeVisible();

  const code = await readOtpCode(request, phone);
  await page.getByTestId('code-input').fill(code);
  await page.getByTestId('code-submit').click();
  await expect(page.getByTestId('pin-skip')).toBeVisible();
  await page.getByTestId('pin-skip').click();

  await expect(page.getByTestId('home-screen')).toBeVisible();
  const deviceText = (await page.getByTestId('home-device').textContent()) ?? '';
  const deviceId = deviceText.replace(/^Device\s+/, '').trim();
  expect(deviceId).toMatch(/^[0-9a-f-]{36}$/);

  await expect.poll(() => capturedToken.length, { timeout: 15_000 }).toBeGreaterThan(20);
  await expect.poll(() => chatEngineStarted, { timeout: 15_000 }).toBe(true);

  const pool = db();
  let accountId: string;
  try {
    const { rows } = await pool.query<{ account_id: string }>('select account_id from identity.devices where id = $1', [deviceId]);
    expect(rows).toHaveLength(1);
    accountId = rows[0]!.account_id;
  } finally {
    await pool.end();
  }

  return { context, page, problems, accountId, deviceId, accessToken: capturedToken };
}

async function queryLatestCall(): Promise<{ call_id: string; conversation_id: string; room_name: string; state: string }> {
  const pool = db();
  try {
    const { rows } = await pool.query<{ call_id: string; conversation_id: string; room_name: string; state: string }>(
      'select call_id, conversation_id, room_name, state from calls.calls order by started_at desc limit 1',
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    return rows[0]!;
  } finally {
    await pool.end();
  }
}

async function queryConversationIdBetween(accountA: string, accountB: string): Promise<string> {
  const pool = db();
  try {
    const { rows } = await pool.query<{ conversation_id: string }>(
      `select m1.conversation_id
         from messaging.conversation_members m1
         join messaging.conversation_members m2
           on m1.conversation_id = m2.conversation_id
        where m1.account_id = $1 and m2.account_id = $2
        limit 1`,
      [accountA, accountB],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!.conversation_id;
  } finally {
    await pool.end();
  }
}

async function dumpSchemaText(schema: string): Promise<string> {
  const pool = db();
  try {
    const tables = await pool.query<{ table_name: string }>(
      'select table_name from information_schema.tables where table_schema = $1 and table_type = $2 order by table_name',
      [schema, 'BASE TABLE'],
    );
    const chunks: string[] = [];
    for (const { table_name: tableName } of tables.rows) {
      const rows = await pool.query(`select row_to_json(t)::text as r from "${schema}"."${tableName}" t`);
      for (const row of rows.rows) {
        chunks.push(String(row.r));
      }
    }
    return chunks.join('\n');
  } finally {
    await pool.end();
  }
}

function assertLogsContainNone(forbidden: readonly string[]): void {
  expect(SERVICE_LOG_PATHS.length).toBe(10);
  for (const fullPath of SERVICE_LOG_PATHS) {
    expect(existsSync(fullPath), `service log exists: ${fullPath}`).toBe(true);
    const content = readFileSync(fullPath, 'utf8');
    for (const token of forbidden) {
      expect(content, `${fullPath} must not contain ${token}`).not.toContain(token);
    }
  }
}

mkdirSync(ARTIFACTS, { recursive: true });

test('M6 E2EE 1:1 Calls: real-LiveKit video call + E2EE + controls + timeline, cancel + VoIP capture + room eviction, decline + CALLEE_BUSY, unauthorized 3rd user + E2EE isolation & zero-leak sweep', async ({
  browser,
  request,
}) => {
  // Scenario 4 ends the call on the E2EE violation and svc-calls deletes the LiveKit room. A client that has not
  // disconnected yet when the room goes away gets these livekit-client errors (as in group-calls.spec.ts).
  const liveKitTeardownIgnore =
    /^(DataChannel error on (reliable|lossy): User-Initiated Abort|publisher data channel '(RELIABLE|LOSSY|DATA_TRACK_LOSSY)' closed unexpectedly)\b/;
  const alice = await signUpUser(browser, request, PHONE_ALICE, [liveKitTeardownIgnore]);
  const bob = await signUpUser(browser, request, PHONE_BOB, [liveKitTeardownIgnore]);
  // Charlie intentionally tests wrong-key E2EE decryption failure and unencrypted publish in Scenario 4.
  // Scenario 4 deletes the LiveKit room under Charlie's raw harness Rooms (charlie-wrong-key, charlie-unencrypted).
  // livekit-client logs console errors during that server-initiated teardown, and which ones depends on whether the
  // transport abort or the signalling Leave reaches the client first. Ignore only those, and only for the harness identities.
  const harnessTeardownIgnore =
    /^(DataChannel error on (reliable|lossy): User-Initiated Abort|publisher data channel '(RELIABLE|LOSSY|DATA_TRACK_LOSSY)' closed unexpectedly|Received leave request while trying to \(re\)connect)\b.*participant: charlie-(wrong-key|unencrypted)\b/;
  const charlie = await signUpUser(browser, request, PHONE_CHARLIE, [/decrypt|cryptor|e2ee/i, harnessTeardownIgnore]);

  const roomService = new RoomServiceClient(LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);

  try {
    // --- 0. Register a web/fcm push token for Bob so svc-notifications (PUSH_PROVIDER=capture) records INVITE & CANCEL ---
    const registerPushRes = await request.put(`${BASE}/v1/devices/me/push-tokens`, {
      headers: {
        authorization: `Bearer ${bob.accessToken}`,
        'x-client-fingerprint': bob.deviceId,
        'x-client-type': 'web',
      },
      data: {
        platform: 'web',
        tokenKind: 'fcm',
        token: 'e2e-bob-fcm-token',
      },
    });
    expect(registerPushRes.status()).toBe(204);

    // --- 0b. Alice discovers Bob via OPRF, opens 1:1 chat, and sends one message so MLS epoch is synced ---
    await alice.page.getByTestId('nav-contacts').click();
    await expect(alice.page.getByTestId('contacts-screen')).toBeVisible();
    await alice.page.getByTestId('contacts-phone-input').fill(PHONE_BOB);
    await alice.page.getByTestId('contacts-discover-btn').click();
    const startAliceBobChat = alice.page.getByTestId(`contact-start-chat-${bob.accountId}`);
    await expect(startAliceBobChat).toBeVisible();
    await startAliceBobChat.click();

    const aliceChat = alice.page.getByTestId('chat-screen');
    await expect(aliceChat).toBeVisible();
    const aliceComposer = aliceChat.getByTestId('chat-composer');
    await aliceComposer.getByRole('textbox', { name: 'Message' }).fill(INIT_TEXT_SENTINEL);
    await aliceComposer.getByRole('button', { name: 'Send' }).click();
    await expect(aliceChat.getByTestId('chat-messages').getByText(INIT_TEXT_SENTINEL)).toBeVisible({ timeout: 20_000 });

    // Bob opens the Alice↔Bob conversation and sees the synced MLS message.
    const bobConvList = bob.page.getByTestId('conversations-list');
    await expect(bobConvList).toBeVisible({ timeout: 20_000 });
    await bobConvList.locator('[data-testid^="conversation-item-"]').first().click();

    const bobChat = bob.page.getByTestId('chat-screen');
    await expect(bobChat).toBeVisible();
    await expect(bobChat.getByTestId('chat-messages').getByText(INIT_TEXT_SENTINEL)).toBeVisible({ timeout: 20_000 });

    // Charlie opens a separate 1:1 conversation with Bob (used later to prove 409 CALLEE_BUSY while Bob is on a call with Alice).
    await charlie.page.getByTestId('nav-contacts').click();
    await expect(charlie.page.getByTestId('contacts-screen')).toBeVisible();
    await charlie.page.getByTestId('contacts-phone-input').fill(PHONE_BOB);
    await charlie.page.getByTestId('contacts-discover-btn').click();
    const startCharlieBobChat = charlie.page.getByTestId(`contact-start-chat-${bob.accountId}`);
    await expect(startCharlieBobChat).toBeVisible();
    await startCharlieBobChat.click();
    const charlieChat = charlie.page.getByTestId('chat-screen');
    await expect(charlieChat).toBeVisible();
    const charlieComposer = charlieChat.getByTestId('chat-composer');
    await charlieComposer.getByRole('textbox', { name: 'Message' }).fill(CHARLIE_TEXT_SENTINEL);
    await charlieComposer.getByRole('button', { name: 'Send' }).click();
    await expect(charlieChat.getByTestId('chat-messages').getByText(CHARLIE_TEXT_SENTINEL)).toBeVisible({ timeout: 20_000 });

    const aliceBobConvId = await queryConversationIdBetween(alice.accountId, bob.accountId);
    const charlieBobConvId = await queryConversationIdBetween(charlie.accountId, bob.accountId);
    expect(aliceBobConvId).not.toBe(charlieBobConvId);

    // =========================================================================
    // SCENARIO 1: Video call connect + E2EE + controls + hang-up + timeline
    // =========================================================================
    await aliceChat.getByTestId('chat-call-video').click();

    const aliceCall = alice.page.getByTestId('active-call-screen');
    await expect(aliceCall).toBeVisible({ timeout: 15_000 });
    await expect(aliceCall.getByTestId('call-e2ee-badge')).toContainText('End-to-end encrypted');

    const bobIncoming = bob.page.getByTestId('incoming-call-overlay');
    await expect(bobIncoming).toBeVisible({ timeout: 15_000 });
    await expect(bobIncoming).toContainText('Incoming video call');
    await bobIncoming.getByTestId('incoming-call-accept').click();

    const bobCall = bob.page.getByTestId('active-call-screen');
    await expect(bobCall).toBeVisible({ timeout: 15_000 });
    await expect(aliceCall.getByTestId('call-status')).toHaveText('Connected', { timeout: 20_000 });
    await expect(bobCall.getByTestId('call-status')).toHaveText('Connected', { timeout: 20_000 });

    // Both peers render remote encrypted video tracks (createWebLiveKitAdapter rejects isEncrypted !== true with E2EE_REQUIRED).
    const aliceRemoteVideo = aliceCall.locator('[data-testid^="remote-video-"]').first();
    const bobRemoteVideo = bobCall.locator('[data-testid^="remote-video-"]').first();
    await expect(aliceRemoteVideo).toBeVisible({ timeout: 20_000 });
    await expect(bobRemoteVideo).toBeVisible({ timeout: 20_000 });

    // Confirm both remote <video> elements are attached to live MediaStream video tracks.
    for (const [label, videoLocator] of [
      ['Alice', aliceRemoteVideo],
      ['Bob', bobRemoteVideo],
    ] as const) {
      await expect
        .poll(
          () =>
            videoLocator.evaluate((el) => {
              const v = el as HTMLVideoElement;
              const stream = v.srcObject as MediaStream | null;
              return stream ? stream.getVideoTracks().some((t) => t.readyState === 'live') : false;
            }),
          { timeout: 15_000, message: `${label} remote video has live MediaStream track` },
        )
        .toBe(true);
    }

    // Confirm LiveKit server sees both participants in the active room.
    const firstCall = await queryLatestCall();
    expect(firstCall.state).toBe('ACTIVE');
    const participants = await roomService.listParticipants(firstCall.room_name);
    expect(participants.length).toBe(2);

    // Toggle mute and camera controls on Alice and verify real LiveKit track + UI state transitions.
    const aliceMuteBtn = aliceCall.getByTestId('call-mute');
    const aliceCameraBtn = aliceCall.getByTestId('call-camera');
    await aliceMuteBtn.click();
    await expect
      .poll(
        async () => {
          const list = await roomService.listParticipants(firstCall.room_name);
          const alicePart = list.find((p) => p.identity === alice.deviceId);
          return alicePart?.tracks.some((t) => t.muted) ?? false;
        },
        { timeout: 10_000, message: 'LiveKit reflects Alice microphone muted' },
      )
      .toBe(true);
    await aliceMuteBtn.click();
    await expect
      .poll(
        async () => {
          const list = await roomService.listParticipants(firstCall.room_name);
          const alicePart = list.find((p) => p.identity === alice.deviceId);
          return alicePart?.tracks.every((t) => !t.muted) ?? false;
        },
        { timeout: 10_000, message: 'LiveKit reflects Alice microphone unmuted' },
      )
      .toBe(true);

    // Toggling camera off hides the Flip Camera button; toggling back on restores it.
    await expect(aliceCall.getByTestId('call-flip-camera')).toBeVisible();
    await aliceCameraBtn.click();
    await expect(aliceCall.getByTestId('call-flip-camera')).toBeHidden({ timeout: 10_000 });
    await aliceCameraBtn.click();
    await expect(aliceCall.getByTestId('call-flip-camera')).toBeVisible({ timeout: 10_000 });

    // Hang up from Alice; both leave the call screen and see the E2EE `completed` call-event bubble.
    await aliceCall.getByTestId('call-end').click();
    await expect(aliceCall).toBeHidden({ timeout: 15_000 });
    await expect(bobCall).toBeHidden({ timeout: 15_000 });

    await expect(aliceChat.getByTestId(`call-event-${firstCall.call_id}`)).toContainText('Video call ·', { timeout: 20_000 });
    await expect(bobChat.getByTestId(`call-event-${firstCall.call_id}`)).toContainText('Video call ·', { timeout: 20_000 });

    // =========================================================================
    // SCENARIO 2: Cancel-while-ringing + VoIP capture + LiveKit room eviction
    // =========================================================================
    await aliceChat.getByTestId('chat-call-audio').click();
    await expect(aliceCall).toBeVisible({ timeout: 15_000 });
    await expect(bobIncoming).toBeVisible({ timeout: 15_000 });

    const cancelledCall = await queryLatestCall();
    expect(cancelledCall.call_id).not.toBe(firstCall.call_id);
    expect(cancelledCall.state).toBe('RINGING');

    // Cancel before Bob answers.
    await aliceCall.getByTestId('call-end').click();
    await expect(aliceCall).toBeHidden({ timeout: 15_000 });
    await expect(bobIncoming).toBeHidden({ timeout: 15_000 });

    // Query svc-notifications ListCapturedPushes over gRPC and verify INVITE + CANCEL with zero plaintext PII.
    let bobPushes: CapturedPush[] = [];
    await expect
      .poll(
        async () => {
          bobPushes = await listCapturedPushes(bob.deviceId);
          const forCancelled = bobPushes
            .map((p) => JSON.parse(p.payloadJson) as Record<string, unknown>)
            .filter((p) => p['callId'] === cancelledCall.call_id);
          const hasInvite = forCancelled.some((p) => p['type'] === 'callInvite');
          const hasCancel = forCancelled.some((p) => p['type'] === 'callEnded');
          return hasInvite && hasCancel;
        },
        { timeout: 15_000, message: 'captured VoIP pushes contain both INVITE and CANCEL for cancelled call' },
      )
      .toBe(true);

    for (const push of bobPushes) {
      const parsed = JSON.parse(push.payloadJson) as Record<string, unknown>;
      expect(parsed).not.toHaveProperty('callerName');
      expect(parsed).not.toHaveProperty('phone');
      expect(parsed).not.toHaveProperty('phoneNumber');
      expect(parsed).not.toHaveProperty('displayName');
      expect(push.payloadJson).not.toContain(PHONE_ALICE);
      expect(push.payloadJson).not.toContain(PHONE_BOB);
      expect(push.payloadJson).not.toContain(PHONE_CHARLIE);
    }

    // Verify RoomServiceClient.deleteRoom evicted the cancelled room on the real LiveKit container.
    await expect
      .poll(
        async () => {
          const rooms = await roomService.listRooms([cancelledCall.room_name]);
          return rooms.length;
        },
        { timeout: 10_000, message: 'cancelled LiveKit room evicted via RoomServiceClient.deleteRoom' },
      )
      .toBe(0);

    // =========================================================================
    // SCENARIO 3: Decline + busy guard (409 CALLEE_BUSY)
    // =========================================================================
    await aliceChat.getByTestId('chat-call-audio').click();
    await expect(aliceCall).toBeVisible({ timeout: 15_000 });
    await expect(bobIncoming).toBeVisible({ timeout: 15_000 });

    await bobIncoming.getByTestId('incoming-call-decline').click();
    await expect(bobIncoming).toBeHidden({ timeout: 15_000 });
    await expect(aliceCall.getByTestId('call-error-message')).toContainText('Call declined.', { timeout: 15_000 });
    await aliceCall.getByTestId('call-dismiss').click();
    await expect(aliceCall).toBeHidden({ timeout: 10_000 });

    // Start a fresh video call between Alice and Bob so Bob is ACTIVE for busy guard + Scenario 4.
    await aliceChat.getByTestId('chat-call-video').click();
    await expect(aliceCall).toBeVisible({ timeout: 15_000 });
    await expect(bobIncoming).toBeVisible({ timeout: 15_000 });
    await bobIncoming.getByTestId('incoming-call-accept').click();
    await expect(aliceCall.getByTestId('call-status')).toHaveText('Connected', { timeout: 20_000 });
    await expect(bobCall.getByTestId('call-status')).toHaveText('Connected', { timeout: 20_000 });
    await expect(aliceCall.locator('[data-testid^="remote-video-"]').first()).toBeVisible({ timeout: 20_000 });

    const activeCall = await queryLatestCall();
    expect(activeCall.state).toBe('ACTIVE');

    // Concurrent call targeting Bob from Charlie's conversation returns 409 CALLEE_BUSY.
    const busyRes = await request.post(`${BASE}/v1/calls`, {
      headers: {
        authorization: `Bearer ${charlie.accessToken}`,
        'x-client-fingerprint': charlie.deviceId,
        'x-client-type': 'web',
      },
      data: {
        conversationId: charlieBobConvId,
        callType: 'audio',
        mlsEpoch: 0,
      },
    });
    expect(busyRes.status()).toBe(409);
    const busyBody = (await busyRes.json()) as { code?: string };
    expect(busyBody.code).toBe('CALLEE_BUSY');

    // =========================================================================
    // SCENARIO 4: Unauthorized 3rd user (403 NOT_A_MEMBER) + E2EE isolation
    // =========================================================================
    const unauthRes = await request.post(`${BASE}/v1/calls`, {
      headers: {
        authorization: `Bearer ${charlie.accessToken}`,
        'x-client-fingerprint': charlie.deviceId,
        'x-client-type': 'web',
      },
      data: {
        conversationId: aliceBobConvId,
        callType: 'audio',
        mlsEpoch: 0,
      },
    });
    expect(unauthRes.status()).toBe(403);
    const unauthBody = (await unauthRes.json()) as { code?: string };
    expect(unauthBody.code).toBe('NOT_A_MEMBER');

    // Load livekit-client UMD on Charlie's Chromium page to join the real LiveKit room directly.
    await charlie.page.addScriptTag({ path: LIVEKIT_UMD_PATH });

    // 4a. Charlie joins with a WRONG E2EE key (not Alice↔Bob's MLS call key) -> cannot decode encrypted media.
    const wrongKeyToken = await mintLiveKitToken(activeCall.room_name, 'charlie-wrong-key');
    const wrongKeyResult = await charlie.page.evaluate(
      async ({ lkUrl, token }) => {
        const lk = (window as unknown as { LivekitClient: typeof import('livekit-client') }).LivekitClient;
        const keyProvider = new lk.ExternalE2EEKeyProvider();
        await keyProvider.setKey('0'.repeat(64));
        const worker = new Worker('/livekit-client.e2ee.worker.mjs', { type: 'module' });
        const room = new lk.Room({ e2ee: { keyProvider, worker } });

        let encryptionErrors = 0;
        let subscribedEncryptedTracks = 0;
        room.on(lk.RoomEvent.EncryptionError, () => {
          encryptionErrors += 1;
        });
        room.on(lk.RoomEvent.TrackSubscribed, (_track, publication) => {
          if (publication.isEncrypted) subscribedEncryptedTracks += 1;
        });

        await room.setE2EEEnabled(true);
        await room.connect(lkUrl, token);

        const deadline = Date.now() + 8_000;
        while (Date.now() < deadline && (subscribedEncryptedTracks === 0 || encryptionErrors === 0)) {
          await new Promise((r) => setTimeout(r, 200));
        }

        // Check video framesDecoded across inbound-rtp stats (wrong key must decode 0 frames).
        let framesDecoded = 0;
        for (const p of room.remoteParticipants.values()) {
          for (const pub of p.videoTrackPublications.values()) {
            const receiver = (pub.track as { receiver?: RTCRtpReceiver } | undefined)?.receiver;
            if (receiver) {
              const stats = await receiver.getStats();
              stats.forEach((report) => {
                if (report.type === 'inbound-rtp' && typeof report.framesDecoded === 'number') {
                  framesDecoded += report.framesDecoded;
                }
              });
            }
          }
        }

        await room.disconnect();
        worker.terminate();
        return { encryptionErrors, subscribedEncryptedTracks, framesDecoded };
      },
      { lkUrl: LIVEKIT_URL, token: wrongKeyToken },
    );

    expect(wrongKeyResult.subscribedEncryptedTracks).toBeGreaterThanOrEqual(1);
    expect(wrongKeyResult.encryptionErrors).toBeGreaterThanOrEqual(1);
    expect(wrongKeyResult.framesDecoded).toBe(0);

    // 4b. Charlie joins WITHOUT E2EE and publishes an unencrypted track -> Alice & Bob strictly reject with E2EE_REQUIRED.
    const unencryptedToken = await mintLiveKitToken(activeCall.room_name, 'charlie-unencrypted');
    await charlie.page.evaluate(
      async ({ lkUrl, token }) => {
        const lk = (window as unknown as { LivekitClient: typeof import('livekit-client') }).LivekitClient;
        const room = new lk.Room();
        await room.connect(lkUrl, token);
        await room.localParticipant.setMicrophoneEnabled(true);
        (window as unknown as { __charlieUnencryptedRoom?: unknown }).__charlieUnencryptedRoom = room;
      },
      { lkUrl: LIVEKIT_URL, token: unencryptedToken },
    );

    await expect(aliceCall.getByTestId('call-error-message')).toContainText('end-to-end encryption is required', {
      timeout: 15_000,
    });
    await expect(bobCall.getByTestId('call-error-message')).toContainText('end-to-end encryption is required', {
      timeout: 15_000,
    });

    await charlie.page.evaluate(async () => {
      const w = window as unknown as { __charlieUnencryptedRoom?: { disconnect: () => Promise<void> } };
      await w.__charlieUnencryptedRoom?.disconnect();
    });

    await aliceCall.getByTestId('call-dismiss').click();
    await bobCall.getByTestId('call-dismiss').click();
    await expect(aliceCall).toBeHidden({ timeout: 10_000 });
    await expect(bobCall).toBeHidden({ timeout: 10_000 });

    // =========================================================================
    // SCENARIO 5: Zero-leak sweep across Postgres calls/notifications, pushes, and all 10 service logs
    // =========================================================================
    const forbiddenPlaintext = [
      PHONE_ALICE,
      PHONE_BOB,
      PHONE_CHARLIE,
      INIT_TEXT_SENTINEL,
      CHARLIE_TEXT_SENTINEL,
    ];

    const callsDbDump = await dumpSchemaText('calls');
    expect(callsDbDump.length).toBeGreaterThan(0);
    for (const token of forbiddenPlaintext) {
      expect(callsDbDump, `Postgres calls schema must not contain ${token}`).not.toContain(token);
    }

    const notificationsDbDump = await dumpSchemaText('notifications');
    expect(notificationsDbDump.length).toBeGreaterThan(0);
    for (const token of forbiddenPlaintext) {
      expect(notificationsDbDump, `Postgres notifications schema must not contain ${token}`).not.toContain(token);
    }

    const finalCapturedPushes = await listCapturedPushes(bob.deviceId);
    expect(finalCapturedPushes.length).toBeGreaterThanOrEqual(4);
    for (const push of finalCapturedPushes) {
      for (const token of forbiddenPlaintext) {
        expect(push.payloadJson, `captured VoIP push must not contain ${token}`).not.toContain(token);
      }
    }

    assertLogsContainNone(forbiddenPlaintext);

    await alice.page.screenshot({ path: join(ARTIFACTS, 'alice-calls-final.png') });
    await bob.page.screenshot({ path: join(ARTIFACTS, 'bob-calls-final.png') });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
    expect(charlie.problems).toEqual([]);
  } finally {
    await Promise.allSettled([alice.context.close(), bob.context.close(), charlie.context.close()]);
  }
});
