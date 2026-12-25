import { ApiError, isApiErrorCode } from './errors';

/** What every edge REST client needs; `AuthApiOptions` and the clients of keys.ts take the same options. */
export interface HttpOptions {
  /** Origin of edge, no path. An empty string means the page's own origin (web served behind the same host as edge). */
  baseUrl: string;
  /** `web` sends `X-Client-Type: web` and cookies; `native` keeps the refresh token in the body. */
  clientType: 'web' | 'native';
  /** Install-scoped id, 16-128 characters of A-Z a-z 0-9 _ -, sent as X-Client-Fingerprint. */
  fingerprint: () => Promise<string>;
  /** Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export type Method = 'GET' | 'POST' | 'PUT';

/** One JSON call to edge. Resolves to the parsed body; every failure is an ApiError carrying the server's code (never its text). */
export function createRequest(options: HttpOptions) {
  const base = options.baseUrl.replace(/\/+$/, '');
  const web = options.clientType === 'web';

  return async function request(method: Method, path: string, body?: object, extra: Record<string, string> = {}): Promise<unknown> {
    const headers: Record<string, string> = {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-client-fingerprint': await options.fingerprint(),
      ...(web ? { 'x-client-type': 'web' } : {}),
      ...extra,
    };
    let res: Response;
    try {
      res = await (options.fetch ?? fetch)(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(web ? { credentials: 'include' as const } : {}),
      });
    } catch {
      throw new ApiError('NETWORK', 0);
    }
    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      throw new ApiError(isApiErrorCode(code) ? code : 'UNKNOWN', res.status);
    }
    return parsed;
  };
}
