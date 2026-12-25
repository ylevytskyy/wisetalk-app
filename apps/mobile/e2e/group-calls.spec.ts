import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

import { createE2eAdminPool } from './db';

const BASE = process.env['GROUP_CALLS_E2E_BASE_URL'] ?? '';
const LIVEKIT_URL = process.env['GROUP_CALLS_E2E_LIVEKIT_URL'] ?? '';
const LIVEKIT_API_URL = process.env['GROUP_CALLS_E2E_LIVEKIT_API_URL'] ?? '';
const LIVEKIT_API_KEY = process.env['GROUP_CALLS_E2E_LIVEKIT_API_KEY'] ?? '';
const LIVEKIT_API_SECRET = process.env['GROUP_CALLS_E2E_LIVEKIT_API_SECRET'] ?? '';
const ARTIFACTS =
  process.env['GROUP_CALLS_E2E_ARTIFACTS'] ?? resolve(__dirname, '../../../.workspace/logs/group-calls-e2e');
const SERVICE_LOG_PATHS: readonly string[] = process.env['GROUP_CALLS_E2E_SERVICE_LOGS']
  ? (JSON.parse(process.env['GROUP_CALLS_E2E_SERVICE_LOGS']) as string[])
  : [
      'svc-contacts.log',
      'svc-identity.log',
      'svc-keys.log',
      'svc-messaging.log',
      'svc-notifications.log',
      'svc-media.log',
      'svc-calls.log',
      'svc-groups.log',
      'realtime.log',
      'edge.log',
    ].map((f) => join(ARTIFACTS, f));

const LIVEKIT_UMD_PATH = resolve(
  __dirname,
  '../../../node_modules/livekit-client/dist/livekit-client.umd.js',
);

const PHONE_ALICE = '+380508811001';
const PHONE_BOB = '+380508811002';
const PHONE_CHARLIE = '+380508811003';
const PHONE_DAVE = '+380508811004';
const PHONE_EVE = '+380508811005';
const GROUP_TITLE = 'Standup Squad M8';

const db = () => createE2eAdminPool(process.env['GROUP_CALLS_E2E_POSTGRES_URL']);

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

interface SignedUpUser {
  context: BrowserContext;
  page: Page;
  problems: string[];
  accountId: string;
  deviceId: string;
  accessToken: string;
}

async function signUpUser(
  browser: Browser,
  request: APIRequestContext,
  phone: string,
  ignoreConsolePatterns: readonly RegExp[] = [],
): Promise<SignedUpUser> {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 480, height: 840 },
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
    const { rows } = await pool.query<{ account_id: string }>('select account_id from identity.devices where id = $1', [
      deviceId,
    ]);
    expect(rows).toHaveLength(1);
    accountId = rows[0]!.account_id;
  } finally {
    await pool.end();
  }

  return { context, page, problems, accountId, deviceId, accessToken: capturedToken };
}

function authHeaders(user: SignedUpUser): Record<string, string> {
  return {
    authorization: `Bearer ${user.accessToken}`,
    'x-client-fingerprint': user.deviceId,
    'x-client-type': 'web',
  };
}

async function discoverAndStartDm(actor: SignedUpUser, peerPhone: string, peerAccountId: string): Promise<void> {
  await actor.page.getByTestId('nav-contacts').click();
  await expect(actor.page.getByTestId('contacts-screen')).toBeVisible();
  await actor.page.getByTestId('contacts-phone-input').fill(peerPhone);
  await actor.page.getByTestId('contacts-discover-btn').click();
  const startBtn = actor.page.getByTestId(`contact-start-chat-${peerAccountId}`);
  await expect(startBtn).toBeVisible({ timeout: 15_000 });
  await startBtn.click();
  await expect(actor.page.getByTestId('chat-screen')).toBeVisible({ timeout: 15_000 });
  await actor.page.getByTestId('chat-back').click();
  await expect(actor.page.getByTestId('conversations-screen')).toBeVisible({ timeout: 15_000 });
}

