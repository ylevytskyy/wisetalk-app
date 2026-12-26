import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import Redis from 'ioredis';

import { createE2eAdminPool } from './db';

// Signup in a real browser against the real stack that signup.global-setup.ts starts: the web export, edge, svc-identity, Postgres and
// Valkey. The only stand-in is the code provider: svc-identity runs with DEV_OTP_SINK=1, and the test reads the code from
// edge's POST /v1/dev/otp-sink, as a person would read it from a phone.
const BASE = process.env['SIGNUP_E2E_BASE_URL'] ?? '';
const ARTIFACTS = resolve(__dirname, '../../../.workspace/logs/signup-e2e');
const PIN = '482913';
const DAY = 24 * 60 * 60 * 1000;

let counter = Math.floor(Math.random() * 1_000_000);
/** A +380 number nobody used in this run. */
const newPhone = () => `+38093${String((counter += 1) % 10_000_000).padStart(7, '0')}`;

async function readCode(request: APIRequestContext, phone: string): Promise<string> {
  const res = await request.post(`${BASE}/v1/dev/otp-sink`, { data: { phone } });
  expect(res.ok(), 'dev sink answers').toBe(true);
  const { code } = (await res.json()) as { code: string };
  expect(code).toMatch(/^\d{6}$/);
  return code;
}

/** Forgets the request counters (1 code per 60 s per number and so on) so a test can ask for a second code at once. */
async function resetRateLimits(): Promise<void> {
  const redis = new Redis(process.env['SIGNUP_E2E_VALKEY_URL'] ?? '');
  try {
    const keys = await redis.keys('otp:rl:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
}

/** Console errors and uncaught exceptions of a page, minus the browser's own note about a 4xx answer or unavailable realtime WS (signup-stack runs without realtime). */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && !text.startsWith('Failed to load resource') && !text.includes('/v1/ws')) {
      problems.push(`console.error: ${text}`);
    }
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

async function freshBrowser(browser: Browser, locale: string): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ locale, viewport: { width: 420, height: 800 } });
  const page = await context.newPage();
  return { context, page, problems: watch(page) };
}

async function requestCode(page: Page, phone: string): Promise<void> {
  await page.goto(`${BASE}/phone`);
  await page.getByTestId('phone-input').fill(phone);
  await page.getByTestId('phone-submit').click();
}

const db = () => createE2eAdminPool(process.env['SIGNUP_E2E_ADMIN_DB_URL']);

test.describe.configure({ mode: 'serial' });
mkdirSync(ARTIFACTS, { recursive: true });

// The number registered with a PIN by the first test; the next two reuse its browser and its Account.
let withPin: { phone: string; context: BrowserContext; deviceId: string } | undefined;

test.afterAll(async () => {
  await withPin?.context.close();
});

