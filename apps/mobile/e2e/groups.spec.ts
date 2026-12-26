import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { createE2eAdminPool } from './db';

const BASE = process.env['GROUPS_E2E_BASE_URL'] ?? '';
const ARTIFACTS = process.env['GROUPS_E2E_ARTIFACTS'] ?? resolve(__dirname, '../../../.workspace/logs/groups-e2e');
const SERVICE_LOG_PATHS: readonly string[] = process.env['GROUPS_E2E_SERVICE_LOGS']
  ? (JSON.parse(process.env['GROUPS_E2E_SERVICE_LOGS']) as string[])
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

const PHONE_ALICE = '+380507711001';
const PHONE_BOB = '+380507711002';
const PHONE_CHARLIE = '+380507711003';
const PHONE_DAVE = '+380507711004';
const PHONE_EVE = '+380507711005';

const PHONE_ADDING = '+380507711006';
const PHONE_FIRST_MEMBER = '+380507711007';
const PHONE_ADDED = '+380507711008';
const PHONE_INVITING = '+380507711009';
const PHONE_SECOND_MEMBER = '+380507711010';
const PHONE_CUT_OFF = '+380507711011';

const PROFILE_NAME_ALICE = 'Alice E2E 7009';

const GROUP_TITLE_INITIAL = 'Weekend Trip';
const GROUP_DESC_INITIAL = 'GROUPS_E2E_DESC_SECRET_7001';
const GROUP_TITLE_RENAMED = 'After Removal';
const GROUP_DESC_RENAMED = 'GROUPS_E2E_DESC_AFTER_REMOVAL_7006';
const GROUP_TITLE_BOB_ADMIN = 'Bob Admin Group';

const MSG_ALICE_1 = 'GROUPS_E2E_ALICE_MSG_7002';
const MSG_BOB_1 = 'GROUPS_E2E_BOB_MSG_7003';
const MSG_CHARLIE_1 = 'GROUPS_E2E_CHARLIE_MSG_7004';
const MSG_POST_REMOVAL = 'Secret after removal';
const MSG_DAVE_1 = 'GROUPS_E2E_DAVE_EXTERNAL_COMMIT_7007';
const MSG_ALICE_TO_DAVE = 'GROUPS_E2E_WELCOME_DAVE_7008';

const IMG_FILENAME = 'group-secret-photo-7005.jpg';
const IMG_EXIF_SENTINEL = 'GROUPS_EXIF_SECRET_7005';

const MINIMAL_1X1_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);

const db = () => createE2eAdminPool(process.env['GROUPS_E2E_POSTGRES_URL']);

function buildJpegWithExifSentinel(sentinel: string): Buffer {
  const payload = Buffer.from(`Exif\0\0${sentinel}\0`, 'utf8');
  const segLen = payload.byteLength + 2;
  const app1Header = Buffer.from([0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff]);
  return Buffer.concat([MINIMAL_1X1_JPEG.subarray(0, 2), app1Header, payload, MINIMAL_1X1_JPEG.subarray(2)]);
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
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 840 } });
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

async function setProfileName(user: SignedUpUser, name: string): Promise<void> {
  await user.page.getByTestId('nav-settings').click();
  await user.page.getByTestId('profile-name-input').fill(name);
  await user.page.getByTestId('profile-name-save').click();
  await expect(user.page.getByTestId('profile-name-saved')).toBeVisible({ timeout: 15_000 });
  await user.page.getByTestId('settings-back').click();
  await expect(user.page.getByTestId('conversations-screen')).toBeVisible({ timeout: 15_000 });
}

async function sendTextMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByTestId('chat-composer');
  await expect(composer).toBeVisible({ timeout: 15_000 });
  await composer.getByRole('textbox', { name: 'Message' }).fill(text);
  await composer.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('chat-messages').getByText(text)).toBeVisible({ timeout: 20_000 });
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

