import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { createE2eAdminPool } from './db';

const BASE = process.env['MEDIA_E2E_BASE_URL'] ?? '';
const S3_ENDPOINT = process.env['MEDIA_E2E_S3_ENDPOINT'] ?? '';
const S3_BUCKET = process.env['MEDIA_E2E_S3_BUCKET'] ?? 'wisetalk-media';
const S3_ACCESS_KEY = process.env['MEDIA_E2E_S3_ACCESS_KEY'] ?? '';
const S3_SECRET_KEY = process.env['MEDIA_E2E_S3_SECRET_KEY'] ?? '';
const ARTIFACTS = process.env['MEDIA_E2E_ARTIFACTS'] ?? resolve(__dirname, '../../../.workspace/logs/media-e2e');
const SERVICE_LOG_PATHS: readonly string[] = process.env['MEDIA_E2E_SERVICE_LOGS']
  ? (JSON.parse(process.env['MEDIA_E2E_SERVICE_LOGS']) as string[])
  : [
      'svc-identity.log',
      'svc-keys.log',
      'svc-contacts.log',
      'svc-messaging.log',
      'svc-groups.log',
      'svc-media.log',
      'realtime.log',
      'edge.log',
    ].map((f) => join(ARTIFACTS, f));

const PHONE_ALICE = '+380508811001';
const PHONE_BOB = '+380508811002';
const PHONE_CHARLIE = '+380508811003';

const EXIF_SENTINEL = 'EXIF_SENTINEL_SECRET_999';
const VOICE_SENTINEL = 'VOICE_SENTINEL_SECRET_777';
const MULTIPART_SENTINEL = 'MEDIA_MULTIPART_SENTINEL_42';

const IMAGE_FILENAME = 'secret-exif-photo-999.jpg';
const VOICE_FILENAME = 'secret-voice-note-777.wav';
const LARGE_FILENAME = 'secret-archive-55mb-42.bin';

const IMAGE_MIME = 'image/jpeg';
const VOICE_MIME = 'audio/wav';
const LARGE_MIME = 'application/octet-stream';

// Minimal valid 1x1 baseline JPEG (base64), used as the base image into which an EXIF APP1 segment is injected.
const MINIMAL_1X1_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);

const db = () => createE2eAdminPool(process.env['MEDIA_E2E_POSTGRES_URL']);

function buildJpegWithExifSentinel(sentinel: string): Buffer {
  // Insert an APP1 (0xFFE1) EXIF segment immediately after SOI (0xFFD8).
  const payload = Buffer.from(`Exif\0\0${sentinel}\0`, 'utf8');
  const segLen = payload.byteLength + 2;
  const app1Header = Buffer.from([0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff]);
  return Buffer.concat([MINIMAL_1X1_JPEG.subarray(0, 2), app1Header, payload, MINIMAL_1X1_JPEG.subarray(2)]);
}

function buildWavWithSentinel(sentinel: string): Buffer {
  const sampleRate = 8000;
  const numSamples = 2000; // 250ms
  const pcmDataSize = numSamples * 2;
  const sentinelBytes = Buffer.from(sentinel, 'utf8');
  const buf = Buffer.alloc(44 + pcmDataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + pcmDataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(pcmDataSize, 40);
  sentinelBytes.copy(buf, 44);
  return buf;
}

function buildMultipartPayload(sentinel: string, sizeBytes = Math.floor(5.5 * 1024 * 1024)): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0x41);
  const marker = Buffer.from(sentinel, 'utf8');
  marker.copy(buf, 0);
  marker.copy(buf, Math.floor(sizeBytes / 2));
  marker.copy(buf, sizeBytes - marker.byteLength);
  return buf;
}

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
): Promise<{
  context: BrowserContext;
  page: Page;
  problems: string[];
  accountId: string;
  deviceId: string;
  accessToken: string;
}> {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 800 } });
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
    const { rows } = await pool.query<{ account_id: string }>('select account_id from identity.devices where id = $1', [deviceId]);
    expect(rows).toHaveLength(1);
    accountId = rows[0]!.account_id;
  } finally {
    await pool.end();
  }

  return { context, page, problems, accountId, deviceId, accessToken: capturedToken };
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