test('a fresh Ukrainian browser registers a Device with a +380 number, a code from the dev sink and a PIN, and lands on the signed-in route', async ({ browser, request }) => {
  const { context, page, problems } = await freshBrowser(browser, 'uk-UA');
  const phone = newPhone();
  const verifyBodies: Array<{ identityPublicKey?: string }> = [];
  const publishes: Array<{ authorization?: string; body: { deviceId?: string; packages?: string[]; lastResort?: string; signature?: string } }> = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/v1/auth/verify')) verifyBodies.push(req.postDataJSON() as { identityPublicKey?: string });
    if (req.url().endsWith('/v1/keys') && req.method() === 'PUT') publishes.push({ authorization: req.headers()['authorization'], body: req.postDataJSON() as (typeof publishes)[number]['body'] });
  });

  await requestCode(page, phone);
  await expect(page.getByText('Введіть код', { exact: true })).toBeVisible();
  await expect(page.getByText(`Код надіслано на ${phone}.`)).toBeVisible();

  // A wrong code: the server answers INVALID_CODE and the screen shows its Ukrainian text.
  const code = await readCode(request, phone);
  await page.getByTestId('code-input').fill(code === '000000' ? '111111' : '000000');
  await page.getByTestId('code-submit').click();
  await expect(page.getByTestId('auth-error')).toHaveText('Код неправильний або застарів.');
  await expect(page.getByTestId('code-screen')).toBeVisible();

  await page.getByTestId('code-input').fill(code);
  await page.getByTestId('code-submit').click();
  await expect(page.getByText('Захистіть номер PIN-кодом')).toBeVisible();
  await page.getByTestId('pin-input').fill(PIN);
  await page.getByTestId('pin-confirm-input').fill(PIN);
  await page.getByTestId('pin-submit').click();

  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByText('Ви увійшли', { exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/home');
  await expect(page.getByTestId('pin-reminder')).toHaveCount(0);
  await page.screenshot({ path: join(ARTIFACTS, 'signed-in-uk.png') });

  // The Device exists server-side with the 32-byte Ed25519 key the browser sent, and it is the one the screen names.
  const deviceId = ((await page.getByTestId('home-device').textContent()) ?? '').replace('Пристрій ', '');
  expect(deviceId).toMatch(/^[0-9a-f-]{36}$/);
  const pool = db();
  try {
    const { rows } = await pool.query<{ key: Buffer }>('select identity_public_key as key from identity.devices where id = $1', [deviceId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toHaveLength(32);
    expect(rows[0].key.some((byte) => byte !== 0)).toBe(true);
    // Two attempts (the wrong code, then the right one) carry the same key: it is made once per signup, not per attempt.
    expect(verifyBodies.map((b) => b.identityPublicKey)).toEqual([rows[0].key.toString('base64'), rows[0].key.toString('base64')]);
  } finally {
    await pool.end();
  }

  // AC-M3-1: svc-keys holds exactly 100 one-time and 1 last-resort KeyPackage for this Device, and edge reports the same count.
  // The browser published once, signed (a 64-byte Ed25519 signature) for the Device the server created.
  expect(publishes).toHaveLength(1);
  expect(publishes[0].body.deviceId).toBe(deviceId);
  expect(publishes[0].body.packages).toHaveLength(100);
  expect(Buffer.from(publishes[0].body.signature ?? '', 'base64')).toHaveLength(64);
  const keysDb = db();
  try {
    const { rows } = await keysDb.query<{ kind: string; n: string; claimed: string }>(
      'select kind, count(*) as n, count(claimed_at) as claimed from keys.key_packages where device_id = $1 group by kind order by kind',
      [deviceId],
    );
    expect(rows).toEqual([
      { kind: 'last_resort', n: '1', claimed: '0' },
      { kind: 'one_time', n: '100', claimed: '0' },
    ]);
  } finally {
    await keysDb.end();
  }
  const count = await request.get(`${BASE}/v1/keys/count`, { headers: { authorization: publishes[0].authorization ?? '' } });
  expect(count.status()).toBe(200);
  expect(await count.json()).toEqual({ available: 100, hasLastResort: true });
  // Reaching the count needs a valid access token; none is not enough.
  expect((await request.get(`${BASE}/v1/keys/count`)).status()).toBe(401);

  // Secrets: the refresh token is an HttpOnly cookie; the Device record sits in IndexedDB only as AES-GCM iv + ciphertext.
  const cookie = (await context.cookies()).find((c) => c.name === 'wt_refresh');
  expect(cookie, 'refresh cookie').toBeDefined();
  expect(cookie?.httpOnly).toBe(true);
  const stored = await page.evaluate(
    () =>
      new Promise<Array<{ key: string; sealed: boolean; text: string }>>((done, fail) => {
        const open = indexedDB.open('wisetalk-secure');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const store = open.result.transaction('secrets', 'readonly').objectStore('secrets');
          const keys = store.getAllKeys();
          const values = store.getAll();
          values.onsuccess = () =>
            done(
              (keys.result as string[]).map((key, i) => {
                const v = values.result[i] as { iv?: Uint8Array; ct?: Uint8Array };
                return { key, sealed: v.iv instanceof Uint8Array && v.ct instanceof Uint8Array, text: JSON.stringify(v) };
              }),
            );
        };
      }),
  );
  expect(stored.map((s) => s.key).sort()).toEqual(['device', 'history-owner', 'install-id', 'notices', 'pin-state']);
  expect(stored.every((s) => s.sealed)).toBe(true);
  expect(stored.every((s) => !s.text.includes(deviceId) && !s.text.includes(PIN))).toBe(true);

  // A reload signs in again from the cookie alone.
  await page.goto(`${BASE}/home`);
  await expect(page.getByText('Ви увійшли', { exact: true })).toBeVisible();
  await expect(page.getByTestId('home-device')).toHaveText(`Пристрій ${deviceId}`);

  expect(problems).toEqual([]);
  withPin = { phone, context, deviceId };
});

test('after 14 days the PIN is asked for again, a wrong PIN is refused by the server, and skipping never blocks', async () => {
  expect(withPin, 'first test registered a number').toBeDefined();
  const { context } = withPin!;
  const later = async (days: number) => {
    const page = await context.newPage();
    await page.clock.install({ time: new Date(Date.now() + days * DAY) });
    await page.goto(`${BASE}/home`);
    await expect(page.getByTestId('home-screen')).toBeVisible();
    return page;
  };

  const day13 = await later(13);
  await expect(day13.getByTestId('pin-reminder')).toHaveCount(0);
  await day13.close();

  const day15 = await later(15);
  await expect(day15.getByText('Нагадування про PIN')).toBeVisible();
  await day15.getByTestId('reminder-pin-input').fill('111111');
  await day15.getByTestId('reminder-submit').click();
  await expect(day15.getByTestId('auth-error')).toHaveText('PIN неправильний.');
  await expect(day15.getByText('Нагадування про PIN')).toBeVisible();
  await day15.getByTestId('reminder-skip').click();
  await expect(day15.getByTestId('pin-reminder')).toHaveCount(0);
  await expect(day15.getByText('Ви увійшли', { exact: true })).toBeVisible();
  await day15.screenshot({ path: join(ARTIFACTS, 'pin-reminder-skipped-uk.png') });
  await day15.close();

  // Skipping counted as the prompt: a day later nothing is asked, and 14 days after the skip it is asked again.
  const day16 = await later(16);
  await expect(day16.getByTestId('pin-reminder')).toHaveCount(0);
  await day16.close();
  const day30 = await later(30);
  await expect(day30.getByTestId('pin-reminder')).toBeVisible();
  await day30.getByTestId('reminder-pin-input').fill(PIN);
  await day30.getByTestId('reminder-submit').click();
  await expect(day30.getByTestId('pin-reminder')).toHaveCount(0);
  await expect(day30.getByTestId('auth-error')).toHaveCount(0);
  await day30.close();
});

test('a number that has a PIN asks for it after the code, and says so when it is wrong', async ({ browser, request }) => {
  expect(withPin, 'first test registered a number').toBeDefined();
  await resetRateLimits();
  const { context, page, problems } = await freshBrowser(browser, 'en-US');

  await requestCode(page, withPin!.phone);
  await expect(page.getByText('Enter the code', { exact: true })).toBeVisible();
  await page.getByTestId('code-input').fill(await readCode(request, withPin!.phone));
  await page.getByTestId('code-submit').click();

  await expect(page.getByText('Enter your registration PIN')).toBeVisible();
  await page.getByTestId('pin-input').fill('111111');
  await page.getByTestId('code-submit').click();
  await expect(page.getByTestId('auth-error')).toHaveText('The PIN is wrong.');
  expect(new URL(page.url()).pathname).toBe('/code');
  await page.screenshot({ path: join(ARTIFACTS, 'pin-required-en.png') });

  // The right PIN registers the Device and goes home; the account already has a PIN, so no setup screen is offered.
  await page.getByTestId('pin-input').fill(PIN);
  await page.getByTestId('code-submit').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/home');
  await expect(page.getByText('Protect your number with a PIN')).toHaveCount(0);
  expect(problems).toEqual([]);
  await context.close();
});

test('an English browser signs up without a PIN and lands on the signed-in route', async ({ browser, request }) => {
  const { context, page, problems } = await freshBrowser(browser, 'en-US');
  const phone = newPhone();

  await requestCode(page, phone);
  await expect(page.getByText(`We sent a code to ${phone}.`)).toBeVisible();
  await page.getByTestId('code-input').fill(await readCode(request, phone));
  await page.getByTestId('code-submit').click();
  await expect(page.getByText('Protect your number with a PIN')).toBeVisible();
  await page.getByTestId('pin-skip').click();

  await expect(page.getByText('You are signed in', { exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/home');
  await page.screenshot({ path: join(ARTIFACTS, 'signed-in-en.png') });

  // The language can be switched on the spot.
  await page.getByTestId('language-uk').click();
  await expect(page.getByText('Ви увійшли', { exact: true })).toBeVisible();
  expect(problems).toEqual([]);
  await context.close();
});

test('a number outside +380 is refused on the phone screen before any request', async ({ browser }) => {
  const { context, page } = await freshBrowser(browser, 'en-US');
  const codeRequests: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/v1/auth/code')) codeRequests.push(req.url());
  });

  await page.goto(`${BASE}/phone`);
  await page.getByTestId('phone-input').fill('+48501234567');
  await page.getByTestId('phone-submit').click();

  await expect(page.getByTestId('auth-error')).toHaveText('Only +380 numbers work for now.');
  expect(codeRequests).toEqual([]);
  await context.close();
});
