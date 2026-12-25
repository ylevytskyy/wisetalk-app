import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import Redis from 'ioredis';

import { createE2eAdminPool } from './db';
import { ARTIFACTS, startStack } from './signup-stack';

// Drives a full web signup with sentinel values and leaves in LEAK_SWEEP_OUT what tools/scripts/leak-sweep/sweep.mjs searches:
//   sentinels.json            the fake phone, codes, PINs and the Device private keys the browser generated
//   sources/db-<name>.sql     pg_dump of every database in the Postgres container (taken while the stack is up)
//   sources/valkey.txt        every Valkey key and value
//   sources/<service>.log     the stdout/stderr of edge, svc-identity and svc-keys (copied after the stack stopped)
// The Device private key is read where the client hands it to WebCrypto: the browser seals the Device record with
// SubtleCrypto.encrypt, and a hook records that plaintext (secretKey is the base64 of the Ed25519 seed the Rust core generated).
const OUT = process.env['LEAK_SWEEP_OUT'] ?? '';
const CANARY = process.env['LEAK_SWEEP_CANARY'] === '1';

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join('');

async function sealedPlaintexts(context: BrowserContext): Promise<string[]> {
  const seen: string[] = [];
  await context.exposeFunction('__leakSeal', (text: string) => seen.push(text));
  await context.addInitScript(() => {
    const proto = SubtleCrypto.prototype;
    const original = proto.encrypt;
    proto.encrypt = function (this: SubtleCrypto, algorithm, key, data) {
      try {
        const view = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        (window as unknown as { __leakSeal(text: string): void }).__leakSeal(new TextDecoder().decode(view));
      } catch {
        // The hook only observes.
      }
      return original.call(this, algorithm, key, data);
    };
  });
  return seen;
}

/** The Device record the client sealed: its secret key (32 bytes, base64), public key and Device id. */
function deviceRecord(seen: string[]): { deviceId: string; publicKey: string; secretKey: string } {
  for (const text of seen) {
    try {
      const record = JSON.parse(text) as { deviceId?: string; publicKey?: string; secretKey?: string };
      if (record.deviceId && record.publicKey && record.secretKey) return record as { deviceId: string; publicKey: string; secretKey: string };
    } catch {
      // Not JSON: another sealed secret.
    }
  }
  throw new Error('leak-sweep: the browser sealed no Device record; the secret key could not be captured');
}

async function freshBrowser(browser: Browser, locale: string): Promise<{ context: BrowserContext; page: Page; seen: string[] }> {
  const context = await browser.newContext({ locale, viewport: { width: 420, height: 800 } });
  const seen = await sealedPlaintexts(context);
  return { context, page: await context.newPage(), seen };
}

