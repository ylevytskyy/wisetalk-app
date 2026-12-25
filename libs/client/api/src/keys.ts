import { fromBase64, toBase64 } from './encoding';
import { createRequest, type HttpOptions } from './request';

/** What a Device publishes (libs/client/crypto/fixtures/README.md); the same shape as client-crypto's `Envelope`. */
export interface PublishEnvelope {
  deviceId: string;
  /** The one-time KeyPackages. */
  packages: Uint8Array[];
  lastResort: Uint8Array;
  /** Ed25519 over the deviceId and the digest of the packages, 64 bytes. */
  signature: Uint8Array;
}

/** One KeyPackage claimed for a peer's Device. */
export interface ClaimedKeyPackage {
  package: Uint8Array;
  lastResort: boolean;
}

export interface KeysApi {
  /** `PUT /v1/keys`: adds the packages to the Device's pool and replaces its last-resort package. Resolves to the one-time packages now held. */
  publish(accessToken: string, envelope: PublishEnvelope): Promise<{ available: number }>;
  /** `GET /v1/keys/count`: one-time packages the Device has left, and whether its last-resort package is held. */
  count(accessToken: string): Promise<{ available: number; hasLastResort: boolean }>;
  /** `POST /v1/keys/claim`: claims one MLS KeyPackage for a peer's Device. */
  claim(accessToken: string, deviceId: string): Promise<ClaimedKeyPackage>;
}

/** What a client sees of a Notice (ADR 0009): the outcome and when (unix seconds). Nothing about who attempted it. */
export interface Notice {
  id: string;
  outcome: string;
  createdAt: number;
}

export interface NoticesApi {
  /** `GET /v1/auth/notices`: Notices addressed to the signed-in Device, newest first. */
  list(accessToken: string): Promise<Notice[]>;
  /**
   * `POST /v1/auth/notices/final`: the one read left to a Device revoked by a re-registration (ADR 0009). Native passes its last
   * refresh token; web passes nothing and the cookie carries it. The token is spent by a successful read. 401 INVALID_REFRESH
   * for every refusal.
   */
  readFinal(refreshToken?: string): Promise<Notice[]>;
}

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

const isNotice = (value: unknown): value is Notice => {
  const n = value as Partial<Notice> | null;
  return typeof n?.id === 'string' && typeof n.outcome === 'string' && typeof n.createdAt === 'number';
};

const noticesOf = (body: unknown): Notice[] => {
  const list = (body as { notices?: unknown } | undefined)?.notices;
  return Array.isArray(list) ? list.filter(isNotice).map(({ id, outcome, createdAt }) => ({ id, outcome, createdAt })) : [];
};

export function createKeysApi(options: HttpOptions): KeysApi {
  const request = createRequest(options);
  return {
    async publish(accessToken, { deviceId, packages, lastResort, signature }) {
      const body = { deviceId, packages: packages.map(toBase64), lastResort: toBase64(lastResort), signature: toBase64(signature) };
      return (await request('PUT', '/v1/keys', body, bearer(accessToken))) as { available: number };
    },
    async count(accessToken) {
      return (await request('GET', '/v1/keys/count', undefined, bearer(accessToken))) as { available: number; hasLastResort: boolean };
    },
    async claim(accessToken, deviceId) {
      const res = (await request('POST', '/v1/keys/claim', { deviceId }, bearer(accessToken))) as {
        package: string;
        lastResort: boolean;
      };
      return { package: fromBase64(res.package), lastResort: Boolean(res.lastResort) };
    },
  };
}

export function createNoticesApi(options: HttpOptions): NoticesApi {
  const request = createRequest(options);
  const web = options.clientType === 'web';
  return {
    async list(accessToken) {
      return noticesOf(await request('GET', '/v1/auth/notices', undefined, bearer(accessToken)));
    },
    async readFinal(refreshToken) {
      return noticesOf(await request('POST', '/v1/auth/notices/final', web ? {} : { refreshToken }));
    },
  };
}