async function queryGroupRow(
  conversationId: string,
): Promise<{ epoch: number; meta_version: number; encrypted_metadata: Buffer }> {
  const pool = db();
  try {
    const { rows } = await pool.query<{ current_epoch: string | number; meta_version: number; encrypted_metadata: Buffer }>(
      'select current_epoch, meta_version, encrypted_metadata from groups.groups where conversation_id = $1',
      [conversationId],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    return {
      epoch: Number(row.current_epoch),
      meta_version: row.meta_version,
      encrypted_metadata: row.encrypted_metadata,
    };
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

test('M7 E2EE Groups: 3-user creation + text/media + reload, removal + post-removal undecryptability, External Commit invite link + revocation, Admin role enforcement + bypass block + last-Admin leave, & zero-plaintext sweep', async ({
  browser,
  request,
}) => {
  const alice = await signUpUser(browser, request, PHONE_ALICE);
  const bob = await signUpUser(browser, request, PHONE_BOB);
  const charlie = await signUpUser(browser, request, PHONE_CHARLIE);
  const dave = await signUpUser(browser, request, PHONE_DAVE);
  let eve: SignedUpUser | undefined;

  try {
    // =========================================================================
    // SCENARIO A: 3-user Group creation ("Weekend Trip") + E2EE text & M5 image + reload
    // =========================================================================
    await setProfileName(alice, PROFILE_NAME_ALICE);
    // Alice discovers Bob and Charlie via Contacts so they appear as selectable group members.
    await discoverAndStartDm(alice, PHONE_BOB, bob.accountId);
    await discoverAndStartDm(alice, PHONE_CHARLIE, charlie.accountId);

    await alice.page.getByTestId('new-group-button').click();
    await expect(alice.page.getByTestId('create-group-screen')).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId('create-group-title-input').fill(GROUP_TITLE_INITIAL);
    await alice.page.getByTestId('create-group-description-input').fill(GROUP_DESC_INITIAL);
    await alice.page.getByTestId(`create-group-contact-${bob.accountId}`).click();
    await alice.page.getByTestId(`create-group-contact-${charlie.accountId}`).click();
    await alice.page.getByTestId('create-group-submit').click();

    const aliceChat = alice.page.getByTestId('chat-screen');
    await expect(aliceChat).toBeVisible({ timeout: 20_000 });
    await expect(aliceChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_INITIAL, { timeout: 15_000 });
    await expect(aliceChat.getByTestId('chat-group-member-count')).toContainText('3 members');
    // Group call buttons are enabled in M8 for active group members.
    await expect(aliceChat.getByTestId('chat-call-audio')).toBeVisible();
    await expect(aliceChat.getByTestId('chat-call-video')).toBeVisible();

    // Extract the group's conversationId from Alice's URL (`/chat/<id>`).
    const groupUrlMatch = alice.page.url().match(/\/chat\/([^/?#]+)/);
    expect(groupUrlMatch, `Alice URL has group conversationId: ${alice.page.url()}`).not.toBeNull();
    const groupId = decodeURIComponent(groupUrlMatch![1]!);

    // Capture the pre-removal encrypted metadata row so we can confirm rotation later.
    const preRemovalGroupRow = await queryGroupRow(groupId);
    expect(preRemovalGroupRow.meta_version).toBe(1);

    // Alice sends first message.
    await sendTextMessage(alice.page, MSG_ALICE_1);

    // Bob and Charlie open the group from their home conversation lists.
    const bobGroupItem = bob.page.getByTestId(`conversation-item-${groupId}`);
    await expect(bobGroupItem).toBeVisible({ timeout: 25_000 });
    await expect(bobGroupItem).toContainText(GROUP_TITLE_INITIAL, { timeout: 20_000 });
    await bobGroupItem.click();

    const bobChat = bob.page.getByTestId('chat-screen');
    await expect(bobChat).toBeVisible({ timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_INITIAL, { timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-group-member-count')).toContainText('3 members');
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_ALICE_1)).toBeVisible({ timeout: 20_000 });
    // Per-sender attribution on incoming group message.
    await expect(bobChat.locator('[data-testid^="message-sender-"]').first()).toHaveText(PROFILE_NAME_ALICE);

    const charlieGroupItem = charlie.page.getByTestId(`conversation-item-${groupId}`);
    await expect(charlieGroupItem).toBeVisible({ timeout: 25_000 });
    await expect(charlieGroupItem).toContainText(GROUP_TITLE_INITIAL, { timeout: 20_000 });
    await charlieGroupItem.click();

    const charlieChat = charlie.page.getByTestId('chat-screen');
    await expect(charlieChat).toBeVisible({ timeout: 15_000 });
    await expect(charlieChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_INITIAL, { timeout: 15_000 });
    await expect(charlieChat.getByTestId('chat-messages').getByText(MSG_ALICE_1)).toBeVisible({ timeout: 20_000 });
    await expect(charlieChat.locator('[data-testid^="message-sender-"]').first()).toHaveText(PROFILE_NAME_ALICE);

    // Bidirectional text from Bob and Charlie.
    await sendTextMessage(bob.page, MSG_BOB_1);
    await sendTextMessage(charlie.page, MSG_CHARLIE_1);

    await expect(aliceChat.getByTestId('chat-messages').getByText(MSG_BOB_1)).toBeVisible({ timeout: 20_000 });
    await expect(aliceChat.getByTestId('chat-messages').getByText(MSG_CHARLIE_1)).toBeVisible({ timeout: 20_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_CHARLIE_1)).toBeVisible({ timeout: 20_000 });
    await expect(charlieChat.getByTestId('chat-messages').getByText(MSG_BOB_1)).toBeVisible({ timeout: 20_000 });

    // M5 encrypted image exchange in the group.
    const jpegWithExif = buildJpegWithExifSentinel(IMG_EXIF_SENTINEL);
    await aliceChat.getByTestId('media-input-image').setInputFiles({
      name: IMG_FILENAME,
      mimeType: 'image/jpeg',
      buffer: jpegWithExif,
    });
    await expect(aliceChat.getByTestId('chat-messages').getByText(IMG_FILENAME)).toBeVisible({ timeout: 20_000 });
    await expect(aliceChat.getByTestId('chat-messages').locator('img[src^="blob:"]').first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(bobChat.getByTestId('chat-messages').getByText(IMG_FILENAME)).toBeVisible({ timeout: 25_000 });
    await expect(bobChat.getByTestId('chat-messages').locator('img[src^="blob:"]').first()).toBeVisible({
      timeout: 25_000,
    });
    await expect(charlieChat.getByTestId('chat-messages').getByText(IMG_FILENAME)).toBeVisible({ timeout: 25_000 });
    await expect(charlieChat.getByTestId('chat-messages').locator('img[src^="blob:"]').first()).toBeVisible({
      timeout: 25_000,
    });

    // Reload persistence on Bob.
    await bob.page.goto(`${BASE}/home`);
    await expect(bob.page.getByTestId(`conversation-item-${groupId}`)).toBeVisible({ timeout: 20_000 });
    await bob.page.getByTestId(`conversation-item-${groupId}`).click();
    await expect(bobChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_INITIAL, { timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_ALICE_1)).toBeVisible({ timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_BOB_1)).toBeVisible({ timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_CHARLIE_1)).toBeVisible({ timeout: 15_000 });
    await expect(bobChat.getByTestId('chat-messages').locator('img[src^="blob:"]').first()).toBeVisible({
      timeout: 15_000,
    });

    // =========================================================================
    // SCENARIO B: Admin (Alice) removes Charlie -> post-removal message & rename -> undecryptability
    // =========================================================================
    await aliceChat.getByTestId('chat-group-header').click();
    await expect(alice.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await expect(alice.page.getByTestId(`group-info-member-${charlie.accountId}`)).toBeVisible({ timeout: 15_000 });

    await alice.page.getByTestId(`group-info-remove-${charlie.accountId}`).click();
    await expect(alice.page.getByTestId(`group-info-member-${charlie.accountId}`)).toBeHidden({ timeout: 20_000 });
    await expect(alice.page.getByTestId('group-info-member-count')).toContainText('2 members', { timeout: 15_000 });

    // Rename group to "After Removal" with updated description.
    await alice.page.getByTestId('group-info-edit-toggle').click();
    await expect(alice.page.getByTestId('group-info-edit-form')).toBeVisible();
    await alice.page.getByTestId('group-info-edit-title-input').fill(GROUP_TITLE_RENAMED);
    await alice.page.getByTestId('group-info-edit-description-input').fill(GROUP_DESC_RENAMED);
    await alice.page.getByTestId('group-info-edit-save').click();
    await expect(alice.page.getByTestId('group-info-title')).toHaveText(GROUP_TITLE_RENAMED, { timeout: 15_000 });

    // Return to Alice's chat and send "Secret after removal".
    await alice.page.getByTestId('group-info-back').click();
    await expect(aliceChat).toBeVisible({ timeout: 15_000 });
    await sendTextMessage(alice.page, MSG_POST_REMOVAL);

    // Bob decrypts both the post-removal message and the rotated title.
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_POST_REMOVAL)).toBeVisible({ timeout: 25_000 });
    await expect(bobChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_RENAMED, { timeout: 20_000 });
    await expect(bobChat.getByTestId('chat-group-member-count')).toContainText('2 members', { timeout: 15_000 });

    // Charlie sees the read-only removed banner, composer hidden, and ZERO post-removal content.
    await expect(charlieChat.getByTestId('chat-removed-banner')).toBeVisible({ timeout: 25_000 });
    await expect(charlieChat.getByTestId('chat-composer')).toBeHidden();
    await expect(charlieChat.getByTestId('chat-messages').getByText(MSG_POST_REMOVAL)).toHaveCount(0);
    await expect(charlieChat.getByTestId('chat-peer-name')).not.toHaveText(GROUP_TITLE_RENAMED);

    // Direct API & DB verification: Charlie is no longer a member, receives 403 NOT_A_MEMBER,
    // metadata was rotated (meta_version increased and ciphertext changed), and Charlie's mailbox has 0 post-removal envelopes.
    const charlieGetGroupRes = await request.get(`${BASE}/v1/groups/${encodeURIComponent(groupId)}`, {
      headers: authHeaders(charlie),
    });
    expect(charlieGetGroupRes.status()).toBe(403);
    expect(((await charlieGetGroupRes.json()) as { code?: string }).code).toBe('NOT_A_MEMBER');

    const charlieSendRes = await request.post(`${BASE}/v1/conversations/${encodeURIComponent(groupId)}/messages`, {
      headers: authHeaders(charlie),
      data: {
        envelopeId: randomUUID(),
        kind: 'application',
        payload: randomBytes(32).toString('base64'),
      },
    });
    expect(charlieSendRes.status()).toBe(403);
    expect(((await charlieSendRes.json()) as { code?: string }).code).toBe('NOT_A_MEMBER');

    const postRemovalGroupRow = await queryGroupRow(groupId);
    expect(postRemovalGroupRow.epoch).toBeGreaterThan(preRemovalGroupRow.epoch);
    expect(postRemovalGroupRow.meta_version).toBeGreaterThan(preRemovalGroupRow.meta_version);
    expect(Buffer.compare(postRemovalGroupRow.encrypted_metadata, preRemovalGroupRow.encrypted_metadata)).not.toBe(0);

    // Direct crypto verification via real wt_crypto WASM: decrypting the post-removal rotated metadata blob with a non-rotated key fails AEAD auth.
    const wasmPkgDir = resolve(__dirname, '../../../libs/client/crypto/core/wasm/pkg');
    const wasmDecryptCheck = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { readFileSync } from 'node:fs';
        import * as wasm from ${JSON.stringify(pathToFileURL(join(wasmPkgDir, 'wt_crypto.js')).href)};
        wasm.initSync(readFileSync(${JSON.stringify(join(wasmPkgDir, 'wt_crypto_bg.wasm'))}));
        const key = Buffer.from(${JSON.stringify(randomBytes(32).toString('base64'))}, 'base64');
        const ct = Buffer.from(${JSON.stringify(postRemovalGroupRow.encrypted_metadata.toString('base64'))}, 'base64');
        try {
          wasm.decrypt_group_metadata(new Uint8Array(key), ${JSON.stringify(groupId)}, ${postRemovalGroupRow.meta_version}, new Uint8Array(ct));
          process.exit(2);
        } catch {
          process.exit(0);
        }
        `,
      ],
      { encoding: 'utf8' },
    );
    expect(wasmDecryptCheck.status, `WASM AEAD decrypt must reject non-rotated key: ${wasmDecryptCheck.stderr}`).toBe(0);

    // Verify Charlie's device has zero pending post-removal envelopes in messaging.mailbox.
    const poolCheck = db();
    try {
      const { rows } = await poolCheck.query<{ count: string }>(
        'select count(*)::text as count from messaging.mailbox where device_id = $1 and conversation_id = $2',
        [charlie.deviceId, groupId],
      );
      expect(Number(rows[0]!.count)).toBe(0);
    } finally {
      await poolCheck.end();
    }

    // =========================================================================
    // SCENARIO C: Invite link (/g/<token>#<metaKey>) -> Dave previews & joins via External Commit -> Alice revokes -> Eve gets 410 INVITE_REVOKED
    // =========================================================================
    await aliceChat.getByTestId('chat-group-header').click();
    await expect(alice.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId('group-info-invite-create').click();
    const inviteUrlEl = alice.page.getByTestId('group-info-invite-url');
    await expect(inviteUrlEl).toBeVisible({ timeout: 15_000 });
    const inviteUrl = ((await inviteUrlEl.textContent()) ?? '').trim();
    expect(inviteUrl).toMatch(/\/g\/[^#]+#.+/);
    const inviteTokenMatch = inviteUrl.match(/\/g\/([^#]+)#(.+)$/);
    expect(inviteTokenMatch).not.toBeNull();
    const inviteToken = decodeURIComponent(inviteTokenMatch![1]!);
    const inviteMetaKeyFragment = inviteTokenMatch![2]!;
    expect(inviteMetaKeyFragment.length).toBeGreaterThan(20);

    // Confirm #metaKey fragment is never sent in any HTTP request when Dave opens the invite link.
    const leakedFragmentRequests: string[] = [];
    dave.page.on('request', (req) => {
      if (req.url().includes(inviteMetaKeyFragment)) {
        leakedFragmentRequests.push(req.url());
      }
    });

    // Dave opens the invite link and sees locally decrypted "After Removal" BEFORE tapping Join.
    await dave.page.goto(inviteUrl);
    await expect(dave.page.getByTestId('join-invite-preview')).toBeVisible({ timeout: 20_000 });
    await expect(dave.page.getByTestId('join-invite-title')).toHaveText(GROUP_TITLE_RENAMED);
    await expect(dave.page.getByTestId('join-invite-description')).toHaveText(GROUP_DESC_RENAMED);
    expect(leakedFragmentRequests).toEqual([]);

    // Dave joins via External Commit.
    await dave.page.getByTestId('join-invite-submit').click();
    const daveChat = dave.page.getByTestId('chat-screen');
    await expect(daveChat).toBeVisible({ timeout: 25_000 });
    await expect(daveChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_RENAMED, { timeout: 15_000 });
    await expect(daveChat.getByTestId('chat-group-member-count')).toContainText('3 members', { timeout: 15_000 });

    // Dave exchanges E2EE messages with Alice and Bob on the post-External-Commit epoch.
    await sendTextMessage(dave.page, MSG_DAVE_1);

    // Return Alice to chat and verify Alice & Bob both decrypt Dave's message.
    await alice.page.getByTestId('group-info-back').click();
    await expect(aliceChat).toBeVisible({ timeout: 15_000 });
    await expect(aliceChat.getByTestId('chat-messages').getByText(MSG_DAVE_1)).toBeVisible({ timeout: 25_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_DAVE_1)).toBeVisible({ timeout: 25_000 });

    // Alice replies to Dave; Dave decrypts Alice's message.
    await sendTextMessage(alice.page, MSG_ALICE_TO_DAVE);
    await expect(daveChat.getByTestId('chat-messages').getByText(MSG_ALICE_TO_DAVE)).toBeVisible({ timeout: 25_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(MSG_ALICE_TO_DAVE)).toBeVisible({ timeout: 25_000 });

    // Alice revokes the invite link.
    await aliceChat.getByTestId('chat-group-header').click();
    await expect(alice.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId('group-info-invite-revoke').click();
    await expect(alice.page.getByTestId('group-info-invite-revoke')).toBeHidden({ timeout: 20_000 });

    // Close Charlie's context (max 4 active browser contexts) and sign up unauthorized Eve to test 410 INVITE_REVOKED.
    expect(charlie.problems).toEqual([]);
    await charlie.context.close();
    eve = await signUpUser(browser, request, PHONE_EVE);

    const evePreviewRes = await request.get(`${BASE}/v1/groups/invites/${encodeURIComponent(inviteToken)}`, {
      headers: authHeaders(eve),
    });
    expect(evePreviewRes.status()).toBe(410);
    expect(((await evePreviewRes.json()) as { code?: string }).code).toBe('INVITE_REVOKED');

    await eve.page.goto(inviteUrl);
    await expect(eve.page.getByTestId('join-invite-error')).toBeVisible({ timeout: 15_000 });

    // =========================================================================
    // SCENARIO D: Non-Admin Bob 403 ADMIN_REQUIRED & 403 USE_GROUPS_API;
    //             Alice promotes/demotes Bob, then leaves as sole Admin -> Bob auto-promoted & manages group
    // =========================================================================
    const currentGroupRow = await queryGroupRow(groupId);

    // Non-Admin Bob is blocked from Admin endpoints with 403 ADMIN_REQUIRED.
    const bobEditMetaRes = await request.put(`${BASE}/v1/groups/${encodeURIComponent(groupId)}/metadata`, {
      headers: authHeaders(bob),
      data: {
        expectedMetaVersion: currentGroupRow.meta_version,
        encryptedMetadata: randomBytes(32).toString('base64'),
      },
    });
    expect(bobEditMetaRes.status()).toBe(403);
    expect(((await bobEditMetaRes.json()) as { code?: string }).code).toBe('ADMIN_REQUIRED');

    const bobInviteRes = await request.post(`${BASE}/v1/groups/${encodeURIComponent(groupId)}/invites`, {
      headers: authHeaders(bob),
      data: {},
    });
    expect(bobInviteRes.status()).toBe(403);
    expect(((await bobInviteRes.json()) as { code?: string }).code).toBe('ADMIN_REQUIRED');

    const bobRoleRes = await request.patch(
      `${BASE}/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(dave.accountId)}/role`,
      {
        headers: authHeaders(bob),
        data: { role: 'ADMIN' },
      },
    );
    expect(bobRoleRes.status()).toBe(403);
    expect(((await bobRoleRes.json()) as { code?: string }).code).toBe('ADMIN_REQUIRED');

    // Non-Admin Bob (and any direct client) is blocked from bypassing svc-groups via POST /v1/conversations/:id/commits (403 USE_GROUPS_API).
    const bobBypassRes = await request.post(`${BASE}/v1/conversations/${encodeURIComponent(groupId)}/commits`, {
      headers: authHeaders(bob),
      data: {
        expectedEpoch: currentGroupRow.epoch,
        envelopeId: randomUUID(),
        commitPayload: randomBytes(32).toString('base64'),
      },
    });
    expect(bobBypassRes.status()).toBe(403);
    expect(((await bobBypassRes.json()) as { code?: string }).code).toBe('USE_GROUPS_API');

    // Bob's Group Info screen hides Admin controls while he is a MEMBER.
    await bobChat.getByTestId('chat-group-header').click();
    await expect(bob.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await expect(bob.page.getByTestId('group-info-edit-toggle')).toBeHidden();
    await expect(bob.page.getByTestId('group-info-invite-create')).toBeHidden();
    await bob.page.getByTestId('group-info-back').click();
    await expect(bobChat).toBeVisible({ timeout: 15_000 });

    // Alice promotes Bob to ADMIN, confirms badge appears, then demotes Bob back to MEMBER so Alice is sole Admin.
    await alice.page.getByTestId(`group-info-promote-${bob.accountId}`).click();
    await expect(alice.page.getByTestId(`group-info-admin-badge-${bob.accountId}`)).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId(`group-info-demote-${bob.accountId}`).click();
    await expect(alice.page.getByTestId(`group-info-admin-badge-${bob.accountId}`)).toBeHidden({ timeout: 15_000 });

    // Alice leaves as sole Admin while Bob (joined earlier) and Dave remain -> Bob is auto-promoted to ADMIN.
    await alice.page.getByTestId('group-info-leave').click();
    await expect(alice.page.getByTestId('group-info-screen')).toBeHidden({ timeout: 20_000 });
    await expect(alice.page.getByTestId('conversations-screen').last()).toBeVisible({ timeout: 20_000 });

    // Bob receives the leave Commit + refreshed group state, opens Group Info, sees Admin controls, and renames the group.
    await expect(bobChat.getByTestId('chat-group-member-count')).toContainText('2 members', { timeout: 25_000 });
    await bobChat.getByTestId('chat-group-header').click();
    await expect(bob.page.getByTestId('group-info-screen')).toBeVisible({ timeout: 15_000 });
    await expect(bob.page.getByTestId(`group-info-admin-badge-${bob.accountId}`)).toBeVisible({ timeout: 20_000 });
    await expect(bob.page.getByTestId('group-info-edit-toggle')).toBeVisible({ timeout: 15_000 });

    await bob.page.getByTestId('group-info-edit-toggle').click();
    await bob.page.getByTestId('group-info-edit-title-input').fill(GROUP_TITLE_BOB_ADMIN);
    await bob.page.getByTestId('group-info-edit-save').click();
    await expect(bob.page.getByTestId('group-info-title')).toHaveText(GROUP_TITLE_BOB_ADMIN, { timeout: 15_000 });

    // Dave sees Bob's Admin rename.
    await expect(daveChat.getByTestId('chat-peer-name')).toHaveText(GROUP_TITLE_BOB_ADMIN, { timeout: 25_000 });

    // =========================================================================
    // SCENARIO E: Zero-plaintext sweep across Postgres (groups.*, messaging.*), IndexedDB, and all 10 service logs
    // =========================================================================
    const forbiddenPlaintext = [
      PROFILE_NAME_ALICE,
      GROUP_TITLE_INITIAL,
      GROUP_DESC_INITIAL,
      GROUP_TITLE_RENAMED,
      GROUP_DESC_RENAMED,
      GROUP_TITLE_BOB_ADMIN,
      MSG_ALICE_1,
      MSG_BOB_1,
      MSG_CHARLIE_1,
      MSG_POST_REMOVAL,
      MSG_DAVE_1,
      MSG_ALICE_TO_DAVE,
      IMG_FILENAME,
      IMG_EXIF_SENTINEL,
      inviteMetaKeyFragment,
    ];

    const groupsDbDump = await dumpSchemaText('groups');
    expect(groupsDbDump.length).toBeGreaterThan(0);
    for (const token of forbiddenPlaintext) {
      expect(groupsDbDump, `Postgres groups schema must not contain ${token}`).not.toContain(token);
    }

    const messagingDbDump = await dumpSchemaText('messaging');
    expect(messagingDbDump.length).toBeGreaterThan(0);
    for (const token of forbiddenPlaintext) {
      expect(messagingDbDump, `Postgres messaging schema must not contain ${token}`).not.toContain(token);
    }

    // Raw IndexedDB sweep on Bob (`wisetalk-messages` and `wisetalk-media`).
    const rawIdb = await bob.page.evaluate(async () => {
      const readDb = (dbName: string, stores: string[]) =>
        new Promise<Array<{ db: string; store: string; sealed: boolean; text: string }>>((done, fail) => {
          const open = indexedDB.open(dbName);
          open.onerror = () => fail(open.error);
          open.onsuccess = () => {
            const idb = open.result;
            const existingStores = stores.filter((s) => idb.objectStoreNames.contains(s));
            if (existingStores.length === 0) {
              done([]);
              return;
            }
            const tx = idb.transaction(existingStores, 'readonly');
            const out: Array<{ db: string; store: string; sealed: boolean; text: string }> = [];
            let pending = existingStores.length;
            for (const storeName of existingStores) {
              const req = tx.objectStore(storeName).getAll();
              req.onerror = () => fail(req.error);
              req.onsuccess = () => {
                for (const val of req.result as Array<{ iv?: Uint8Array; ct?: Uint8Array }>) {
                  let ctAscii = '';
                  if (val.ct instanceof Uint8Array) {
                    const limit = Math.min(val.ct.byteLength, 4096);
                    for (let i = 0; i < limit; i += 1) ctAscii += String.fromCharCode(val.ct[i]!);
                  }
                  out.push({
                    db: dbName,
                    store: storeName,
                    sealed: val.iv instanceof Uint8Array && val.ct instanceof Uint8Array,
                    text: `${Object.keys(val).join(',')}:${ctAscii}`,
                  });
                }
                pending -= 1;
                if (pending === 0) done(out);
              };
            }
          };
        });

      const messagesRecords = await readDb('wisetalk-messages', ['conversations', 'messages', 'pre_welcome']);
      const mediaRecords = await readDb('wisetalk-media', ['entries']);
      return { messagesRecords, mediaRecords };
    });

    expect(rawIdb.messagesRecords.length).toBeGreaterThanOrEqual(5);
    expect(rawIdb.messagesRecords.every((r) => r.sealed)).toBe(true);
    expect(rawIdb.mediaRecords.length).toBeGreaterThanOrEqual(1);
    expect(rawIdb.mediaRecords.every((r) => r.sealed)).toBe(true);

    for (const rec of [...rawIdb.messagesRecords, ...rawIdb.mediaRecords]) {
      for (const token of forbiddenPlaintext) {
        expect(rec.text, `raw IndexedDB ${rec.db}/${rec.store} must not contain ${token}`).not.toContain(token);
      }
    }

    assertLogsContainNone(forbiddenPlaintext);

    await bob.page.screenshot({ path: join(ARTIFACTS, 'bob-groups-final.png') });
    await dave.page.screenshot({ path: join(ARTIFACTS, 'dave-groups-final.png') });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
    expect(dave.problems).toEqual([]);
    expect(eve.problems).toEqual([]);
  } finally {
    await Promise.allSettled([
      alice.context.close(),
      bob.context.close(),
      charlie.context.close(),
      dave.context.close(),
      eve?.context.close(),
    ]);
  }
});

test('a person added to an existing group sees the group, not a direct chat, even when the server records the member after delivering the Welcome', async ({
  browser,
  request,
}) => {
  const alice = await signUpUser(browser, request, PHONE_ADDING);
  const bob = await signUpUser(browser, request, PHONE_FIRST_MEMBER);
  const charlie = await signUpUser(browser, request, PHONE_ADDED);
  const pool = db();

  try {
    await discoverAndStartDm(alice, PHONE_FIRST_MEMBER, bob.accountId);
    await discoverAndStartDm(alice, PHONE_ADDED, charlie.accountId);

    await alice.page.getByTestId('new-group-button').click();
    await alice.page.getByTestId('create-group-title-input').fill('Late Record');
    await alice.page.getByTestId(`create-group-contact-${bob.accountId}`).click();
    await alice.page.getByTestId('create-group-submit').click();
    const aliceChat = alice.page.getByTestId('chat-screen');
    await expect(aliceChat.getByTestId('chat-group-member-count')).toContainText('2 members', { timeout: 20_000 });
    const groupId = decodeURIComponent(alice.page.url().match(/\/chat\/([^/?#]+)/)![1]!);

    // svc-groups records the new member after svc-messaging has delivered the Welcome. Stretch that gap, so
    // Charlie's client always asks for the group before the record exists.
    await pool.query(`
      create function groups.e2e_delay_member() returns trigger language plpgsql as
        $$ begin perform pg_sleep(0.6); return new; end $$;
      create trigger e2e_delay_member before insert on groups.members
        for each row execute function groups.e2e_delay_member();`);

    await aliceChat.getByTestId('chat-group-header').click();
    await alice.page.getByTestId('group-info-add-member-toggle').click();
    await alice.page.getByTestId(`group-info-add-candidate-${charlie.accountId}`).click();
    await alice.page.getByTestId('group-info-add-member-submit').click();
    await expect(alice.page.getByTestId('group-info-member-count')).toContainText('3 members', { timeout: 20_000 });

    const groupItem = charlie.page.getByTestId(`conversation-item-${groupId}`);
    await expect(groupItem).toContainText('Late Record', { timeout: 25_000 });
    // The direct chat with Alice stays a separate conversation.
    await expect(charlie.page.getByTestId('conversations-list').getByRole('button')).toHaveCount(2);
    await groupItem.click();
    const charlieChat = charlie.page.getByTestId('chat-screen');
    await expect(charlieChat.getByTestId('chat-group-member-count')).toContainText('3 members', { timeout: 15_000 });

    await sendTextMessage(charlie.page, 'Hello from the added member');
    await alice.page.getByTestId('group-info-back').click();
    await expect(aliceChat.getByTestId('chat-messages').getByText('Hello from the added member')).toBeVisible({
      timeout: 25_000,
    });
    await sendTextMessage(alice.page, 'Welcome to the group');
    await expect(charlieChat.getByTestId('chat-messages').getByText('Welcome to the group')).toBeVisible({
      timeout: 25_000,
    });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
    expect(charlie.problems).toEqual([]);
  } finally {
    await pool.query('drop function if exists groups.e2e_delay_member() cascade').catch(() => undefined);
    await pool.end();
    await Promise.allSettled([alice.context.close(), bob.context.close(), charlie.context.close()]);
  }
});

test('an invitation whose group request fails leaves the direct chat alone and opens as a group once requests work', async ({
  browser,
  request,
}) => {
  const alice = await signUpUser(browser, request, PHONE_INVITING);
  const bob = await signUpUser(browser, request, PHONE_SECOND_MEMBER);
  const charlie = await signUpUser(browser, request, PHONE_CUT_OFF);

  try {
    await discoverAndStartDm(alice, PHONE_SECOND_MEMBER, bob.accountId);
    await discoverAndStartDm(alice, PHONE_CUT_OFF, charlie.accountId);
    const conversations = charlie.page.getByTestId('conversations-list').getByRole('button');
    await expect(conversations).toHaveCount(1, { timeout: 25_000 });

    let failedRequests = 0;
    await charlie.page.route(/\/v1\/groups\/[^/?]+$/, async (route) => {
      failedRequests += 1;
      await route.abort();
    });

    await alice.page.getByTestId('new-group-button').click();
    await alice.page.getByTestId('create-group-title-input').fill('Cut Off');
    await alice.page.getByTestId(`create-group-contact-${bob.accountId}`).click();
    await alice.page.getByTestId(`create-group-contact-${charlie.accountId}`).click();
    await alice.page.getByTestId('create-group-submit').click();
    const aliceChat = alice.page.getByTestId('chat-screen');
    await expect(aliceChat.getByTestId('chat-group-member-count')).toContainText('3 members', { timeout: 20_000 });
    const groupId = decodeURIComponent(alice.page.url().match(/\/chat\/([^/?#]+)/)![1]!);
    await sendTextMessage(alice.page, 'Sent while Charlie was cut off');

    await expect.poll(() => failedRequests, { timeout: 25_000 }).toBeGreaterThan(0);
    await charlie.page.waitForTimeout(1_000);
    await expect(conversations).toHaveCount(1);

    await charlie.page.unroute(/\/v1\/groups\/[^/?]+$/);
    const groupItem = charlie.page.getByTestId(`conversation-item-${groupId}`);
    await expect(groupItem).toContainText('Cut Off', { timeout: 40_000 });
    await expect(conversations).toHaveCount(2);
    await groupItem.click();
    const charlieChat = charlie.page.getByTestId('chat-screen');
    await expect(charlieChat.getByTestId('chat-messages').getByText('Sent while Charlie was cut off')).toBeVisible({
      timeout: 25_000,
    });
    await sendTextMessage(charlie.page, 'Back again');
    await expect(aliceChat.getByTestId('chat-messages').getByText('Back again')).toBeVisible({ timeout: 25_000 });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
    expect(charlie.problems).toEqual([]);
  } finally {
    await Promise.allSettled([alice.context.close(), bob.context.close(), charlie.context.close()]);
  }
});