test('signup with sentinel phone, code, PIN and Device key, then dump what the services kept', async ({ browser, request }) => {
  expect(OUT, 'LEAK_SWEEP_OUT is set by tools/scripts/leak-sweep.sh').not.toBe('');
  const out = resolve(OUT);
  mkdirSync(join(out, 'sources'), { recursive: true });

  const phone = `+38093${digits(7)}`;
  const pin = digits(6);
  const wrongPin = (() => {
    let candidate = digits(6);
    while (candidate === pin) candidate = digits(6);
    return candidate;
  })();
  const wrongCode = digits(6);
  const sentinels = { phone, codes: [] as string[], pins: [pin, wrongPin], secretKeys: [] as string[], controls: { deviceIds: [] as string[], publicKeys: [] as string[] } };

  const stack = await startStack();
  const dumps: { name: string; text: string }[] = [];
  let valkeyText = '';
  try {
    const base = stack.baseUrl;
    const readCode = async (): Promise<string> => {
      const res = await request.post(`${base}/v1/dev/otp-sink`, { data: { phone } });
      expect(res.ok(), 'dev sink answers').toBe(true);
      const { code } = (await res.json()) as { code: string };
      expect(code).toMatch(/^\d{6}$/);
      return code;
    };
    const requestCode = async (page: Page) => {
      await page.goto(`${base}/phone`);
      await page.getByTestId('phone-input').fill(phone);
      await page.getByTestId('phone-submit').click();
    };

    // 1. Signup in Ukrainian: a wrong code (error path), the real code, then a PIN set through the flow.
    const a = await freshBrowser(browser, 'uk-UA');
    await requestCode(a.page);
    await expect(a.page.getByText('Введіть код', { exact: true })).toBeVisible();
    const code1 = await readCode();
    await a.page.getByTestId('code-input').fill(wrongCode === code1 ? '000001' : wrongCode);
    await a.page.getByTestId('code-submit').click();
    await expect(a.page.getByTestId('auth-error')).toBeVisible();
    await a.page.getByTestId('code-input').fill(code1);
    await a.page.getByTestId('code-submit').click();
    await expect(a.page.getByText('Захистіть номер PIN-кодом')).toBeVisible();
    await a.page.getByTestId('pin-input').fill(pin);
    await a.page.getByTestId('pin-confirm-input').fill(pin);
    await a.page.getByTestId('pin-submit').click();
    await expect(a.page.getByTestId('home-screen')).toBeVisible();
    const deviceA = deviceRecord(a.seen);
    await a.context.close();

    // 2. The same number from a fresh browser: a second code, a wrong PIN (error path), then the right PIN. This also puts the PIN
    // through verify and revokes Device A, so the re-registration paths are in the logs too.
    const redis = new Redis(stack.valkeyUrl);
    try {
      const keys = await redis.keys('otp:rl:*');
      if (keys.length > 0) await redis.del(...keys);
    } finally {
      redis.disconnect();
    }
    const b = await freshBrowser(browser, 'en-US');
    await requestCode(b.page);
    await expect(b.page.getByText('Enter the code', { exact: true })).toBeVisible();
    const code2 = await readCode();
    await b.page.getByTestId('code-input').fill(code2);
    await b.page.getByTestId('code-submit').click();
    await expect(b.page.getByText('Enter your registration PIN')).toBeVisible();
    await b.page.getByTestId('pin-input').fill(wrongPin);
    await b.page.getByTestId('code-submit').click();
    await expect(b.page.getByTestId('auth-error')).toHaveText('The PIN is wrong.');
    await b.page.getByTestId('pin-input').fill(pin);
    await b.page.getByTestId('code-submit').click();
    // The Account already has a PIN, so the app goes home without offering the PIN setup.
    await expect(b.page.getByTestId('home-screen')).toBeVisible();
    const deviceB = deviceRecord(b.seen);
    await b.context.close();

    sentinels.codes.push(code1, wrongCode, code2);
    for (const d of [deviceA, deviceB]) {
      sentinels.secretKeys.push(d.secretKey);
      sentinels.controls.deviceIds.push(d.deviceId);
      sentinels.controls.publicKeys.push(d.publicKey);
      expect(Buffer.from(d.secretKey, 'base64'), 'secret key is a 32-byte Ed25519 seed').toHaveLength(32);
    }
    expect(deviceA.secretKey).not.toBe(deviceB.secretKey);

    // The captured public key is the one the server stored: the captured secret key belongs to the registered Device.
    const pool = createE2eAdminPool(stack.adminDatabaseUrl);
    try {
      for (const d of [deviceA, deviceB]) {
        const { rows } = await pool.query<{ key: Buffer }>('select identity_public_key as key from identity.devices where id = $1', [d.deviceId]);
        expect(rows[0]?.key.toString('base64')).toBe(d.publicKey);
      }
      if (CANARY) {
        // Self-check: a real row in a real table that holds a sentinel; the sweep must find it in the dump.
        await pool.query('create table public.leak_canary (note text)');
        await pool.query('insert into public.leak_canary values ($1)', [`pin ${pin} key ${deviceA.secretKey}`]);
      }
    } finally {
      await pool.end();
    }

    // pg_dump of every database in the container, run inside it (no client on the host needed).
    const url = new URL(stack.adminDatabaseUrl);
    const container = execFileSync('docker', ['ps', '-q', '--filter', `publish=${url.port}`], { encoding: 'utf8' }).trim().split('\n')[0];
    expect(container, 'the Postgres container is found by its published port').toBeTruthy();
    const psql = (sql: string) =>
      execFileSync('docker', ['exec', '-e', `PGPASSWORD=${decodeURIComponent(url.password)}`, container, 'psql', '-U', decodeURIComponent(url.username), '-d', 'postgres', '-At', '-c', sql], { encoding: 'utf8' });
    const databases = psql('select datname from pg_database where not datistemplate').trim().split('\n').filter(Boolean);
    expect(databases.length).toBeGreaterThan(0);
    for (const name of databases) {
      const text = execFileSync(
        'docker',
        ['exec', '-e', `PGPASSWORD=${decodeURIComponent(url.password)}`, container, 'pg_dump', '-U', decodeURIComponent(url.username), '-d', name, '--no-owner'],
        { encoding: 'latin1', maxBuffer: 1024 * 1024 * 1024 },
      );
      dumps.push({ name, text });
    }

    // Valkey: every key and value (the request counters live there).
    const valkey = new Redis(stack.valkeyUrl);
    try {
      const lines: string[] = [];
      for (const key of await valkey.keys('*')) {
        const type = await valkey.type(key);
        const value =
          type === 'string' ? await valkey.get(key) : type === 'hash' ? JSON.stringify(await valkey.hgetall(key)) : type === 'list' ? JSON.stringify(await valkey.lrange(key, 0, -1)) : type === 'set' ? JSON.stringify(await valkey.smembers(key)) : JSON.stringify(await valkey.zrange(key, 0, -1, 'WITHSCORES'));
        lines.push(`${key}\t${type}\t${value}`);
      }
      valkeyText = lines.join('\n') + '\n';
    } finally {
      valkey.disconnect();
    }
  } finally {
    await stack.stop();
  }

  for (const d of dumps) writeFileSync(join(out, 'sources', `db-${d.name}.sql`), d.text, 'latin1');
  writeFileSync(join(out, 'sources', 'valkey.txt'), valkeyText);
  await new Promise((done) => setTimeout(done, 1000)); // the service log streams flush on end
  for (const name of ['edge', 'svc-identity', 'svc-keys']) copyFileSync(join(ARTIFACTS, `${name}.log`), join(out, 'sources', `${name}.log`));
  writeFileSync(join(out, 'sentinels.json'), JSON.stringify(sentinels, null, 2));
});