async function listMediaBlobs(): Promise<Array<{ blob_id: string; upload_state: string; upload_mode: string }>> {
  const pool = db();
  try {
    const { rows } = await pool.query<{ blob_id: string; upload_state: string; upload_mode: string }>(
      'select blob_id, upload_state, upload_mode from media.media_blobs order by created_at asc',
    );
    return rows;
  } finally {
    await pool.end();
  }
}

function assertLogsContainNone(forbidden: readonly string[]): void {
  expect(SERVICE_LOG_PATHS.length).toBe(8);
  for (const fullPath of SERVICE_LOG_PATHS) {
    expect(existsSync(fullPath), `service log exists: ${fullPath}`).toBe(true);
    const content = readFileSync(fullPath, 'utf8');
    for (const token of forbidden) {
      expect(content, `${fullPath} must not contain ${token}`).not.toContain(token);
    }
  }
}

async function fetchS3ObjectBuffers(): Promise<Array<{ key: string; bytes: Buffer }>> {
  const s3 = new S3Client({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  try {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: S3_BUCKET }));
    const results: Array<{ key: string; bytes: Buffer }> = [];
    for (const obj of listed.Contents ?? []) {
      if (!obj.Key) continue;
      const got = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: obj.Key }));
      const arr = await got.Body!.transformToByteArray();
      results.push({ key: obj.Key, bytes: Buffer.from(arr) });
    }
    return results;
  } finally {
    s3.destroy();
  }
}

mkdirSync(ARTIFACTS, { recursive: true });

