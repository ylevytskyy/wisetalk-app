import { status } from '@grpc/grpc-js';
import { Body, Controller, HttpCode, HttpException, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { ContactsClient } from './contacts.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_BATCH_SIZE = 500;
const BLINDED_ELEMENT_BYTES = 32;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HEX_PREFIX = /^[0-9a-f]{4}$/i;

function decodeBlindedElement(value: unknown): Buffer | undefined {
  if (typeof value !== 'string' || value === '' || !BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === BLINDED_ELEMENT_BYTES && bytes.toString('base64') === value ? bytes : undefined;
}

const CONTACTS_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  BATCH_TOO_LARGE: { grpc: status.INVALID_ARGUMENT, http: 400 },
  RATE_LIMITED: { grpc: status.RESOURCE_EXHAUSTED, http: 429 },
};

function contactsFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : CONTACTS_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) return new HttpException('upstream error (internal auth)', 502);
  return upstreamFailure(err);
}

/**
 * Privacy-preserving Contact Discovery routes (ADR 0010, plan S3).
 * All routes sit behind AuthGuard and act strictly for the authenticated Account.
 */
@Controller('v1/contacts')
@UseGuards(AuthGuard)
export class ContactsController {
  constructor(@Inject(ContactsClient) private readonly contacts: ContactsClient) {}

  @Post('oprf/evaluate')
  @HttpCode(200)
  async evaluateBlinded(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ evaluatedElements: string[] }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { blindedElements } = body as Record<string, unknown>;
    if (!Array.isArray(blindedElements)) throw fail(400, 'INVALID_REQUEST');
    if (blindedElements.length > MAX_BATCH_SIZE) throw fail(400, 'BATCH_TOO_LARGE');

    const decoded: Buffer[] = [];
    for (const item of blindedElements) {
      const bytes = decodeBlindedElement(item);
      if (bytes === undefined) throw fail(400, 'INVALID_REQUEST');
      decoded.push(bytes);
    }

    try {
      const result = await this.contacts.evaluateBlinded({
        accountId: req.auth!.accountId,
        blindedElements: decoded,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        evaluatedElements: result.evaluatedElements.map((e) => Buffer.from(e).toString('base64')),
      };
    } catch (err) {
      throw contactsFailure(err);
    }
  }

  @Post('lookup')
  @HttpCode(200)
  async lookupPrefixBuckets(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ matches: { token: string; accountId: string; deviceIds: string[] }[] }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { prefixes } = body as Record<string, unknown>;
    if (!Array.isArray(prefixes)) throw fail(400, 'INVALID_REQUEST');
    if (prefixes.length > MAX_BATCH_SIZE) throw fail(400, 'BATCH_TOO_LARGE');

    const normalized: string[] = [];
    for (const prefix of prefixes) {
      if (typeof prefix !== 'string' || !HEX_PREFIX.test(prefix)) throw fail(400, 'INVALID_REQUEST');
      normalized.push(prefix.toLowerCase());
    }

    try {
      const result = await this.contacts.lookupPrefixBuckets({
        accountId: req.auth!.accountId,
        prefixes: normalized,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        matches: result.entries.map((entry) => ({
          token: Buffer.from(entry.token).toString('base64'),
          accountId: entry.accountId,
          deviceIds: entry.deviceIds,
        })),
      };
    } catch (err) {
      throw contactsFailure(err);
    }
  }
}
