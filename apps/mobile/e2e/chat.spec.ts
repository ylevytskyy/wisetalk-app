import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { createE2eAdminPool } from './db';

const BASE = process.env['CHAT_E2E_BASE_URL'] ?? '';
const ARTIFACTS = process.env['CHAT_E2E_ARTIFACTS'] ?? resolve(__dirname, '../../../.workspace/logs/chat-e2e');

const SENTINEL_ONLINE = 'SENTINEL_M4_ONLINE_MSG_7711';
const SENTINEL_OFFLINE = 'SENTINEL_M4_OFFLINE_MSG_8822';
const SENTINEL_OFFLINE_FIRST = 'SENTINEL_M4_BACKLOG_MSG_8811';
const SENTINEL_NOREAD = 'SENTINEL_M4_NOREAD_MSG_9933';

const PHONE_ALICE = '+380507711001';
const PHONE_BOB = '+380507711002';
const PHONE_UNREGISTERED = '+380507711099';

const SERVICE_LOGS = ['svc-identity.log', 'svc-keys.log', 'svc-contacts.log', 'svc-messaging.log', 'svc-groups.log', 'realtime.log', 'edge.log'];

const db = () => createE2eAdminPool(process.env['CHAT_E2E_ADMIN_DB_URL']);

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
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
): Promise<{ context: BrowserContext; page: Page; problems: string[]; accountId: string; deviceId: string }> {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 800 } });
  const page = await context.newPage();
  const problems = watch(page);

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

  const pool = db();
  let accountId: string;
  try {
    const { rows } = await pool.query<{ account_id: string }>('select account_id from identity.devices where id = $1', [deviceId]);
    expect(rows).toHaveLength(1);
    accountId = rows[0]!.account_id;
  } finally {
    await pool.end();
  }

  return { context, page, problems, accountId, deviceId };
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

async function countMailboxRows(deviceId?: string): Promise<number> {
  const pool = db();
  try {
    const res =
      deviceId === undefined
        ? await pool.query<{ n: string }>('select count(*) as n from messaging.mailbox')
        : await pool.query<{ n: string }>('select count(*) as n from messaging.mailbox where device_id = $1', [deviceId]);
    return Number(res.rows[0]?.n ?? 0);
  } finally {
    await pool.end();
  }
}

function assertLogsContainNone(sentinels: readonly string[]): void {
  for (const file of SERVICE_LOGS) {
    const fullPath = join(ARTIFACTS, file);
    if (!existsSync(fullPath)) continue;
    const content = readFileSync(fullPath, 'utf8');
    for (const sentinel of sentinels) {
      expect(content, `${file} must not contain sentinel ${sentinel}`).not.toContain(sentinel);
    }
  }
}

mkdirSync(ARTIFACTS, { recursive: true });

