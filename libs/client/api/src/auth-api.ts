import { createRequest, type HttpOptions } from './request';

/** What edge answers for a Session. Web clients get no `refreshToken`: it travels in an HttpOnly cookie (ADR 0008). */
export interface SessionBody {
  accessToken: string;
  /** Unix seconds. */
  accessExpiresAt: number;
  refreshToken?: string;
  /** Unix seconds. */
  refreshExpiresAt: number;
}

export interface VerifyRequest {
  /** E.164, for example +380501234567. */
  phone: string;
  /** The 6-digit one-time code. */
  code: string;
  deviceName: string;
  /** Raw 32-byte Ed25519 public key of the Device. */
  identityPublicKey: Uint8Array;
  /** The Registration Lock PIN, when the number has one. */
  pin?: string;
}

export interface VerifyResponse {
  accountId: string;
  deviceId: string;
  session: SessionBody;
}

export type AuthApiOptions = HttpOptions;

export interface AuthApi {
  requestCode(phone: string): Promise<void>;
  verify(request: VerifyRequest): Promise<VerifyResponse>;
  /** Web: no argument, the cookie carries the token. Native: the stored refresh token. */
  refresh(refreshToken?: string): Promise<SessionBody>;
  /** Sets the PIN of the signed-in Account; replacing one needs `currentPin`. */
  setPin(accessToken: string, pins: { pin: string; currentPin?: string }): Promise<void>;
  verifyPin(request: { phone: string; code: string; pin?: string }): Promise<{ pinRequired: boolean }>;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function createAuthApi(options: AuthApiOptions): AuthApi {
  const call = createRequest(options);
  const web = options.clientType === 'web';

  return {
    async requestCode(phone) {
      await call('POST', '/v1/auth/code', { phone });
    },
    async verify({ identityPublicKey, pin, ...rest }) {
      return (await call('POST', '/v1/auth/verify', { ...rest, identityPublicKey: toBase64(identityPublicKey), ...(pin === undefined ? {} : { pin }) })) as VerifyResponse;
    },
    async refresh(refreshToken) {
      const out = (await call('POST', '/v1/auth/refresh', web ? {} : { refreshToken })) as { session: SessionBody };
      return out.session;
    },
    async setPin(accessToken, { pin, currentPin }) {
      await call('PUT', '/v1/auth/pin', { pin, ...(currentPin === undefined ? {} : { currentPin }) }, { authorization: `Bearer ${accessToken}` });
    },
    async verifyPin({ pin, ...rest }) {
      return (await call('POST', '/v1/auth/pin/verify', { ...rest, ...(pin === undefined ? {} : { pin }) })) as { pinRequired: boolean };
    },
  };
}
