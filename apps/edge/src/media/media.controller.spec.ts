import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  MediaClass,
  MediaServiceService,
  UploadMode,
  UploadState,
  type AbortUploadRequest,
  type CompleteUploadRequest,
  type GetDownloadUrlRequest,
  type GetUploadPartUrlsRequest,
  type GetUploadStatusRequest,
  type InitUploadRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';
const BLOB_ID = '5b0f6c0e-0000-4000-8000-000000000099';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({
  authorization: `Bearer ${signer({ accountId, deviceId }).token}`,
});

interface Fakes {
  initUpload?: (req: InitUploadRequest) => Promise<object>;
  getUploadPartUrls?: (req: GetUploadPartUrlsRequest) => Promise<object>;
  getUploadStatus?: (req: GetUploadStatusRequest) => Promise<object>;
  completeUpload?: (req: CompleteUploadRequest) => Promise<object>;
  abortUpload?: (req: AbortUploadRequest) => Promise<object>;
  getDownloadUrl?: (req: GetDownloadUrlRequest) => Promise<object>;
}

describe('Media routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];
  let calls: string[];

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
  });

  afterEach(async () => {
    await app?.close();
    await Promise.all(hosts.splice(0).map((h) => h.stop()));
    app = undefined;
  });

  async function startEdge(fakes: Fakes = {}): Promise<string> {
    calls = [];
    const media = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-media' });
    media.addService(MediaServiceService, {
      initUpload: unary(async (req: InitUploadRequest) => {
        calls.push(`init:${req.conversationId}`);
        return (
          fakes.initUpload ??
          (async () => ({
            blobId: BLOB_ID,
            uploadMode: UploadMode.UPLOAD_MODE_SINGLE,
            uploadUrl: 'http://s3.local/put',
            partSizeBytes: 0,
            partCount: 0,
            expiresAtMs: 1_700_000_000_000,
          }))
        )(req);
      }),
      getUploadPartUrls: unary(async (req: GetUploadPartUrlsRequest) => {
        calls.push(`partUrls:${req.blobId}`);
        return (
          fakes.getUploadPartUrls ??
          (async () => ({
            urls: req.partNumbers.map((partNumber) => ({
              partNumber,
              url: `http://s3.local/part-${partNumber}`,
              expiresAtMs: 1_700_000_000_000,
            })),
          }))
        )(req);
      }),
      getUploadStatus: unary(async (req: GetUploadStatusRequest) => {
        calls.push(`status:${req.blobId}`);
        return (
          fakes.getUploadStatus ??
          (async () => ({
            blobId: req.blobId,
            uploadState: UploadState.UPLOAD_STATE_UPLOADING,
            uploadMode: UploadMode.UPLOAD_MODE_MULTIPART,
            uploadedParts: [{ partNumber: 1, etag: '"abc"', sizeBytes: 5_242_880 }],
          }))
        )(req);
      }),
      completeUpload: unary(async (req: CompleteUploadRequest) => {
        calls.push(`complete:${req.blobId}`);
        return (
          fakes.completeUpload ??
          (async () => ({
            blobId: req.blobId,
            expiresAtMs: 1_702_592_000_000,
          }))
        )(req);
      }),
      abortUpload: unary(async (req: AbortUploadRequest) => {
        calls.push(`abort:${req.blobId}`);
        return (fakes.abortUpload ?? (async () => ({})))(req);
      }),
      getDownloadUrl: unary(async (req: GetDownloadUrlRequest) => {
        calls.push(`download:${req.blobId}`);
        return (
          fakes.getDownloadUrl ??
          (async () => ({
            downloadUrl: 'http://s3.local/get',
            ciphertextSizeBytes: 4096,
            expiresAtMs: 1_700_000_900_000,
          }))
        )(req);
      }),
    });
    hosts.push(media);
    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        mediaGrpcAddress: `127.0.0.1:${await media.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on all 6 media routes and makes zero upstream calls on 401', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };

    const checks = [
      fetch(`${url}/v1/media/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${url}/v1/media/uploads/${BLOB_ID}/part-urls`, { method: 'POST', headers: { 'content-type': 'application/json', ...expired }, body: '{}' }),
      fetch(`${url}/v1/media/uploads/${BLOB_ID}`, { headers: expired }),
      fetch(`${url}/v1/media/uploads/${BLOB_ID}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${url}/v1/media/uploads/${BLOB_ID}`, { method: 'DELETE', headers: expired }),
      fetch(`${url}/v1/media/${BLOB_ID}/download-url`, { method: 'POST', headers: { 'content-type': 'application/json', ...expired }, body: '{}' }),
    ];

    for (const res of await Promise.all(checks)) {
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it('round-trips all 6 media routes with authenticated identity and Cache-Control: no-store', async () => {
    const seenInit: InitUploadRequest[] = [];
    const seenComplete: CompleteUploadRequest[] = [];
    const url = await startEdge({
      initUpload: async (req) => {
        seenInit.push(req);
        return {
          blobId: BLOB_ID,
          uploadMode: UploadMode.UPLOAD_MODE_MULTIPART,
          uploadUrl: '',
          partSizeBytes: 5_242_880,
          partCount: 2,
          expiresAtMs: 1_700_000_000_000,
        };
      },
      completeUpload: async (req) => {
        seenComplete.push(req);
        return { blobId: req.blobId, expiresAtMs: 1_702_592_000_000 };
      },
    });

    const initRes = await fetch(`${url}/v1/media/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ conversationId: 'conv-1', ciphertextSizeBytes: 6_000_000, mediaClass: 'large' }),
    });
    expect(initRes.status).toBe(201);
    expect(initRes.headers.get('cache-control')).toBe('no-store');
    expect(await initRes.json()).toEqual({
      blobId: BLOB_ID,
      uploadMode: 'multipart',
      partSizeBytes: 5_242_880,
      partCount: 2,
      expiresAt: new Date(1_700_000_000_000).toISOString(),
    });
    expect(seenInit[0]).toMatchObject({
      conversationId: 'conv-1',
      ownerAccountId: ACCOUNT,
      ownerDeviceId: DEVICE,
      ciphertextSizeBytes: 6_000_000,
      mediaClass: MediaClass.MEDIA_CLASS_LARGE,
    });

    const partRes = await fetch(`${url}/v1/media/uploads/${BLOB_ID}/part-urls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ partNumbers: [1, 2] }),
    });
    expect(partRes.status).toBe(200);
    expect(partRes.headers.get('cache-control')).toBe('no-store');
    expect(await partRes.json()).toEqual({
      urls: [
        { partNumber: 1, url: 'http://s3.local/part-1', expiresAt: new Date(1_700_000_000_000).toISOString() },
        { partNumber: 2, url: 'http://s3.local/part-2', expiresAt: new Date(1_700_000_000_000).toISOString() },
      ],
    });

    const statusRes = await fetch(`${url}/v1/media/uploads/${BLOB_ID}`, { headers: bearer() });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get('cache-control')).toBe('no-store');
    expect(await statusRes.json()).toEqual({
      blobId: BLOB_ID,
      uploadState: 'uploading',
      uploadMode: 'multipart',
      uploadedParts: [{ partNumber: 1, etag: '"abc"', sizeBytes: 5_242_880 }],
    });

    const completeRes = await fetch(`${url}/v1/media/uploads/${BLOB_ID}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ parts: [{ partNumber: 1, etag: '"abc"' }] }),
    });
    expect(completeRes.status).toBe(200);
    expect(completeRes.headers.get('cache-control')).toBe('no-store');
    expect(await completeRes.json()).toEqual({
      blobId: BLOB_ID,
      expiresAt: new Date(1_702_592_000_000).toISOString(),
    });
    expect(seenComplete[0]).toEqual({
      blobId: BLOB_ID,
      requesterDeviceId: DEVICE,
      parts: [{ partNumber: 1, etag: '"abc"' }],
    });

    const abortRes = await fetch(`${url}/v1/media/uploads/${BLOB_ID}`, {
      method: 'DELETE',
      headers: bearer(),
    });
    expect(abortRes.status).toBe(204);
    expect(abortRes.headers.get('cache-control')).toBe('no-store');

    const dlRes = await fetch(`${url}/v1/media/${BLOB_ID}/download-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: '{}',
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('cache-control')).toBe('no-store');
    expect(await dlRes.json()).toEqual({
      downloadUrl: 'http://s3.local/get',
      ciphertextSizeBytes: 4096,
      expiresAt: new Date(1_700_000_900_000).toISOString(),
    });
  });

  it('maps all svc-media gRPC error codes to exact HTTP status codes and internal-auth failures to 502', async () => {
    const cases: { grpcCode: grpc.status; detail: string; httpStatus: number }[] = [
      { grpcCode: grpc.status.PERMISSION_DENIED, detail: 'NOT_A_MEMBER', httpStatus: 403 },
      { grpcCode: grpc.status.PERMISSION_DENIED, detail: 'FORBIDDEN', httpStatus: 403 },
      { grpcCode: grpc.status.NOT_FOUND, detail: 'BLOB_NOT_FOUND', httpStatus: 404 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, detail: 'BLOB_EXPIRED', httpStatus: 410 },
      { grpcCode: grpc.status.INVALID_ARGUMENT, detail: 'BLOB_TOO_LARGE', httpStatus: 413 },
      { grpcCode: grpc.status.RESOURCE_EXHAUSTED, detail: 'QUOTA_EXCEEDED', httpStatus: 429 },
      { grpcCode: grpc.status.INVALID_ARGUMENT, detail: 'SIZE_MISMATCH', httpStatus: 400 },
      { grpcCode: grpc.status.INVALID_ARGUMENT, detail: 'INVALID_REQUEST', httpStatus: 400 },
      { grpcCode: grpc.status.FAILED_PRECONDITION, detail: 'INVALID_STATE', httpStatus: 400 },
    ];

    let idx = 0;
    const url = await startEdge({
      getDownloadUrl: async () => {
        const c = cases[idx++];
        if (c === undefined) throw new GrpcError(grpc.status.PERMISSION_DENIED, 'Token not valid for this service');
        throw new GrpcError(c.grpcCode, c.detail);
      },
    });

    for (const c of cases) {
      const res = await fetch(`${url}/v1/media/${BLOB_ID}/download-url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer() },
        body: '{}',
      });
      expect(res.status).toBe(c.httpStatus);
      expect(await res.json()).toEqual({ statusCode: c.httpStatus, code: c.detail });
    }

    // Internal-auth PERMISSION_DENIED without a domain detail maps to 502
    const internalAuth = await fetch(`${url}/v1/media/${BLOB_ID}/download-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: '{}',
    });
    expect(internalAuth.status).toBe(502);
  });
});