test('M4 E2EE 1:1 chat: OPRF discovery, online/offline delivery, receipts, typing, presence, privacy toggles, and encrypted persistence', async ({
  browser,
  request,
}) => {
  const alice = await signUpUser(browser, request, PHONE_ALICE);
  const bob = await signUpUser(browser, request, PHONE_BOB);

  try {
    // --- DoD 1: OPRF Contact Discovery & zero plaintext phone leaks ---
    await alice.page.getByTestId('nav-contacts').click();
    await expect(alice.page.getByTestId('contacts-screen')).toBeVisible();

    // Unregistered +380 number -> empty state.
    await alice.page.getByTestId('contacts-phone-input').fill(PHONE_UNREGISTERED);
    await alice.page.getByTestId('contacts-discover-btn').click();
    await expect(alice.page.getByTestId('contacts-empty')).toBeVisible();

    // Registered Bob number -> Bob appears with start-chat action.
    await alice.page.getByTestId('contacts-phone-input').fill(PHONE_BOB);
    await alice.page.getByTestId('contacts-discover-btn').click();
    const startChatBtn = alice.page.getByTestId(`contact-start-chat-${bob.accountId}`);
    await expect(startChatBtn).toBeVisible();

    // Contacts schema dump & service logs hold zero plaintext phone numbers.
    const contactsDump = await dumpSchemaText('contacts');
    expect(contactsDump).not.toContain(PHONE_ALICE);
    expect(contactsDump).not.toContain(PHONE_BOB);
    expect(contactsDump).not.toContain(PHONE_UNREGISTERED);
    assertLogsContainNone([PHONE_ALICE, PHONE_BOB, PHONE_UNREGISTERED]);

    // --- DoD 2 (part 1): Online E2EE messaging over realtime WS ---
    await startChatBtn.click();
    const aliceChat = alice.page.getByTestId('chat-screen');
    const aliceComposer = aliceChat.getByTestId('chat-composer');
    await expect(aliceChat).toBeVisible();

    await aliceComposer.getByRole('textbox', { name: 'Message' }).fill(SENTINEL_ONLINE);
    await aliceComposer.getByRole('button', { name: 'Send' }).click();
    await expect(aliceChat.getByTestId('chat-messages').getByText(SENTINEL_ONLINE)).toBeVisible();

    // Bob (online on /home) receives the conversation & message live over realtime WS.
    const bobConvList = bob.page.getByTestId('conversations-list');
    await expect(bobConvList).toBeVisible({ timeout: 15_000 });
    await expect(bobConvList.getByText(SENTINEL_ONLINE)).toBeVisible({ timeout: 15_000 });
    await bobConvList.getByText(SENTINEL_ONLINE).click();
    const bobChat = bob.page.getByTestId('chat-screen');
    await expect(bobChat).toBeVisible();
    await expect(bobChat.getByTestId('chat-messages').getByText(SENTINEL_ONLINE)).toBeVisible();

    // --- DoD 5 (part 1): Read receipt advances on Alice's outgoing message ---
    await expect(aliceChat.getByLabel('Read', { exact: true })).toBeVisible({ timeout: 15_000 });

    // --- DoD 5 (part 2): Ephemeral typing indicator without writing to Mailbox ---
    await expect.poll(() => countMailboxRows(), { timeout: 10_000 }).toBe(0);
    await bobChat.getByTestId('chat-composer').getByRole('textbox', { name: 'Message' }).fill('typing-now');
    await expect(aliceChat.getByTestId('chat-typing-indicator')).toBeVisible({ timeout: 10_000 });
    expect(await countMailboxRows()).toBe(0);
    await bobChat.getByTestId('chat-composer').getByRole('textbox', { name: 'Message' }).fill('');

    // --- DoD 5 (part 3): Online presence visible on Alice's chat header ---
    await expect(aliceChat.getByTestId('chat-presence')).toHaveText('Online', { timeout: 10_000 });

    // --- DoD 2 (part 2): Offline store-and-forward delivery & 0 Mailbox rows after ack ---
    await bob.page.close();

    await aliceComposer.getByRole('textbox', { name: 'Message' }).fill(SENTINEL_OFFLINE_FIRST);
    await aliceComposer.getByRole('button', { name: 'Send' }).click();
    await expect(aliceChat.getByTestId('chat-messages').getByText(SENTINEL_OFFLINE_FIRST)).toBeVisible();
    await aliceComposer.getByRole('textbox', { name: 'Message' }).fill(SENTINEL_OFFLINE);
    await aliceComposer.getByRole('button', { name: 'Send' }).click();
    await expect(aliceChat.getByTestId('chat-messages').getByText(SENTINEL_OFFLINE)).toBeVisible();

    // Mailbox holds the queued envelope while Bob is offline.
    await expect.poll(() => countMailboxRows(bob.deviceId), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

    // Bob reopens the app (session + MLS state + MessageStore restored), drains Mailbox, sees both messages in order.
    const bobPageReopened = await bob.context.newPage();
    bob.problems.push(...watch(bobPageReopened));
    // Bob's first request to send (the receipt for the first message) fails: the second message must still appear.
    let sends = 0;
    await bobPageReopened.route(/\/v1\/conversations\/[^/]+\/messages$/, async (route) => {
      sends += 1;
      if (sends > 1) return route.continue();
      return route.abort();
    });
    await bobPageReopened.goto(`${BASE}/home`);
    await expect(bobPageReopened.getByTestId('conversations-list')).toBeVisible({ timeout: 15_000 });
    await expect(bobPageReopened.getByTestId('conversations-list').getByText(SENTINEL_OFFLINE)).toBeVisible({ timeout: 15_000 });
    await bobPageReopened.getByTestId('conversations-list').getByText(SENTINEL_OFFLINE).click();
    const bobReopenedChat = bobPageReopened.getByTestId('chat-screen');
    await expect(bobReopenedChat).toBeVisible();
    await expect(bobReopenedChat.getByTestId('chat-messages').getByText(SENTINEL_ONLINE)).toBeVisible();
    await expect(bobReopenedChat.getByTestId('chat-messages').getByText(SENTINEL_OFFLINE_FIRST)).toBeVisible();
    await expect(bobReopenedChat.getByTestId('chat-messages').getByText(SENTINEL_OFFLINE)).toBeVisible();
    expect(sends).toBeGreaterThan(0);

    // Verify ordering: online message precedes offline message in DOM text.
    const bobMessagesText = (await bobReopenedChat.getByTestId('chat-messages').textContent()) ?? '';
    expect(bobMessagesText.indexOf(SENTINEL_ONLINE)).toBeGreaterThanOrEqual(0);
    expect(bobMessagesText.indexOf(SENTINEL_OFFLINE_FIRST)).toBeGreaterThan(bobMessagesText.indexOf(SENTINEL_ONLINE));
    expect(bobMessagesText.indexOf(SENTINEL_OFFLINE)).toBeGreaterThan(bobMessagesText.indexOf(SENTINEL_OFFLINE_FIRST));

    // Mailbox must hold 0 rows after ack!
    await expect.poll(() => countMailboxRows(), { timeout: 15_000 }).toBe(0);

    // Zero plaintext message sentinels or phone numbers in Postgres messaging schema or any service log.
    const messagingDump = await dumpSchemaText('messaging');
    for (const sentinel of [SENTINEL_ONLINE, SENTINEL_OFFLINE_FIRST, SENTINEL_OFFLINE, PHONE_ALICE, PHONE_BOB]) {
      expect(messagingDump).not.toContain(sentinel);
    }
    assertLogsContainNone([SENTINEL_ONLINE, SENTINEL_OFFLINE_FIRST, SENTINEL_OFFLINE, PHONE_ALICE, PHONE_BOB]);

    // --- DoD 5 (part 4): Privacy toggles (Presence -> Nobody, Read Receipts -> Off) ---
    await bobReopenedChat.getByTestId('chat-back').click();
    await expect(bobPageReopened.getByTestId('conversations-screen')).toBeVisible();
    await bobPageReopened.getByTestId('nav-settings').click();
    await expect(bobPageReopened.getByTestId('privacy-settings-screen')).toBeVisible();

    await bobPageReopened.getByTestId('privacy-presence-toggle').click();
    await expect(bobPageReopened.getByTestId('privacy-presence-toggle')).toHaveText('Nobody');

    await bobPageReopened.getByTestId('privacy-read-receipts-toggle').click();
    await expect(bobPageReopened.getByTestId('privacy-read-receipts-toggle')).toHaveText('Off');

    // Alice sees Bob's presence flip to hidden.
    await expect(aliceChat.getByTestId('chat-presence')).toHaveText('Status hidden', { timeout: 10_000 });

    // Bob returns to the chat screen; Alice sends a 4th message -> Delivered only, never Read.
    await bobPageReopened.getByTestId('settings-back').click();
    await expect(bobPageReopened.getByTestId('conversations-list')).toBeVisible();
    await bobPageReopened.getByTestId('conversations-list').getByText(SENTINEL_OFFLINE).click();
    await expect(bobReopenedChat).toBeVisible();

    await aliceComposer.getByRole('textbox', { name: 'Message' }).fill(SENTINEL_NOREAD);
    await aliceComposer.getByRole('button', { name: 'Send' }).click();
    await expect(bobReopenedChat.getByTestId('chat-messages').getByText(SENTINEL_NOREAD)).toBeVisible({ timeout: 15_000 });

    // Alice's 4th message advances to Delivered (delivered receipt still sent) but NOT Read (suppressed by Bob's toggle).
    await expect(aliceChat.getByLabel('Delivered', { exact: true })).toHaveCount(1, { timeout: 15_000 });
    // Wait briefly to confirm no delayed Read receipt arrives for the 4th message (only the first 3 messages are Read).
    await alice.page.waitForTimeout(1_000);
    await expect(aliceChat.getByLabel('Delivered', { exact: true })).toHaveCount(1);
    await expect(aliceChat.getByLabel('Read', { exact: true })).toHaveCount(3);

    await expect.poll(() => countMailboxRows(), { timeout: 15_000 }).toBe(0);

    // --- DoD 6: Encrypted local persistence across reload & zero plaintext in raw IndexedDB ---
    await alice.page.goto(`${BASE}/home`);
    await expect(alice.page.getByTestId('conversations-list')).toBeVisible({ timeout: 15_000 });
    await alice.page.getByTestId('conversations-list').getByText(SENTINEL_NOREAD).click();
    const aliceReloadedChat = alice.page.getByTestId('chat-screen');
    await expect(aliceReloadedChat).toBeVisible();
    await expect(aliceReloadedChat.getByTestId('chat-messages').getByText(SENTINEL_ONLINE)).toBeVisible();
    await expect(aliceReloadedChat.getByTestId('chat-messages').getByText(SENTINEL_OFFLINE)).toBeVisible();
    await expect(aliceReloadedChat.getByTestId('chat-messages').getByText(SENTINEL_NOREAD)).toBeVisible();

    const rawIdb = await alice.page.evaluate(
      () =>
        new Promise<Array<{ store: string; sealed: boolean; text: string }>>((done, fail) => {
          const open = indexedDB.open('wisetalk-messages');
          open.onerror = () => fail(open.error);
          open.onsuccess = () => {
            const idb = open.result;
            const stores = ['conversations', 'messages', 'pre_welcome'];
            const tx = idb.transaction(stores, 'readonly');
            const results: Array<{ store: string; sealed: boolean; text: string }> = [];
            let pending = stores.length;
            for (const storeName of stores) {
              const req = tx.objectStore(storeName).getAll();
              req.onerror = () => fail(req.error);
              req.onsuccess = () => {
                for (const val of req.result as Array<{ iv?: Uint8Array; ct?: Uint8Array }>) {
                  results.push({
                    store: storeName,
                    sealed: val.iv instanceof Uint8Array && val.ct instanceof Uint8Array,
                    text: JSON.stringify(val),
                  });
                }
                pending -= 1;
                if (pending === 0) done(results);
              };
            }
          };
        }),
    );

    expect(rawIdb.length).toBeGreaterThanOrEqual(5); // ≥ 1 conversation + 4 messages
    expect(rawIdb.every((r) => r.sealed)).toBe(true);
    for (const sentinel of [SENTINEL_ONLINE, SENTINEL_OFFLINE_FIRST, SENTINEL_OFFLINE, SENTINEL_NOREAD]) {
      expect(rawIdb.every((r) => !r.text.includes(sentinel))).toBe(true);
    }

    // Final sweep across all service logs after all 4 messages.
    assertLogsContainNone([SENTINEL_ONLINE, SENTINEL_OFFLINE_FIRST, SENTINEL_OFFLINE, SENTINEL_NOREAD, PHONE_ALICE, PHONE_BOB]);

    await alice.page.screenshot({ path: join(ARTIFACTS, 'alice-chat-final.png') });
    await bobPageReopened.screenshot({ path: join(ARTIFACTS, 'bob-chat-final.png') });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
  } finally {
    await Promise.allSettled([alice.context.close(), bob.context.close()]);
  }
});