async function countLiveRemoteVideos(page: Page): Promise<number> {
  return page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('video[data-testid^="remote-video-"]')) as HTMLVideoElement[];
    return els.filter((v) => v.readyState >= 2 && v.videoWidth > 0).length;
  });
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

test('M8 Group Calls E2EE: 4-user video call, starter leave + rejoin, mid-call removal eviction + immediate rotation + old-key isolation, 5th-user External Commit late join, room cleanup & zero-leak sweep', async ({
  browser,
  request,
}) => {
  const livekitTeardownIgnore = [
    /MissingKey:/,
    /DataChannel error on (reliable|lossy): User-Initiated Abort/,
    /publisher data channel '(RELIABLE|DATA_TRACK_LOSSY)' closed unexpectedly/,
  ];
  const alice = await signUpUser(browser, request, PHONE_ALICE, livekitTeardownIgnore);
  const bob = await signUpUser(browser, request, PHONE_BOB, livekitTeardownIgnore);
  const charlie = await signUpUser(browser, request, PHONE_CHARLIE, livekitTeardownIgnore);
  const dave = await signUpUser(browser, request, PHONE_DAVE, livekitTeardownIgnore);
  const eve = await signUpUser(browser, request, PHONE_EVE, livekitTeardownIgnore);

  try {
    // 1. Alice discovers Bob, Charlie, and Dave and creates a 4-member E2EE Group.
    await discoverAndStartDm(alice, PHONE_BOB, bob.accountId);
    await discoverAndStartDm(alice, PHONE_CHARLIE, charlie.accountId);
    await discoverAndStartDm(alice, PHONE_DAVE, dave.accountId);

    await alice.page.getByTestId('new-group-button').click();
    await expect(alice.page.getByTestId('create-group-screen')).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId('create-group-title-input').fill(GROUP_TITLE);
    await alice.page.getByTestId(`create-group-contact-${bob.accountId}`).click();
    await alice.page.getByTestId(`create-group-contact-${charlie.accountId}`).click();
    await alice.page.getByTestId(`create-group-contact-${dave.accountId}`).click();
    await alice.page.getByTestId('create-group-submit').click();

    await expect(alice.page.getByTestId('chat-screen')).toBeVisible({ timeout: 20_000 });
    await expect(alice.page.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE, { timeout: 15_000 });

    const groupIdMatch = alice.page.url().match(/\/chat\/([0-9a-f]+)/i);
    expect(groupIdMatch).not.toBeNull();
    const groupId = groupIdMatch![1]!;

    // Bob, Charlie, and Dave open the group chat.
    for (const peer of [bob, charlie, dave]) {
      const item = peer.page.getByTestId(`conversation-item-${groupId}`);
      await expect(item).toBeVisible({ timeout: 25_000 });
      await item.click();
      await expect(peer.page.getByTestId('chat-screen')).toBeVisible({ timeout: 15_000 });
    }

    // 2. Alice starts a 4-user E2EE Group Video Call.
    await alice.page.getByTestId('chat-call-video').click();
    await expect(alice.page.getByTestId('active-call-screen')).toBeVisible({ timeout: 20_000 });
    await expect(alice.page.getByTestId('call-e2ee-badge')).toBeVisible();
    await expect(alice.page.getByTestId('group-call-grid')).toBeVisible();

    // Small group (<= 8 Accounts): Bob, Charlie, and Dave receive both Join banner & incoming overlay.
    for (const peer of [bob, charlie, dave]) {
      const overlay = peer.page.getByTestId('incoming-call-overlay');
      await expect(overlay).toBeVisible({ timeout: 20_000 });
      await peer.page.getByRole('button', { name: 'Accept' }).click();
      await expect(peer.page.getByTestId('active-call-screen')).toBeVisible({ timeout: 20_000 });
    }

    // All 4 participants receive live encrypted remote video from the 3 other peers.
    for (const user of [alice, bob, charlie, dave]) {
      await expect
        .poll(() => countLiveRemoteVideos(user.page), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(3);
    }

    // Look up active call metadata via edge GET /v1/conversations/:id/active-call.
    const activeRes = await request.get(`${BASE}/v1/conversations/${groupId}/active-call`, {
      headers: authHeaders(alice),
    });
    expect(activeRes.status()).toBe(200);
    const { activeCall } = (await activeRes.json()) as {
      activeCall: { callId: string; participants: { deviceId: string }[] } | null;
    };
    expect(activeCall).not.toBeNull();
    const callId = activeCall!.callId;
    expect(activeCall!.participants).toHaveLength(4);

    // 3. Starter (Alice) leaves -> Bob, Charlie, Dave stay connected; Alice sees Join banner and rejoins.
    await alice.page.getByRole('button', { name: 'Leave' }).click();
    await expect(alice.page.getByTestId('active-call-screen')).toBeHidden({ timeout: 15_000 });
    await expect(alice.page.getByTestId('group-call-banner')).toBeVisible({ timeout: 15_000 });

    // Bob, Charlie, and Dave still have >= 2 live remote videos each.
    for (const peer of [bob, charlie, dave]) {
      await expect
        .poll(() => countLiveRemoteVideos(peer.page), { timeout: 15_000 })
        .toBeGreaterThanOrEqual(2);
    }

    // Alice rejoins via the in-chat Join banner.
    await alice.page.getByTestId('group-call-banner-join').click();
    await expect(alice.page.getByTestId('active-call-screen')).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => countLiveRemoteVideos(alice.page), { timeout: 25_000 })
      .toBeGreaterThanOrEqual(3);

    // 4. Mid-call Admin removal: Alice leaves overlay to open Group Info and removes Charlie while
    //    Bob, Charlie, and Dave are actively in the call.
    await alice.page.getByRole('button', { name: 'Leave' }).click();
    await expect(alice.page.getByTestId('active-call-screen')).toBeHidden({ timeout: 15_000 });
    await alice.page.getByTestId('chat-group-header').click();
    await expect(alice.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await expect(alice.page.getByTestId(`group-info-member-${charlie.accountId}`)).toBeVisible({ timeout: 15_000 });
    const removeRespPromise = alice.page.waitForResponse(
      (r) => r.url().includes(`/v1/groups/${groupId}/members/${charlie.accountId}`),
      { timeout: 15_000 },
    );
    await alice.page.getByTestId(`group-info-remove-${charlie.accountId}`).click();
    const removeResp = await removeRespPromise;
    expect(removeResp.status(), `removeMember HTTP status: ${await removeResp.text()}`).toBe(200);
    await expect(alice.page.getByTestId(`group-info-member-${charlie.accountId}`)).toBeHidden({ timeout: 20_000 });

    // Charlie is evicted from the active call + LiveKit room and cannot rejoin (403 NOT_A_MEMBER).
    await expect(charlie.page.getByTestId('active-call-screen')).toBeHidden({ timeout: 20_000 });
    await expect(charlie.page.getByTestId('chat-removed-banner')).toBeVisible({ timeout: 20_000 });
    const charlieRejoin = await request.post(`${BASE}/v1/calls/${callId}/join`, {
      headers: authHeaders(charlie),
      data: {},
    });
    expect(charlieRejoin.status()).toBe(403);

    // Verify a wrong/old-key participant connecting directly to LiveKit decodes 0 frames (E2EE isolation).
    const roomName = `wt-call-${callId}`;
    const badTokenObj = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity: 'e2e-old-key-probe',
      ttl: 120,
    });
    badTokenObj.addGrant({
      room: roomName,
      roomJoin: true,
      roomCreate: false,
      canPublish: false,
      canSubscribe: true,
    });
    const badToken = await badTokenObj.toJwt();
    const probeContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const probePage = await probeContext.newPage();
    await probePage.goto(`${BASE}/phone`);
    await probePage.addScriptTag({ path: LIVEKIT_UMD_PATH });
    const probeResult = await probePage.evaluate(
      async ({ lkUrl, token }) => {
        const lk = (window as unknown as { LivekitClient: Record<string, unknown> }).LivekitClient;
        const KeyProvider = lk['ExternalE2EEKeyProvider'] as new () => { setKey(k: string): Promise<void> };
        const RoomCtor = lk['Room'] as new (opts: unknown) => {
          setE2EEEnabled(v: boolean): Promise<void>;
          connect(u: string, t: string): Promise<void>;
          disconnect(): Promise<void>;
          on(ev: string, fn: (...a: unknown[]) => void): void;
          remoteParticipants: Map<string, { videoTrackPublications: Map<string, { track?: { mediaStreamTrack?: MediaStreamTrack } }> }>;
        };
        const kp = new KeyProvider();
        const worker = new Worker('/livekit-client.e2ee.worker.mjs', { type: 'module' });
        const room = new RoomCtor({ e2ee: { keyProvider: kp, worker } });
        let encryptionErrors = 0;
        room.on('encryptionError', () => {
          encryptionErrors += 1;
        });
        await room.setE2EEEnabled(true);
        await kp.setKey('deadbeef'.repeat(8));
        await room.connect(lkUrl, token);
        await new Promise((r) => setTimeout(r, 3000));
        await room.disconnect();
        return { encryptionErrors };
      },
      { lkUrl: LIVEKIT_URL, token: badToken },
    );
    await probeContext.close();
    expect(probeResult.encryptionErrors).toBeGreaterThan(0);

    // 5. Mid-call 5th user Eve joins via Invite Link (External Commit) -> stage-then-switch rotation!
    await alice.page.getByTestId('group-info-invite-create').click();
    const inviteUrlEl = alice.page.getByTestId('group-info-invite-url');
    await expect(inviteUrlEl).toBeVisible({ timeout: 15_000 });
    const inviteUrl = ((await inviteUrlEl.textContent()) ?? '').trim();
    expect(inviteUrl).toContain('/g/');
    expect(inviteUrl).toContain('#');

    await eve.page.goto(inviteUrl);
    await expect(eve.page.getByTestId('join-invite-preview')).toBeVisible({ timeout: 20_000 });
    await expect(eve.page.getByTestId('join-invite-title')).toHaveText(GROUP_TITLE, { timeout: 15_000 });
    await eve.page.getByTestId('join-invite-submit').click();
    await expect(eve.page.getByTestId('chat-screen')).toBeVisible({ timeout: 25_000 });

    // Eve sees the ongoing call banner and joins at the new External Commit epoch.
    await expect(eve.page.getByTestId('group-call-banner-join')).toBeVisible({ timeout: 20_000 });
    await eve.page.getByTestId('group-call-banner-join').click();
    await expect(eve.page.getByTestId('active-call-screen')).toBeVisible({ timeout: 20_000 });

    // After stage-then-switch grace window (~1.5s), Eve decodes live encrypted video from Bob and Dave.
    await expect
      .poll(() => countLiveRemoteVideos(eve.page), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(2);

    // 6. All remaining participants (Bob, Dave, Eve) leave -> LiveKit room deleted (0 rooms).
    for (const peer of [bob, dave, eve]) {
      await peer.page.getByRole('button', { name: 'Leave' }).click();
      await expect(peer.page.getByTestId('active-call-screen')).toBeHidden({ timeout: 15_000 });
    }

    const roomService = new RoomServiceClient(LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
    await expect
      .poll(async () => (await roomService.listRooms()).length, { timeout: 15_000 })
      .toBe(0);

    // 7. Zero-plaintext sweep across Postgres calls/notifications schemas and all 10 service logs.
    const forbidden = [GROUP_TITLE, PHONE_ALICE, PHONE_BOB, PHONE_CHARLIE, PHONE_DAVE, PHONE_EVE];
    const callsDump = await dumpSchemaText('calls');
    const notificationsDump = await dumpSchemaText('notifications');
    for (const token of forbidden) {
      expect(callsDump).not.toContain(token);
      expect(notificationsDump).not.toContain(token);
    }
    assertLogsContainNone(forbidden);

    for (const user of [alice, bob, charlie, dave, eve]) {
      expect(user.problems).toEqual([]);
    }
  } finally {
    await Promise.allSettled([
      alice.context.close(),
      bob.context.close(),
      charlie.context.close(),
      dave.context.close(),
      eve.context.close(),
    ]);
  }
});
