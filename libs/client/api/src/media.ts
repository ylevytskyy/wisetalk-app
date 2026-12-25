import type { HttpOptions } from './request';

export const MEDIA_API_ERROR_CODES = [
  'NOT_A_MEMBER',
  'FORBIDDEN',
  'BLOB_NOT_FOUND',
  'BLOB_EXPIRED',
  'BLOB_TOO_LARGE',
  'QUOTA_EXCEEDED',
  'SIZE_MISMATCH',
  'INVALID_REQUEST',
  'INVALID_STATE',
  'UNAUTHENTICATED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type MediaApiErrorCode = (typeof MEDIA_API_ERROR_CODES)[number];

const KNOWN_MEDIA_ERROR_CODES: ReadonlySet<string> = new Set(MEDIA_API_ERROR_CODES);

export const isMediaApiErrorCode = (value: unknown): value is MediaApiErrorCode =>
  typeof value === 'string' && KNOWN_MEDIA_ERROR_CODES.has(value);

export class MediaApiError extends Error {
  constructor(
    readonly code: MediaApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'MediaApiError';
  }
}

export type MediaClass = 'small' | 'large';
export type MediaUploadMode = 'single' | 'multipart';
export type MediaUploadState = 'uploading' | 'ready' | 'aborted' | 'failed';

export interface InitUploadRequest {
  conversationId: string;
  ciphertextSizeBytes: number;
  mediaClass: MediaClass;
}

export interface InitUploadResponse {
  blobId: string;
  uploadMode: MediaUploadMode;
  uploadUrl?: string;
  partSizeBytes?: number;
  partCount?: number;
  expiresAt: string;
}

export interface UploadPartUrl {
  partNumber: number;
  url: string;
  expiresAt: string;
}

export interface GetUploadPartUrlsResponse {
  urls: UploadPartUrl[];
}

export interface UploadedPartInfo {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface UploadStatusResponse {
  blobId: string;
  uploadState: MediaUploadState;
  uploadMode: MediaUploadMode;
  uploadedParts: UploadedPartInfo[];
}

export interface CompletedUploadPart {
  partNumber: number;
  etag: string;
}

export interface CompleteUploadResponse {
  blobId: string;
  expiresAt: string;
}

export interface DownloadUrlResponse {
  downloadUrl: string;
  ciphertextSizeBytes: number;
  expiresAt: string;
}

export interface PresignedTransferOptions {
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
}

export interface MediaApi {
  /** `POST /v1/media/uploads` */
  initUpload(accessToken: string, req: InitUploadRequest): Promise<InitUploadResponse>;
  /** `POST /v1/media/uploads/:blobId/part-urls` */
  getUploadPartUrls(accessToken: string, blobId: string, partNumbers: number[]): Promise<GetUploadPartUrlsResponse>;
  /** `GET /v1/media/uploads/:blobId` */
  getUploadStatus(accessToken: string, blobId: string): Promise<UploadStatusResponse>;
  /** `POST /v1/media/uploads/:blobId/complete` */
  completeUpload(accessToken: string, blobId: string, parts?: CompletedUploadPart[]): Promise<CompleteUploadResponse>;
  /** `DELETE /v1/media/uploads/:blobId` */
  abortUpload(accessToken: string, blobId: string): Promise<void>;
  /** `POST /v1/media/:blobId/download-url` */
  getDownloadUrl(accessToken: string, blobId: string): Promise<DownloadUrlResponse>;
  /** Direct `PUT` of raw ciphertext bytes to a presigned S3 URL (no WiseTalk auth headers). */
  putPresignedUrl(url: string, body: Uint8Array, options?: PresignedTransferOptions): Promise<{ etag?: string }>;
  /** Direct `GET` of raw ciphertext bytes from a presigned S3 URL (no WiseTalk auth headers). */
  getPresignedUrl(url: string, options?: PresignedTransferOptions): Promise<Uint8Array>;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === 'AbortError';
}

function concatUint8Arrays(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function createMediaApi(options: HttpOptions): MediaApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const web = options.clientType === 'web';
  const fetchFn = options.fetch ?? fetch;

  async function edgeRequest(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    accessToken: string,
    body?: object,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-client-fingerprint': await options.fingerprint(),
      ...(web ? { 'x-client-type': 'web' } : {}),
      authorization: `Bearer ${accessToken}`,
    };

    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(web ? { credentials: 'include' as const } : {}),
      });
    } catch {
      throw new MediaApiError('NETWORK', 0);
    }

    if (res.status === 204 && res.ok) {
      return undefined;
    }

    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      throw new MediaApiError(isMediaApiErrorCode(code) ? code : 'UNKNOWN', res.status);
    }
    return parsed;
  }

  return {
    async initUpload(accessToken, req) {
      return (await edgeRequest('POST', '/v1/media/uploads', accessToken, req)) as InitUploadResponse;
    },

    async getUploadPartUrls(accessToken, blobId, partNumbers) {
      const path = `/v1/media/uploads/${encodeURIComponent(blobId)}/part-urls`;
      return (await edgeRequest('POST', path, accessToken, { partNumbers })) as GetUploadPartUrlsResponse;
    },

    async getUploadStatus(accessToken, blobId) {
      const path = `/v1/media/uploads/${encodeURIComponent(blobId)}`;
      return (await edgeRequest('GET', path, accessToken)) as UploadStatusResponse;
    },

    async completeUpload(accessToken, blobId, parts = []) {
      const path = `/v1/media/uploads/${encodeURIComponent(blobId)}/complete`;
      return (await edgeRequest('POST', path, accessToken, { parts })) as CompleteUploadResponse;
    },

    async abortUpload(accessToken, blobId) {
      const path = `/v1/media/uploads/${encodeURIComponent(blobId)}`;
      await edgeRequest('DELETE', path, accessToken);
    },

    async getDownloadUrl(accessToken, blobId) {
      const path = `/v1/media/${encodeURIComponent(blobId)}/download-url`;
      return (await edgeRequest('POST', path, accessToken, {})) as DownloadUrlResponse;
    },

    async putPresignedUrl(url, body, transferOptions) {
      const signal = transferOptions?.signal;
      if (signal?.aborted) {
        const abortErr = new Error('Upload aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const payload = new Uint8Array(body);
      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'PUT',
          body: payload,
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        throw new MediaApiError('NETWORK', 0);
      }

      if (!res.ok) {
        throw new MediaApiError('UNKNOWN', res.status);
      }

      transferOptions?.onProgress?.(body.byteLength, body.byteLength);
      const etag = res.headers.get('etag') ?? undefined;
      return etag === undefined ? {} : { etag };
    },

    async getPresignedUrl(url, transferOptions) {
      const signal = transferOptions?.signal;
      if (signal?.aborted) {
        const abortErr = new Error('Download aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'GET',
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        throw new MediaApiError('NETWORK', 0);
      }

      if (!res.ok) {
        throw new MediaApiError('UNKNOWN', res.status);
      }

      const contentLengthHeader = res.headers.get('content-length');
      const declaredTotal = contentLengthHeader !== null ? Number(contentLengthHeader) : 0;
      const total = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : 0;

      if (res.body !== null && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              loaded += value.byteLength;
              transferOptions?.onProgress?.(loaded, total || loaded);
            }
          }
        } catch (err) {
          if (isAbortError(err, signal)) throw err;
          throw new MediaApiError('NETWORK', 0);
        }
        return concatUint8Arrays(chunks, loaded);
      }

      const bytes = new Uint8Array(await res.arrayBuffer());
      transferOptions?.onProgress?.(bytes.byteLength, total || bytes.byteLength);
      return bytes;
    },
  };
}
