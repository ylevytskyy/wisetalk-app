import type { HttpOptions } from './request';

export const TRANSFERS_API_ERROR_CODES = [
  'INVALID_REQUEST',
  'BLOB_TOO_LARGE',
  'FORBIDDEN',
  'BLOB_NOT_FOUND',
  'BLOB_EXPIRED',
  'UNAUTHENTICATED',
  'DEVICE_REVOKED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type TransfersApiErrorCode = (typeof TRANSFERS_API_ERROR_CODES)[number];

const KNOWN_CODES: ReadonlySet<string> = new Set(TRANSFERS_API_ERROR_CODES);

export class TransfersApiError extends Error {
  constructor(
    readonly code: TransfersApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'TransfersApiError';
  }
}

export interface InitTransferUploadResponse {
  transferId: string;
  uploadUrl: string;
  expiresAtMs: number;
}

export interface TransferDownloadUrlResponse {
  downloadUrl: string;
  ciphertextSizeBytes: number;
  expiresAtMs: number;
}

export interface TransfersApi {
  initTransferUpload(
    accessToken: string,
    input: { targetDeviceId: string; ciphertextSizeBytes: number },
  ): Promise<InitTransferUploadResponse>;
  getTransferDownloadUrl(accessToken: string, transferId: string): Promise<TransferDownloadUrlResponse>;
  ackTransferBlob(accessToken: string, transferId: string): Promise<{ deleted: true }>;
  uploadCiphertext(uploadUrl: string, ciphertext: Uint8Array): Promise<void>;
  downloadCiphertext(downloadUrl: string): Promise<Uint8Array>;
}

export function createTransfersApi(options: HttpOptions): TransfersApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? globalThis.fetch;

  async function request<T>(method: string, path: string, accessToken: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new TransfersApiError('NETWORK', 0);
    }

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }

    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      const mapped: TransfersApiErrorCode =
        typeof code === 'string' && KNOWN_CODES.has(code)
          ? (code as TransfersApiErrorCode)
          : res.status === 401
            ? 'UNAUTHENTICATED'
            : 'UNKNOWN';
      throw new TransfersApiError(mapped, res.status);
    }

    return parsed as T;
  }

  return {
    initTransferUpload: (accessToken, input) => request('POST', '/v1/transfers/init', accessToken, input),
    getTransferDownloadUrl: (accessToken, transferId) =>
      request('GET', `/v1/transfers/${encodeURIComponent(transferId)}/download-url`, accessToken),
    ackTransferBlob: (accessToken, transferId) =>
      request('POST', `/v1/transfers/${encodeURIComponent(transferId)}/ack`, accessToken, {}),
    async uploadCiphertext(uploadUrl, ciphertext) {
      let res: Response;
      try {
        res = await fetchFn(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: ciphertext as unknown as BodyInit,
        });
      } catch {
        throw new TransfersApiError('NETWORK', 0);
      }
      if (!res.ok) throw new TransfersApiError('UNKNOWN', res.status);
    },
    async downloadCiphertext(downloadUrl) {
      let res: Response;
      try {
        res = await fetchFn(downloadUrl, { method: 'GET' });
      } catch {
        throw new TransfersApiError('NETWORK', 0);
      }
      if (!res.ok) throw new TransfersApiError('UNKNOWN', res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