test('M5 E2EE Media Blobs: EXIF-stripped image, voice note, resumable >5MiB multipart file, unauthorized 3rd user 403, reload cache persistence & zero-leak sweep', async ({
  browser,
  request,
}) => {
  const alice = await signUpUser(browser, request, PHONE_ALICE);
  const bob = await signUpUser(browser, request, PHONE_BOB);
  const charlie = await signUpUser(browser, request, PHONE_CHARLIE);

  try {
    // --- 1. Alice discovers Bob via OPRF and opens their 1:1 chat ---
    await alice.page.getByTestId('nav-contacts').click();
    await expect(alice.page.getByTestId('contacts-screen')).toBeVisible();
    await alice.page.getByTestId('contacts-phone-input').fill(PHONE_BOB);
    await alice.page.getByTestId('contacts-discover-btn').click();
    const startChatBtn = alice.page.getByTestId(`contact-start-chat-${bob.accountId}`);
    await expect(startChatBtn).toBeVisible();
    await startChatBtn.click();

    const aliceChat = alice.page.getByTestId('chat-screen');
    await expect(aliceChat).toBeVisible();

    // --- 2. Image with EXIF APP1 sentinel: single PUT, auto-download on Bob, EXIF stripped ---
    const jpegWithExif = buildJpegWithExifSentinel(EXIF_SENTINEL);
    expect(jpegWithExif.includes(Buffer.from(EXIF_SENTINEL, 'utf8'))).toBe(true);

    await aliceChat.getByTestId('media-input-image').setInputFiles({
      name: IMAGE_FILENAME,
      mimeType: IMAGE_MIME,
      buffer: jpegWithExif,
    });

    await expect(aliceChat.getByTestId('chat-messages').getByText(IMAGE_FILENAME)).toBeVisible({ timeout: 20_000 });
    await expect(aliceChat.getByTestId('chat-messages').locator('img[src^="blob:"]')).toBeVisible({ timeout: 20_000 });

    // Bob receives the conversation live, opens it, and auto-downloads the image (<= 5 MiB).
    const bobConvList = bob.page.getByTestId('conversations-list');
    await expect(bobConvList).toBeVisible({ timeout: 20_000 });
    await bobConvList.locator('[data-testid^="conversation-item-"]').first().click();

    const bobChat = bob.page.getByTestId('chat-screen');
    await expect(bobChat).toBeVisible();
    await expect(bobChat.getByTestId('chat-messages').getByText(IMAGE_FILENAME)).toBeVisible({ timeout: 20_000 });
    const bobImg = bobChat.getByTestId('chat-messages').locator('img[src^="blob:"]').first();
    await expect(bobImg).toBeVisible({ timeout: 20_000 });

    // Verify Bob's decrypted image renders validly and its bytes contain ZERO EXIF sentinel.
    const bobImgCheck = await bobImg.evaluate(async (el) => {
      const img = el as HTMLImageElement;
      const res = await fetch(img.src);
      const buf = new Uint8Array(await res.arrayBuffer());
      const ascii = Array.from(buf, (b) => String.fromCharCode(b)).join('');
      return {
        byteLength: buf.byteLength,
        startsWithJpegSoi: buf[0] === 0xff && buf[1] === 0xd8,
        ascii,
      };
    });
    expect(bobImgCheck.byteLength).toBeGreaterThan(20);
    expect(bobImgCheck.startsWithJpegSoi).toBe(true);
    expect(bobImgCheck.ascii).not.toContain(EXIF_SENTINEL);

    // --- 3. Voice note with known sentinel: auto-download & playable audio on Bob ---
    const wavWithSentinel = buildWavWithSentinel(VOICE_SENTINEL);
    await aliceChat.getByTestId('media-input-voice').setInputFiles({
      name: VOICE_FILENAME,
      mimeType: VOICE_MIME,
      buffer: wavWithSentinel,
    });

    await expect(aliceChat.getByTestId('chat-messages').getByText(VOICE_FILENAME)).toBeVisible({ timeout: 20_000 });
    await expect(bobChat.getByTestId('chat-messages').getByText(VOICE_FILENAME)).toBeVisible({ timeout: 20_000 });
    const bobAudio = bobChat.getByTestId('chat-messages').locator('audio[src^="blob:"]').first();
    await expect(bobAudio).toBeVisible({ timeout: 20_000 });

    // Verify Bob's decrypted voice bytes match the original WAV sentinel end-to-end.
    const bobAudioCheck = await bobAudio.evaluate(async (el) => {
      const audio = el as HTMLAudioElement;
      const res = await fetch(audio.src);
      const buf = new Uint8Array(await res.arrayBuffer());
      const ascii = Array.from(buf, (b) => String.fromCharCode(b)).join('');
      return { byteLength: buf.byteLength, ascii };
    });
    expect(bobAudioCheck.byteLength).toBe(wavWithSentinel.byteLength);
    expect(bobAudioCheck.ascii).toContain(VOICE_SENTINEL);

    // --- 4. >5 MiB Multipart file with simulated part-2 failure + resume via GetUploadStatus ---
    const largePayload = buildMultipartPayload(MULTIPART_SENTINEL);
    let part1PutCount = 0;
    let part2PutCount = 0;
    let part2AbortedOnce = false;
    let getUploadStatusCount = 0;

    alice.page.on('request', (req) => {
      if (req.method() === 'GET' && /\/v1\/media\/uploads\/[^/]+$/.test(new URL(req.url()).pathname)) {
        getUploadStatusCount += 1;
      }
    });

    await alice.page.route(`${S3_ENDPOINT}/**`, async (route) => {
      const req = route.request();
      if (req.method() === 'PUT') {
        const partNumber = new URL(req.url()).searchParams.get('partNumber');
        if (partNumber === '1') {
          part1PutCount += 1;
        } else if (partNumber === '2') {
          part2PutCount += 1;
          if (!part2AbortedOnce) {
            part2AbortedOnce = true;
            await route.abort('failed');
            return;
          }
        }
      }
      await route.continue();
    });

    await aliceChat.getByTestId('media-input-file').setInputFiles({
      name: LARGE_FILENAME,
      mimeType: LARGE_MIME,
      buffer: largePayload,
    });

    // Part 2 fails once -> Alice sees the failed state with Retry button.
    const retryBtn = aliceChat.getByTestId('media-retry-btn');
    await expect(retryBtn).toBeVisible({ timeout: 30_000 });
    expect(part1PutCount).toBe(1);
    expect(part2PutCount).toBe(1);

    // Click Retry -> resumes via GetUploadStatus, skips part 1, uploads only part 2, completes.
    await retryBtn.click();
    await expect(retryBtn).toBeHidden({ timeout: 30_000 });
    await expect(aliceChat.getByTestId('chat-messages').getByTestId('media-save-btn')).toBeVisible({ timeout: 30_000 });

    expect(getUploadStatusCount).toBeGreaterThanOrEqual(1);
    expect(part1PutCount).toBe(1); // Part 1 was NOT re-uploaded!
    expect(part2PutCount).toBe(2); // Part 2 attempted once (failed) + retried once (succeeded).

    // The S3 route stays registered: it only passes requests through from here on. Playwright 1.63's unroute can
    // leave a request Alice fires at the same moment (here, the file message POST) paused forever.

    // Bob receives the >5 MiB file in `pending_download` state (NOT auto-downloaded).
    await expect(bobChat.getByTestId('chat-messages').getByText(LARGE_FILENAME)).toBeVisible({ timeout: 20_000 });
    const downloadBtn = bobChat.getByTestId('media-download-btn');
    await expect(downloadBtn).toBeVisible({ timeout: 15_000 });

    // Bob taps Download -> downloads & decrypts -> transitions to `ready` (`media-save-btn`).
    await downloadBtn.click();
    await expect(downloadBtn).toBeHidden({ timeout: 30_000 });
    await expect(bobChat.getByTestId('chat-messages').getByTestId('media-save-btn')).toBeVisible({ timeout: 30_000 });

    // --- 5. Unauthorized 3rd user (Charlie) gets 403 NOT_A_MEMBER ---
    const blobs = await listMediaBlobs();
    expect(blobs.length).toBeGreaterThanOrEqual(3);
    expect(blobs.some((b) => b.upload_mode === 'multipart' && b.upload_state === 'ready')).toBe(true);
    const targetBlobId = blobs[0]!.blob_id;

    const charlieRes = await request.post(`${BASE}/v1/media/${encodeURIComponent(targetBlobId)}/download-url`, {
      headers: {
        authorization: `Bearer ${charlie.accessToken}`,
        'x-client-fingerprint': charlie.deviceId,
        'x-client-type': 'web',
      },
      data: {},
    });
    expect(charlieRes.status()).toBe(403);
    const charlieBody = (await charlieRes.json()) as { code?: string };
    expect(charlieBody.code).toBe('NOT_A_MEMBER');

    // --- 6. Reload persistence on Bob: restores from encrypted MediaCache with 0 S3 GETs ---
    let s3GetCountAfterReload = 0;
    bob.page.on('request', (req) => {
      if (req.method() === 'GET' && req.url().startsWith(S3_ENDPOINT)) {
        s3GetCountAfterReload += 1;
      }
    });

    await bob.page.goto(`${BASE}/home`);
    await expect(bob.page.getByTestId('conversations-list')).toBeVisible({ timeout: 20_000 });
    await bob.page.getByTestId('conversations-list').locator('[data-testid^="conversation-item-"]').first().click();

    const bobReloadedChat = bob.page.getByTestId('chat-screen');
    await expect(bobReloadedChat).toBeVisible();
    await expect(bobReloadedChat.getByTestId('chat-messages').locator('img[src^="blob:"]')).toBeVisible({ timeout: 20_000 });
    await expect(bobReloadedChat.getByTestId('chat-messages').locator('audio[src^="blob:"]')).toBeVisible({ timeout: 20_000 });
    await expect(bobReloadedChat.getByTestId('chat-messages').getByTestId('media-save-btn')).toBeVisible({ timeout: 20_000 });
    expect(s3GetCountAfterReload).toBe(0);

    // --- 7. Zero-leak assertions across raw IndexedDB, SeaweedFS S3, Postgres media_blobs, and all 8 service logs ---
    const forbiddenPlaintext = [
      EXIF_SENTINEL,
      VOICE_SENTINEL,
      MULTIPART_SENTINEL,
      IMAGE_FILENAME,
      VOICE_FILENAME,
      LARGE_FILENAME,
      IMAGE_MIME,
      VOICE_MIME,
      LARGE_MIME,
    ];

    // 7a. Raw IndexedDB `wisetalk-messages` and `wisetalk-media` on Bob.
    const rawIdb = await bob.page.evaluate(async () => {
      const readDb = (dbName: string, stores: string[]) =>
        new Promise<Array<{ db: string; store: string; sealed: boolean; text: string }>>((done, fail) => {
          const open = indexedDB.open(dbName);
          open.onerror = () => fail(open.error);
          open.onsuccess = () => {
            const idb = open.result;
            const tx = idb.transaction(stores, 'readonly');
            const out: Array<{ db: string; store: string; sealed: boolean; text: string }> = [];
            let pending = stores.length;
            for (const storeName of stores) {
              const req = tx.objectStore(storeName).getAll();
              req.onerror = () => fail(req.error);
              req.onsuccess = () => {
                for (const val of req.result as Array<{ iv?: Uint8Array; ct?: Uint8Array }>) {
                  let ctAscii = '';
                  if (val.ct instanceof Uint8Array) {
                    const limit = Math.min(val.ct.byteLength, 2048);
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

    expect(rawIdb.messagesRecords.length).toBeGreaterThanOrEqual(4); // >= 1 conversation + 3 media messages
    expect(rawIdb.messagesRecords.every((r) => r.sealed)).toBe(true);
    expect(rawIdb.mediaRecords.length).toBeGreaterThanOrEqual(3); // 3 cached decrypted blobs (sealed in IndexedDB)
    expect(rawIdb.mediaRecords.every((r) => r.sealed)).toBe(true);

    for (const rec of [...rawIdb.messagesRecords, ...rawIdb.mediaRecords]) {
      for (const token of forbiddenPlaintext) {
        expect(rec.text, `raw IndexedDB ${rec.db}/${rec.store} must not contain ${token}`).not.toContain(token);
      }
    }

    // 7b. Raw S3 object bytes in SeaweedFS.
    const s3Objects = await fetchS3ObjectBuffers();
    expect(s3Objects.length).toBeGreaterThanOrEqual(3);
    for (const obj of s3Objects) {
      for (const token of forbiddenPlaintext) {
        expect(obj.key, `S3 key must not contain ${token}`).not.toContain(token);
        expect(obj.bytes.includes(Buffer.from(token, 'utf8')), `S3 object ${obj.key} must not contain ${token}`).toBe(false);
      }
    }

    // 7c. Postgres `media` schema dump (`media.media_blobs` etc.).
    const mediaDbDump = await dumpSchemaText('media');
    expect(mediaDbDump.length).toBeGreaterThan(0);
    for (const token of forbiddenPlaintext) {
      expect(mediaDbDump, `Postgres media schema must not contain ${token}`).not.toContain(token);
    }

    // 7d. all 8 service logs.
    assertLogsContainNone(forbiddenPlaintext);

    await alice.page.screenshot({ path: join(ARTIFACTS, 'alice-media-final.png') });
    await bob.page.screenshot({ path: join(ARTIFACTS, 'bob-media-final.png') });

    expect(alice.problems).toEqual([]);
    expect(bob.problems).toEqual([]);
    expect(charlie.problems).toEqual([]);
  } finally {
    await Promise.allSettled([alice.context.close(), bob.context.close(), charlie.context.close()]);
  }
});
