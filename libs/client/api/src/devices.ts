import type { SessionBody } from './auth-api';
import type { HttpOptions } from './request';

export const DEVICES_API_ERROR_CODES = [
  'INVALID_DEVICE',
  'INVALID_REQUEST',
  'PRIMARY_DEVICE_REQUIRED',
  'CANNOT_REVOKE_PRIMARY',
  'DEVICE_NOT_FOUND',
  'DEVICE_REVOKED',
  'LINK_SESSION_NOT_FOUND',
  'LINK_SESSION_EXPIRED',
  'LINK_KEY_MISMATCH',
  'MAX_DEVICES_REACHED',
  'UNAUTHENTICATED',
  'RATE_LIMITED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type DevicesApiErrorCode = (typeof DEVICES_API_ERROR_CODES)[number];

const KNOWN_CODES: ReadonlySet<string> = new Set(DEVICES_API_ERROR_CODES);

export class DevicesApiError extends Error {
  constructor(
    readonly code: DevicesApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'DevicesApiError';
  }
}

export interface DeviceDto {
  deviceId: string;
  slot: number;
  role: 'primary' | 'linked';
  name: string;
  /** Base64-encoded 32-byte Ed25519 identity public key. */
  identityPublicKey: string;
  /** Unix seconds. */
  createdAt: number;
  isCurrent: boolean;
}

export interface CreateLinkSessionResponse {
  sessionId: string;
  pollSecret: string;
  expiresAtMs: number;
}

export type CompleteLinkSessionResponse =
  | { status: 'pending' }
  | {
      status: 'approved';
      accountId: string;
      deviceId: string;
      slot: number;
      primaryDeviceId: string;
      session: SessionBody;
    };

export interface HistoryReadyResponse {
  ready: boolean;
  /** Base64-encoded AEAD-sealed manifest bytes. */
  sealedManifest?: string;
  primaryDeviceId?: string;
  expiresAtMs?: number;
}

export interface DevicesApi {
  listDevices(accessToken: string): Promise<{ devices: DeviceDto[] }>;
  revokeDevice(accessToken: string, deviceId: string): Promise<{ revoked: true }>;
  createLinkSession(input: { deviceName: string; identityPublicKey: string }): Promise<CreateLinkSessionResponse>;
  approveLinkSession(
    accessToken: string,
    sessionId: string,
    input: { expectedIdentityPublicKey: string; deviceName?: string },
  ): Promise<{ linkedDevice: DeviceDto }>;
  completeLinkSession(sessionId: string, input: { pollSecret: string }): Promise<CompleteLinkSessionResponse>;
  publishHistoryReady(
    accessToken: string,
    sessionId: string,
    input: { targetDeviceId: string; sealedManifest: string },
  ): Promise<{ expiresAtMs: number }>;
  getHistoryReady(accessToken: string, sessionId: string): Promise<HistoryReadyResponse>;
}

export type DevicesApiOptions = HttpOptions;

export function createDevicesApi(options: DevicesApiOptions): DevicesApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? globalThis.fetch;
  const isWeb = options.clientType === 'web';

  async function request<T>(
    method: string,
    path: string,
    opts?: { accessToken?: string; body?: unknown; includeClientType?: boolean },
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts?.accessToken !== undefined) headers['Authorization'] = `Bearer ${opts.accessToken}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts?.includeClientType && isWeb) headers['X-Client-Type'] = 'web';

    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers,
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        ...(isWeb ? { credentials: 'include' as RequestCredentials } : {}),
      });
    } catch {
      throw new DevicesApiError('NETWORK', 0);
    }

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }

    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      const mapped: DevicesApiErrorCode =
        typeof code === 'string' && KNOWN_CODES.has(code)
          ? (code as DevicesApiErrorCode)
          : res.status === 401
            ? 'UNAUTHENTICATED'
            : res.status === 429
              ? 'RATE_LIMITED'
              : 'UNKNOWN';
      throw new DevicesApiError(mapped, res.status);
    }

    return parsed as T;
  }

  return {
    listDevices: (accessToken) => request('GET', '/v1/devices', { accessToken }),
    revokeDevice: (accessToken, deviceId) =>
      request('DELETE', `/v1/devices/${encodeURIComponent(deviceId)}`, { accessToken }),
    createLinkSession: (input) => request('POST', '/v1/devices/link/sessions', { body: input }),
    approveLinkSession: (accessToken, sessionId, input) =>
      request('POST', `/v1/devices/link/sessions/${encodeURIComponent(sessionId)}/approve`, {
        accessToken,
        body: input,
      }),
    completeLinkSession: (sessionId, input) =>
      request('POST', `/v1/devices/link/sessions/${encodeURIComponent(sessionId)}/complete`, {
        body: input,
        includeClientType: true,
      }),
    publishHistoryReady: (accessToken, sessionId, input) =>
      request('POST', `/v1/devices/link/sessions/${encodeURIComponent(sessionId)}/history`, {
        accessToken,
        body: input,
      }),
    getHistoryReady: (accessToken, sessionId) =>
      request('GET', `/v1/devices/link/sessions/${encodeURIComponent(sessionId)}/history`, { accessToken }),
  };
}
