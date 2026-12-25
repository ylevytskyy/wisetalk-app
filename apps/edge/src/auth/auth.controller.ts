import { status } from '@grpc/grpc-js';
import { Body, Controller, Headers, HttpCode, HttpException, Inject, Post, Req, Res } from '@nestjs/common';
import type { Session } from '@wisetalk/contracts-proto';
import { grpcToHttpStatus } from '@wisetalk/server-grpc';
import { IdentityClient } from '../identity/identity.client';
import { clearRefreshCookie, isWebClient, readRefreshCookie, refreshCookie } from './cookie';

const E164 = /^\+\d{8,15}$/;
const FINGERPRINT = /^[A-Za-z0-9_-]{16,128}$/;
/** Codes svc-identity may put in a failure; anything else is replaced, as downstream text can carry internals. */
const FORWARDED = new Set([
  'RATE_LIMITED',
  'UNSUPPORTED_REGION',
  'INVALID_PHONE',
  'PROVIDER_UNAVAILABLE',
  'INVALID_CODE',
  'INVALID_DEVICE',
  'PIN_REQUIRED',
  'INVALID_PIN',
  'REGISTRATION_LOCKED',
  'INVALID_PIN_FORMAT',
]);
/** HTTP status of the Registration Lock refusals (svc-identity answers all three with FAILED_PRECONDITION). 423 is what Signal's registration lock uses. */
const LOCK_HTTP: Record<string, number> = { PIN_REQUIRED: 403, INVALID_PIN: 403, REGISTRATION_LOCKED: 423 };
const CODE = /^\d{6}$/;
/** Registration Lock PIN: exactly 6 ASCII digits. */
export const PIN = /^[0-9]{6}$/;
const MAX_DEVICE_NAME = 64;
/** Standard base64 of exactly 32 bytes: 43 characters and one `=`. */
const KEY_BASE64 = /^[A-Za-z0-9+/]{43}=$/;
const MAX_REFRESH_TOKEN = 512;

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

/** What a client sees of a Session. The refresh token goes in a cookie for web clients and in the body for the rest. */
export interface SessionBody {
  accessToken: string;
  /** Unix seconds. */
  accessExpiresAt: number;
  refreshToken?: string;
  /** Unix seconds. */
  refreshExpiresAt: number;
}

/** Shapes the Session for the client by the web/body rule (ADR 0008) and keeps proxies and browsers from caching it. */
function deliverSession(session: Session | undefined, web: boolean, res: ResponseHeaders): SessionBody {
  if (session === undefined) throw new HttpException('upstream error (no session)', 502);
  res.setHeader('Cache-Control', 'no-store');
  const { accessToken, accessExpiresAt, refreshToken, refreshExpiresAt } = session;
  if (web) {
    res.setHeader('Set-Cookie', refreshCookie(refreshToken, refreshExpiresAt));
    return { accessToken, accessExpiresAt, refreshExpiresAt };
  }
  return { accessToken, accessExpiresAt, refreshToken, refreshExpiresAt };
}

export function fail(httpStatus: number, code: string): HttpException {
  return new HttpException({ statusCode: httpStatus, code }, httpStatus);
}

@Controller('v1/auth')
export class AuthController {
  constructor(@Inject(IdentityClient) private readonly identity: IdentityClient) {}

  /**
   * Requests a one-time code. Checks the number's region and the fingerprint here, before svc-identity or any provider is
   * called. The answer is the same for every accepted number: nothing says whether it has an Account.
   */
  @Post('code')
  @HttpCode(202)
  async requestCode(@Body() body: unknown, @Headers('x-client-fingerprint') fingerprint: string | undefined, @Req() req: { ip?: string }): Promise<object> {
    const phone = (body as { phone?: unknown } | null)?.phone;
    if (typeof phone !== 'string' || !E164.test(phone)) throw fail(400, 'INVALID_PHONE');
    if (!phone.startsWith('+380')) throw fail(400, 'UNSUPPORTED_REGION');
    if (fingerprint === undefined || !FINGERPRINT.test(fingerprint)) throw fail(400, 'INVALID_FINGERPRINT');
    try {
      await this.identity.requestCode({ phone, clientIp: req.ip ?? '', fingerprint });
      return {};
    } catch (err) {
      throw upstreamFailure(err);
    }
  }

