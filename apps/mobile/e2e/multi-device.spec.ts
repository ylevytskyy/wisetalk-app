import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

const PHONE_ALICE = '+380509911001';
const PHONE_BOB = '+380509911002';
const PHONE_CAROL = '+380509911003';

const MSG_HISTORY = 'M9_DM_HISTORY_SECRET_9001';
const MSG_LIVE_BOB = 'M9_LIVE_FROM_BOB_9002';
const MSG_REPLY_LINKED = 'M9_REPLY_FROM_LINKED_9003';
const MSG_POST_UNLINK = 'M9_POST_UNLINK_SECRET_9004';

const db = () => createE2eAdminPool(process.env['GROUPS_E2E_POSTGRES_URL']);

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
): Promise<SignedUpUser> {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 840 } });
  const page = await context.newPage();
  const problems = watch(page);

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

async function sendTextMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByTestId('chat-composer');
  await expect(composer).toBeVisible({ timeout: 15_000 });
  await composer.getByRole('textbox', { name: 'Message' }).fill(text);
  await composer.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('chat-messages').getByText(text)).toBeVisible({ timeout: 20_000 });
}

/** How many records the app keeps in the message store of this browser profile. */
async function storedRecords(page: Page): Promise<number> {
  return await page.evaluate(
    async () =>
      await new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('wisetalk-messages');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['conversations', 'messages'], 'readonly');
          const counts = [tx.objectStore('conversations').count(), tx.objectStore('messages').count()];
          tx.oncomplete = () => {
            db.close();
            resolve(counts.reduce((sum, c) => sum + c.result, 0));
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

test('M9 Multi-device: QR linking, 30-day E2EE history transfer, >=768px split-pane, live sync, and instant unlink revocation', async ({
  browser,
  request,
}) => {
  expect(BASE).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  const alice = await signUpUser(browser, request, PHONE_ALICE);
  const bob = await signUpUser(browser, request, PHONE_BOB);

  // 1. Alice Primary discovers Bob and sends a pre-link history message.
  await alice.page.getByTestId('nav-contacts').click();
  await expect(alice.page.getByTestId('contacts-screen')).toBeVisible();
  await alice.page.getByTestId('contacts-phone-input').fill(PHONE_BOB);
  await alice.page.getByTestId('contacts-discover-btn').click();
  const startBtn = alice.page.getByTestId(`contact-start-chat-${bob.accountId}`);
  await expect(startBtn).toBeVisible({ timeout: 15_000 });
  await startBtn.click();
  await expect(alice.page.getByTestId('chat-screen')).toBeVisible();

  await sendTextMessage(alice.page, MSG_HISTORY);

  // Bob receives the history message so both sides have an active DM.
  await expect(bob.page.getByText(MSG_HISTORY)).toBeVisible({ timeout: 15_000 });

  // Navigate Alice Primary back to home -> settings -> Linked Devices.
  await alice.page.getByTestId('chat-back').click();
  await expect(alice.page.getByTestId('conversations-screen')).toBeVisible();
  await alice.page.getByTestId('nav-settings').click();
  await expect(alice.page.getByTestId('open-linked-devices-button')).toBeVisible();
  await alice.page.getByTestId('open-linked-devices-button').click();
  await expect(alice.page.getByTestId('linked-devices-screen')).toBeVisible();

  // 2. Alice Linked Web (desktop 1280x800 viewport) opens /phone -> Link a device -> displays QR + link code.
  const linkedCtx = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 } });
  const linkedPage = await linkedCtx.newPage();
  const linkedProblems = watch(linkedPage, [/DEVICE_REVOKED/, /UNAUTHENTICATED/]);

  await linkedPage.goto(`${BASE}/phone`);
  await expect(linkedPage.getByTestId('open-link-device-button')).toBeVisible();
  await linkedPage.getByTestId('open-link-device-button').click();
  await expect(linkedPage.getByTestId('link-device-auth-screen')).toBeVisible();
  await expect(linkedPage.getByTestId('link-device-qr')).toBeVisible({ timeout: 10_000 });
  await expect(linkedPage.getByTestId('link-code-value')).toBeVisible({ timeout: 10_000 });

  const linkUri = ((await linkedPage.getByTestId('link-code-value').textContent()) ?? '').trim();
  expect(linkUri).toMatch(/^wisetalk:\/\/link\?s=/);

  // 3. Alice Primary pastes the link URI and approves linking.
  await alice.page.getByTestId('link-uri-input').fill(linkUri);
  await alice.page.getByTestId('approve-link-button').click();
  await expect(alice.page.getByTestId('devices-feedback')).toBeVisible({ timeout: 15_000 });

  // 4. Alice Linked Web completes linking, enters 2-column split-pane (>= 768px), and receives 30-day history.
  await expect(linkedPage.getByTestId('split-pane-layout')).toBeVisible({ timeout: 20_000 });
  await expect(linkedPage.getByTestId('split-pane-rail')).toBeVisible();
  await expect(linkedPage.getByTestId('split-pane-empty')).toBeVisible();

  // Transferred DM with Bob appears in the left rail; clicking it opens the right detail pane with MSG_HISTORY.
  await expect(linkedPage.getByText(MSG_HISTORY)).toBeVisible({ timeout: 25_000 });
  await linkedPage.getByTestId('split-pane-rail').getByText(MSG_HISTORY).click();
  await expect(linkedPage.getByTestId('chat-screen')).toBeVisible({ timeout: 10_000 });
  await expect(linkedPage.getByTestId('split-pane-detail').getByText(MSG_HISTORY)).toBeVisible({ timeout: 10_000 });

  // Verify transfer blob was deleted on ack in Postgres.
  const pool = db();
  let linkedDeviceId = '';
  try {
    await expect
      .poll(
        async () => {
          const { rows } = await pool.query<{ c: string }>('select count(*) as c from media.transfer_blobs');
          return Number(rows[0]!.c);
        },
        { timeout: 15_000 },
      )
      .toBe(0);

    const { rows: devRows } = await pool.query<{ id: string }>(
      'select id from identity.devices where account_id = $1 and slot = 1 and revoked_at is null',
      [alice.accountId],
    );
    expect(devRows).toHaveLength(1);
    linkedDeviceId = devRows[0]!.id;

    // 5. Reload Linked Web: HttpOnly refresh cookie + encrypted IndexedDB preserve session & history!
    await linkedPage.reload();
    await expect(linkedPage.getByTestId('split-pane-layout')).toBeVisible({ timeout: 20_000 });
    await expect(linkedPage.getByTestId('split-pane-detail').getByText(MSG_HISTORY)).toBeVisible({ timeout: 15_000 });

    // 6. Live multi-device sync: Bob sends MSG_LIVE_BOB -> both Alice Primary and Alice Linked Web decrypt it.
    await bob.page.getByText(MSG_HISTORY).click();
    await expect(bob.page.getByTestId('chat-screen')).toBeVisible();
    await sendTextMessage(bob.page, MSG_LIVE_BOB);

    await expect(linkedPage.getByTestId('split-pane-detail').getByText(MSG_LIVE_BOB)).toBeVisible({ timeout: 15_000 });

    // Alice Linked Web replies MSG_REPLY_LINKED -> Bob receives it.
    await sendTextMessage(linkedPage, MSG_REPLY_LINKED);
    await expect(bob.page.getByTestId('chat-messages').getByText(MSG_REPLY_LINKED)).toBeVisible({ timeout: 15_000 });

    // 7. Unlink & immediate revocation (Foundation DoD #4 + ADR 0008):
    // Alice Primary unlinks Linked Web from LinkedDevicesScreen.
    await expect(alice.page.getByTestId(`device-item-${linkedDeviceId}-unlink`)).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId(`device-item-${linkedDeviceId}-unlink`).click();

    // Linked Web disconnects immediately via `auth.revoked`, wipes local storage, and redirects to /phone!
    await expect(linkedPage.getByTestId('phone-input')).toBeVisible({ timeout: 15_000 });

    // Revoked device's KeyPackages and Mailbox rows are purged.
    await expect
      .poll(
        async () => {
          const { rows } = await pool.query<{ c: string }>('select count(*) as c from keys.key_packages where device_id = $1', [
            linkedDeviceId,
          ]);
          return Number(rows[0]!.c);
        },
        { timeout: 15_000 },
      )
      .toBe(0);

    // Bob sends post-unlink message -> Alice Primary receives it, revoked device has 0 mailbox rows.
    await sendTextMessage(bob.page, MSG_POST_UNLINK);

    await alice.page.getByTestId('devices-back-button').click();
    await alice.page.getByTestId('settings-back').click();
    await expect(alice.page.getByTestId('conversations-screen').getByText(MSG_POST_UNLINK).first()).toBeVisible({
      timeout: 15_000,
    });

    const { rows: mailboxAfter } = await pool.query<{ c: string }>(
      'select count(*) as c from messaging.mailbox where device_id = $1',
      [linkedDeviceId],
    );
    expect(Number(mailboxAfter[0]!.c)).toBe(0);

    // 8. Revoked while closed: a second Linked Web gets the history, is closed, unlinked, and has none of it when opened again.
    await alice.page.getByTestId('nav-settings').click();
    await alice.page.getByTestId('open-linked-devices-button').click();
    await linkedPage.getByTestId('open-link-device-button').click();
    await expect(linkedPage.getByTestId('link-code-value')).toBeVisible({ timeout: 10_000 });
    const secondUri = ((await linkedPage.getByTestId('link-code-value').textContent()) ?? '').trim();
    await alice.page.getByTestId('link-uri-input').fill(secondUri);
    await alice.page.getByTestId('approve-link-button').click();
    await expect(linkedPage.getByText(MSG_POST_UNLINK).first()).toBeVisible({ timeout: 30_000 });
    expect(await storedRecords(linkedPage)).toBeGreaterThan(0);
    const { rows: secondRows } = await pool.query<{ id: string }>(
      'select id from identity.devices where account_id = $1 and slot > 0 and revoked_at is null',
      [alice.accountId],
    );
    expect(secondRows).toHaveLength(1);
    const secondDeviceId = secondRows[0]!.id;

    await linkedPage.close();
    await expect(alice.page.getByTestId(`device-item-${secondDeviceId}-unlink`)).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId(`device-item-${secondDeviceId}-unlink`).click();
    await expect
      .poll(async () => (await pool.query('select 1 from identity.devices where id = $1 and revoked_at is not null', [secondDeviceId])).rowCount, { timeout: 15_000 })
      .toBe(1);

    const reopened = await linkedCtx.newPage();
    await reopened.goto(`${BASE}/`);
    await expect(reopened.getByTestId('phone-input')).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => await storedRecords(reopened), { timeout: 15_000 }).toBe(0);

    // 9. Bob's session only runs out: his history stays, until another person signs in in the same browser.
    await bob.page.goto('about:blank');
    await pool.query('update identity.refresh_tokens set revoked_at = now() where device_id = $1', [bob.deviceId]);
    await bob.page.goto(`${BASE}/`);
    await expect(bob.page.getByTestId('phone-input')).toBeVisible({ timeout: 20_000 });
    expect(await storedRecords(bob.page)).toBeGreaterThan(0);
    await bob.page.getByTestId('phone-input').fill(PHONE_CAROL);
    await bob.page.getByTestId('phone-submit').click();
    await expect(bob.page.getByTestId('code-screen')).toBeVisible();
    await bob.page.getByTestId('code-input').fill(await readOtpCode(request, PHONE_CAROL));
    await bob.page.getByTestId('code-submit').click();
    await expect(bob.page.getByTestId('pin-skip')).toBeVisible();
    await bob.page.getByTestId('pin-skip').click();
    await expect(bob.page.getByTestId('home-screen')).toBeVisible();
    await expect(bob.page.getByText(MSG_POST_UNLINK)).toHaveCount(0);
    expect(await storedRecords(bob.page)).toBe(0);

    // 10. Zero-plaintext leak check across Postgres and all 10 service logs.
    const sentinels = [MSG_HISTORY, MSG_LIVE_BOB, MSG_REPLY_LINKED, MSG_POST_UNLINK];
    const { rows: mailPayloads } = await pool.query<{ payload: Buffer }>('select payload from messaging.mailbox');
    for (const row of mailPayloads) {
      const text = row.payload.toString('utf8');
      for (const s of sentinels) expect(text).not.toContain(s);
    }
    for (const logPath of SERVICE_LOG_PATHS) {
      if (!existsSync(logPath)) continue;
      const logContent = readFileSync(logPath, 'utf8');
      for (const s of sentinels) {
        expect(logContent, `sentinel ${s} leaked in ${logPath}`).not.toContain(s);
      }
    }
  } finally {
    await pool.end();
    await linkedCtx.close();
    await alice.context.close();
    await bob.context.close();
  }

  expect(alice.problems).toEqual([]);
  expect(bob.problems).toEqual([]);
  expect(linkedProblems).toEqual([]);
});
