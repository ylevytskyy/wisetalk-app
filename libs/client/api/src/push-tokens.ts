import type { HttpOptions } from './request';

export const PUSH_TOKENS_API_ERROR_CODES = [
  'INVALID_REQUEST',
  'PLAINTEXT_FIELD_REJECTED',
  'UNAUTHENTICATED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type PushTokensApiErrorCode = (typeof PUSH_TOKENS_API_ERROR_CODES)[number];

const KNOWN_PUSH_TOKENS_ERROR_CODES: ReadonlySet<string> = new Set(PUSH_TOKENS_API_ERROR_CODES);

export const isPushTokensApiErrorCode = (value: unknown): value is PushTokensApiErrorCode =>
  typeof value === 'string' && KNOWN_PUSH_TOKENS_ERROR_CODES.has(value);

export class PushTokensApiError extends Error {
  constructor(
    readonly code: PushTokensApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'PushTokensApiError';
  }
}

export type PushPlatform = 'ios' | 'android' | 'web';
export type PushTokenKind = 'apns_voip' | 'apns_alert' | 'fcm';

export interface RegisterPushTokenRequest {
  platform: PushPlatform;
  tokenKind: PushTokenKind;
  token: string;
  bundleId?: string;
}

export interface PushTokensApi {
  /** `PUT /v1/devices/me/push-tokens` */
  registerPushToken(accessToken: string, req: RegisterPushTokenRequest): Promise<void>;
  /** `DELETE /v1/devices/me/push-tokens/:tokenKind` */
  unregisterPushToken(accessToken: string, tokenKind: PushTokenKind): Promise<void>;
}

export function createPushTokensApi(options: HttpOptions): PushTokensApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const web = options.clientType === 'web';
  const fetchFn = options.fetch ?? fetch;

  async function edgeRequest(
    method: 'PUT' | 'DELETE',
    path: string,
    accessToken: string,
    body?: object,
  ): Promise<void> {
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
      throw new PushTokensApiError('NETWORK', 0);
    }

    if (res.status === 204 && res.ok) {
      return;
    }

    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      throw new PushTokensApiError(isPushTokensApiErrorCode(code) ? code : 'UNKNOWN', res.status);
    }
  }

  return {
    async registerPushToken(accessToken, req) {
      await edgeRequest('PUT', '/v1/devices/me/push-tokens', accessToken, req);
    },

    async unregisterPushToken(accessToken, tokenKind) {
      await edgeRequest(
        'DELETE',
        `/v1/devices/me/push-tokens/${encodeURIComponent(tokenKind)}`,
        accessToken,
      );
    },
  };
}