  /**
   * Checks the one-time code and registers the first Device. `identityPublicKey` is the Device's raw 32-byte Ed25519 public
   * key, standard base64. Answers the new ids and the first Session: with `X-Client-Type: web` the refresh token travels in an
   * HttpOnly cookie, otherwise in the body. Entries are limited per number and per client address (the address edge saw is
   * passed on): 429 RATE_LIMITED.
   */
  @Post('verify')
  async verify(
    @Body() body: unknown,
    @Headers('x-client-type') clientType: string | undefined,
    @Req() req: { ip?: string },
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ accountId: string; deviceId: string; session: SessionBody }> {
    const { phone, code, deviceName, identityPublicKey, pin } = (body ?? {}) as Record<string, unknown>;
    if (typeof phone !== 'string' || !E164.test(phone)) throw fail(400, 'INVALID_PHONE');
    if (!phone.startsWith('+380')) throw fail(400, 'UNSUPPORTED_REGION');
    if (typeof code !== 'string' || !CODE.test(code)) throw fail(400, 'INVALID_CODE');
    if (typeof deviceName !== 'string' || deviceName.trim().length === 0 || deviceName.length > MAX_DEVICE_NAME) throw fail(400, 'INVALID_DEVICE');
    if (typeof identityPublicKey !== 'string' || !KEY_BASE64.test(identityPublicKey)) throw fail(400, 'INVALID_DEVICE');
    if (pin !== undefined && (typeof pin !== 'string' || !PIN.test(pin))) throw fail(400, 'INVALID_PIN_FORMAT');
    try {
      const { accountId, deviceId, session } = await this.identity.verifyCode({ phone, code, deviceName, identityPublicKey: Buffer.from(identityPublicKey, 'base64'), pin: pin ?? '', clientIp: req.ip ?? '' });
      return { accountId, deviceId, session: deliverSession(session, isWebClient(clientType), res) };
    } catch (err) {
      throw upstreamFailure(err);
    }
  }

  /**
   * Trades a refresh token for a new Session; the token is spent. Web clients (`X-Client-Type: web`) present it only as the
   * cookie, which is read only on that header (a cross-site form post can not set it, so it can not ride the cookie); other
   * clients put it in the body as `{refreshToken}`. Every refusal is the same 401 INVALID_REFRESH and leaves the web cookie alone: a Device
   * revoked by re-registration still needs it for `POST notices/final` (ADR 0009), and edge can not tell that refusal from the
   * others, so none of them touches the cookie (a differing Set-Cookie would say which token state it was). `notices/final` clears it.
   * A web client sends `{}` as the JSON body (every POST needs one).
   */
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body() body: unknown,
    @Headers('x-client-type') clientType: string | undefined,
    @Headers('cookie') cookie: string | undefined,
    @Req() req: { ip?: string },
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ session: SessionBody }> {
    const web = isWebClient(clientType);
    const presented = web ? readRefreshCookie(cookie) : (body as { refreshToken?: unknown } | null)?.refreshToken;
    if (typeof presented !== 'string' || presented === '' || presented.length > MAX_REFRESH_TOKEN) throw refused(web, res, false);
    try {
      const { session } = await this.identity.refresh({ refreshToken: presented, clientIp: req.ip ?? '' });
      return { session: deliverSession(session, web, res) };
    } catch (err) {
      throw refreshTokenFailure(err, web, res, false);
    }
  }
}

/**
 * The one answer to a refresh token that is not accepted: 401 INVALID_REFRESH. `clearCookie` removes the web cookie (the token is
 * dead); `/refresh` passes false, see its doc.
 */
export function refused(web: boolean, res: { setHeader(name: string, value: string): void }, clearCookie = true): HttpException {
  res.setHeader('Cache-Control', 'no-store');
  if (web && clearCookie) res.setHeader('Set-Cookie', clearRefreshCookie());
  return fail(401, 'INVALID_REFRESH');
}

/** What a failed call that presented a refresh token answers (Refresh and ReadFinalNotices fail alike). */
export function refreshTokenFailure(err: unknown, web: boolean, res: { setHeader(name: string, value: string): void }, clearCookie = true): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  if (code === status.UNAUTHENTICATED && details === 'INVALID_REFRESH') return refused(web, res, clearCookie);
  // Edge's own internal-auth failure also arrives as UNAUTHENTICATED; it must not look like "sign out".
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) return new HttpException('upstream error (internal auth)', 502);
  return upstreamFailure(err);
}

/** A code of ours keeps its status; anything else (including a failed internal auth) is a plain upstream error with no downstream text. */
export function upstreamFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const known = typeof details === 'string' && FORWARDED.has(details);
  if (known && code !== undefined && code !== status.UNAUTHENTICATED && code !== status.PERMISSION_DENIED) {
    // The shared mapping has no FAILED_PRECONDITION.
    const http = code === status.FAILED_PRECONDITION ? (LOCK_HTTP[details] ?? 412) : grpcToHttpStatus(code);
    return fail(http, details);
  }
  return new HttpException(`upstream error (gRPC ${status[code ?? status.UNKNOWN] ?? code})`, grpcToHttpStatus(code ?? status.UNKNOWN));
}
