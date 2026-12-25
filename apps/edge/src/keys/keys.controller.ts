import { status } from '@grpc/grpc-js';
import { Body, Controller, Get, HttpCode, HttpException, Inject, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { IdentityClient } from '../identity/identity.client';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { KeysClient } from './keys.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

/** Packages in one publish: the pool of 100 and the call may add up to that (svc-keys holds the authoritative cap). */
const MAX_PACKAGES = 100;
/** svc-keys refuses a package over this; edge refuses earlier so a body of junk never reaches an upstream call. */
const MAX_PACKAGE_BYTES = 16 * 1024;
/** An Ed25519 signature is 64 bytes; svc-keys judges it, edge only bounds what it forwards. */
const MAX_SIGNATURE_BYTES = 128;
const MAX_DEVICE_ID = 128;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The bytes of a canonical, padded, standard base64 string that decodes to 1..`max` bytes; undefined for anything else. */
function decode(value: unknown, max: number): Buffer | undefined {
  if (typeof value !== 'string' || value === '' || !BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  // Re-encoding rejects a string whose unused trailing bits are not zero: one byte string has one text.
  return bytes.length >= 1 && bytes.length <= max && bytes.toString('base64') === value ? bytes : undefined;
}

interface Envelope {
  deviceId: string;
  packages: Buffer[];
  lastResort: Buffer;
  signature: Buffer;
}

/** The publish envelope as the client sends it (libs/client/crypto/fixtures/README.md), or undefined when it is malformed. */
function parseEnvelope(body: unknown): Envelope | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { deviceId, packages, lastResort, signature } = body as Record<string, unknown>;
  if (typeof deviceId !== 'string' || deviceId === '' || deviceId.length > MAX_DEVICE_ID) return undefined;
  if (!Array.isArray(packages) || packages.length > MAX_PACKAGES) return undefined;
  const decoded = packages.map((p) => decode(p, MAX_PACKAGE_BYTES));
  const last = decode(lastResort, MAX_PACKAGE_BYTES);
  const sig = decode(signature, MAX_SIGNATURE_BYTES);
  if (decoded.some((p) => p === undefined) || last === undefined || sig === undefined) return undefined;
  return { deviceId, packages: decoded as Buffer[], lastResort: last, signature: sig };
}

/** What svc-keys' own refusals look like to a client. Its PERMISSION_DENIED is a bad signature, not an internal-auth failure, only with this detail. */
const KEYS_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_ENVELOPE: { grpc: status.INVALID_ARGUMENT, http: 400 },
  INVALID_SIGNATURE: { grpc: status.PERMISSION_DENIED, http: 403 },
  POOL_FULL: { grpc: status.FAILED_PRECONDITION, http: 409 },
  NO_KEY_PACKAGE: { grpc: status.NOT_FOUND, http: 404 },
  RATE_LIMITED: { grpc: status.RESOURCE_EXHAUSTED, http: 429 },
};

function keysFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : KEYS_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  if (code === status.NOT_FOUND) return fail(404, 'NO_KEY_PACKAGE');
  if (code === status.RESOURCE_EXHAUSTED) return fail(429, 'RATE_LIMITED');
  // Edge's own internal-auth failure also arrives as UNAUTHENTICATED or PERMISSION_DENIED; it is no verdict on the request.
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) return new HttpException('upstream error (internal auth)', 502);
  return upstreamFailure(err);
}

/**
 * KeyPackage routes (ADR 0001, plan S11). Both act for the Device in the checked access token and for no other, and both sit
 * behind AuthGuard.
 */
@Controller('v1/keys')
@UseGuards(AuthGuard)
export class KeysController {
  constructor(
    @Inject(IdentityClient) private readonly identity: IdentityClient,
    @Inject(KeysClient) private readonly keys: KeysClient,
  ) {}

  /**
   * Publishes the Device's KeyPackages: body `{deviceId, packages[], lastResort, signature}`, every byte string standard base64
   * (the envelope of libs/client/crypto/fixtures/README.md). The envelope must be the calling Device's own (403 DEVICE_MISMATCH),
   * and that Device must still be live at svc-identity: an access token outlives a revocation by up to 15 minutes (ADR 0008), so
   * the token alone does not admit a publish; a revoked Device gets 401. The key the signature is checked against comes from
   * svc-identity, never from the request. Edge does not judge the signature or the digest (which covers the last-resort package
   * too): svc-keys does, answering 403 INVALID_SIGNATURE. The bytes are forwarded as sent.
   */
  @Put()
  @HttpCode(200)
  async publish(@Body() body: unknown, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: ResponseHeaders): Promise<{ available: number }> {
    const { deviceId } = req.auth!;
    if (typeof (body as { deviceId?: unknown } | null)?.deviceId === 'string' && (body as { deviceId: string }).deviceId !== deviceId) throw fail(403, 'DEVICE_MISMATCH');
    const envelope = parseEnvelope(body);
    if (envelope === undefined) throw fail(400, 'INVALID_ENVELOPE');
    let identityPublicKey: Buffer;
    try {
      ({ identityPublicKey } = await this.identity.getDeviceKey({ deviceId }));
    } catch (err) {
      const { code, details } = err as { code?: status; details?: string };
      if (code === status.NOT_FOUND && details === 'DEVICE_NOT_FOUND') throw fail(401, 'UNAUTHENTICATED');
      throw keysFailure(err);
    }
    try {
      const { available } = await this.keys.publishKeyPackages({ envelope, identityPublicKey });
      res.setHeader('Cache-Control', 'no-store');
      return { available };
    } catch (err) {
      throw keysFailure(err);
    }
  }

  /** How many one-time KeyPackages the calling Device has left, and whether its last-resort package is held (clients top up below 25). */
  @Get('count')
  async count(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: ResponseHeaders): Promise<{ available: number; hasLastResort: boolean }> {
    try {
      const { available, hasLastResort } = await this.keys.countKeyPackages({ deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
      return { available, hasLastResort };
    } catch (err) {
      throw keysFailure(err);
    }
  }

  /** Claims one MLS KeyPackage for a peer's Device so the caller can start a 1:1 MLS Conversation (plan S8). */
  @Post('claim')
  @HttpCode(200)
  async claim(@Body() body: unknown, @Res({ passthrough: true }) res: ResponseHeaders): Promise<{ package: string; lastResort: boolean }> {
    const deviceId = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>)['deviceId'] : undefined;
    if (typeof deviceId !== 'string' || deviceId === '' || deviceId.length > MAX_DEVICE_ID) {
      throw fail(400, 'INVALID_REQUEST');
    }
    try {
      const claimed = await this.keys.claimKeyPackage({ deviceId });
      res.setHeader('Cache-Control', 'no-store');
      return {
        package: Buffer.from(claimed.package).toString('base64'),
        lastResort: Boolean(claimed.lastResort),
      };
    } catch (err) {
      throw keysFailure(err);
    }
  }
}
