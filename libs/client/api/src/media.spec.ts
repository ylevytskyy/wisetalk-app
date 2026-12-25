import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createMediaApi, MediaApiError, type MediaApiErrorCode } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  bodyText: string;
  bodyBytes: Uint8Array;
}

let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: {
  status: number;
  body?: unknown;
  rawBody?: Uint8Array;
  headers?: Record<string, string>;
} = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        bodyText: buf.toString('utf8'),
        bodyBytes: new Uint8Array(buf),
      });
      if (reply.rawBody !== undefined) {
        res.writeHead(reply.status, {
          'content-type': 'application/octet-stream',
          'content-length': String(reply.rawBody.byteLength),
          ...reply.headers,
        });
        res.end(Buffer.from(reply.rawBody));
        return;
      }
      if (reply.status === 204) {
        res.writeHead(204, reply.headers);
        res.end();
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((done) => server.close(done)));

afterEach(() => {
  seen = [];
  reply = { status: 200, body: {} };
});

const FINGERPRINT = 'install-media-123456';
const media = () => createMediaApi({ baseUrl, clientType: 'native', fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as MediaApiError);

describe('createMediaApi', () => {
  it('initiates an upload via POST /v1/media/uploads', async () => {
    reply = {
      status: 201,
      body: {
        blobId: 'blob-1',
        uploadMode: 'single',
        uploadUrl: 'https://s3.example/put',
        expiresAt: '2026-11-25T00:00:00.000Z',
      },
    };

    const out = await media().initUpload('tok', {
      conversationId: 'conv-1',
      ciphertextSizeBytes: 1024,
      mediaClass: 'small',
    });

    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/media/uploads' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({
      conversationId: 'conv-1',
      ciphertextSizeBytes: 1024,
      mediaClass: 'small',
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok');
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
  });

  it('requests multipart part URLs via POST /v1/media/uploads/:blobId/part-urls', async () => {
    reply = {
      status: 200,
      body: {
        urls: [
          { partNumber: 1, url: 'https://s3.example/p1', expiresAt: '2026-11-25T00:00:00.000Z' },
          { partNumber: 2, url: 'https://s3.example/p2', expiresAt: '2026-11-25T00:00:00.000Z' },
        ],
      },
    };

    const out = await media().getUploadPartUrls('tok', 'blob-1', [1, 2]);
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/media/uploads/blob-1/part-urls' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({ partNumbers: [1, 2] });
  });

  it('fetches upload status via GET /v1/media/uploads/:blobId', async () => {
    reply = {
      status: 200,
      body: {
        blobId: 'blob-1',
        uploadState: 'uploading',
        uploadMode: 'multipart',
        uploadedParts: [{ partNumber: 1, etag: '"abc"', sizeBytes: 5_242_880 }],
      },
    };

    const out = await media().getUploadStatus('tok', 'blob-1');
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/media/uploads/blob-1' });
  });

  it('completes an upload via POST /v1/media/uploads/:blobId/complete', async () => {
    reply = { status: 200, body: { blobId: 'blob-1', expiresAt: '2026-12-24T00:00:00.000Z' } };

    const out = await media().completeUpload('tok', 'blob-1', [{ partNumber: 1, etag: '"e1"' }]);
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/media/uploads/blob-1/complete' });
    expect(JSON.parse(seen[0].bodyText)).toEqual({ parts: [{ partNumber: 1, etag: '"e1"' }] });
  });

  it('aborts an upload via DELETE /v1/media/uploads/:blobId (204)', async () => {
    reply = { status: 204 };

    await expect(media().abortUpload('tok', 'blob-1')).resolves.toBeUndefined();
    expect(seen[0]).toMatchObject({ method: 'DELETE', url: '/v1/media/uploads/blob-1' });
  });

  it('requests download URL via POST /v1/media/:blobId/download-url', async () => {
    reply = {
      status: 200,
      body: {
        downloadUrl: 'https://s3.example/get',
        ciphertextSizeBytes: 2048,
        expiresAt: '2026-11-25T00:00:00.000Z',
      },
    };

    const out = await media().getDownloadUrl('tok', 'blob-1');
    expect(out).toEqual(reply.body);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/media/blob-1/download-url' });
  });

  it.each<[number, MediaApiErrorCode]>([
    [403, 'NOT_A_MEMBER'],
    [403, 'FORBIDDEN'],
    [404, 'BLOB_NOT_FOUND'],
    [410, 'BLOB_EXPIRED'],
    [413, 'BLOB_TOO_LARGE'],
    [429, 'QUOTA_EXCEEDED'],
    [400, 'SIZE_MISMATCH'],
    [400, 'INVALID_REQUEST'],
    [400, 'INVALID_STATE'],
  ])('maps %s %s into MediaApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(
      media().initUpload('tok', { conversationId: 'conv-1', ciphertextSizeBytes: 128, mediaClass: 'small' }),
    );
    expect(err).toBeInstanceOf(MediaApiError);
    expect(err).toMatchObject({ name: 'MediaApiError', status, code });
  });

  it('uploads raw bytes to a presigned PUT URL without auth headers and reads ETag', async () => {
    reply = { status: 200, body: {}, headers: { ETag: '"part-etag-1"' } };
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const progress: Array<[number, number]> = [];

    const out = await media().putPresignedUrl(`${baseUrl}/s3/upload`, payload, {
      onProgress: (loaded, total) => progress.push([loaded, total]),
    });

    expect(out).toEqual({ etag: '"part-etag-1"' });
    expect(seen[0].method).toBe('PUT');
    expect(seen[0].url).toBe('/s3/upload');
    expect(seen[0].bodyBytes).toEqual(payload);
    expect(seen[0].headers['authorization']).toBeUndefined();
    expect(seen[0].headers['x-client-fingerprint']).toBeUndefined();
    expect(progress[progress.length - 1]).toEqual([5, 5]);
  });

  it('downloads raw bytes from a presigned GET URL with progress', async () => {
    const expected = new Uint8Array([10, 20, 30, 40, 50, 60]);
    reply = { status: 200, rawBody: expected };
    const progress: Array<[number, number]> = [];

    const bytes = await media().getPresignedUrl(`${baseUrl}/s3/download`, {
      onProgress: (loaded, total) => progress.push([loaded, total]),
    });

    expect(bytes).toEqual(expected);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].headers['authorization']).toBeUndefined();
    expect(progress[progress.length - 1]).toEqual([6, 6]);
  });

  it('propagates AbortError when presigned transfer is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      media().putPresignedUrl(`${baseUrl}/s3/upload`, new Uint8Array([1, 2, 3]), {
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});
