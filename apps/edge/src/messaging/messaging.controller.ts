import { status } from '@grpc/grpc-js';
import { Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { EnvelopeKind, type ConversationMember, type TargetedEnvelope } from '@wisetalk/contracts-proto';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { MessagingClient } from './messaging.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_ID = 128;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_MEMBERS = 256;
const MAX_ACK_IDS = 1_000;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;
}

function decodeBase64(value: unknown, maxBytes: number): Buffer | undefined {
  if (typeof value !== 'string' || value === '' || !BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= 1 && bytes.length <= maxBytes && bytes.toString('base64') === value ? bytes : undefined;
}

function parseMembers(raw: unknown): ConversationMember[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_MEMBERS) return undefined;
  const out: ConversationMember[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { deviceId, accountId } = item as Record<string, unknown>;
    if (!isValidId(deviceId) || !isValidId(accountId)) return undefined;
    out.push({ deviceId, accountId });
  }
  return out;
}

function parseWelcomes(raw: unknown): TargetedEnvelope[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_MEMBERS) return undefined;
  const out: TargetedEnvelope[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { envelopeId, recipientDeviceId, payload } = item as Record<string, unknown>;
    const decoded = decodeBase64(payload, MAX_PAYLOAD_BYTES);
    if (!isValidId(envelopeId) || !isValidId(recipientDeviceId) || decoded === undefined) return undefined;
    out.push({ envelopeId, recipientDeviceId, payload: decoded });
  }
  return out;
}

function parseKind(raw: unknown): EnvelopeKind | undefined {
  if (raw === undefined || raw === 'application') return EnvelopeKind.ENVELOPE_KIND_APPLICATION;
  if (raw === 'commit') return EnvelopeKind.ENVELOPE_KIND_COMMIT;
  if (raw === 'welcome') return EnvelopeKind.ENVELOPE_KIND_WELCOME;
  return undefined;
}

function formatKind(kind: EnvelopeKind): 'application' | 'commit' | 'welcome' {
  switch (kind) {
    case EnvelopeKind.ENVELOPE_KIND_COMMIT:
      return 'commit';
    case EnvelopeKind.ENVELOPE_KIND_WELCOME:
      return 'welcome';
    default:
      return 'application';
  }
}

const MESSAGING_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  PAYLOAD_TOO_LARGE: { grpc: status.INVALID_ARGUMENT, http: 400 },
  CONVERSATION_EXISTS: { grpc: status.ALREADY_EXISTS, http: 409 },
  CONVERSATION_NOT_FOUND: { grpc: status.NOT_FOUND, http: 404 },
  NOT_A_MEMBER: { grpc: status.PERMISSION_DENIED, http: 403 },
  USE_GROUPS_API: { grpc: status.PERMISSION_DENIED, http: 403 },
  EPOCH_CONFLICT: { grpc: status.FAILED_PRECONDITION, http: 409 },
  MAILBOX_FULL: { grpc: status.RESOURCE_EXHAUSTED, http: 429 },
};

function messagingFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : MESSAGING_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  // Edge's own internal-auth failure arrives as UNAUTHENTICATED or PERMISSION_DENIED without a domain detail.
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) return new HttpException('upstream error (internal auth)', 502);
  return upstreamFailure(err);
}

/**
 * Messaging and Mailbox routes (plan S4). All routes sit behind AuthGuard and act strictly
 * for the authenticated Account/Device in the access token.
 */
@Controller('v1')
@UseGuards(AuthGuard)
export class MessagingController {
  constructor(@Inject(MessagingClient) private readonly messaging: MessagingClient) {}

  @Post('conversations')
  @HttpCode(201)
  async createConversation(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { conversationId, members, welcomes } = body as Record<string, unknown>;
    const parsedMembers = parseMembers(members);
    const parsedWelcomes = parseWelcomes(welcomes);
    if (!isValidId(conversationId) || parsedMembers === undefined || parsedWelcomes === undefined) {
      throw fail(400, 'INVALID_REQUEST');
    }
    try {
      const result = await this.messaging.createConversation({
        conversationId,
        creatorAccountId: req.auth!.accountId,
        creatorDeviceId: req.auth!.deviceId,
        members: parsedMembers,
        welcomes: parsedWelcomes,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw messagingFailure(err);
    }
  }

  @Post('conversations/:id/commits')
  @HttpCode(200)
  async submitCommit(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedEpoch, envelopeId, commitPayload, welcomes, addMembers, removeDeviceIds } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_PAYLOAD_BYTES);
    const parsedWelcomes = parseWelcomes(welcomes);
    const parsedAdd = addMembers === undefined ? [] : parseMembers(addMembers);
    const parsedRemove =
      removeDeviceIds === undefined
        ? []
        : Array.isArray(removeDeviceIds) && removeDeviceIds.length <= MAX_MEMBERS && removeDeviceIds.every(isValidId)
          ? removeDeviceIds
          : undefined;

    if (
      typeof expectedEpoch !== 'number' ||
      !Number.isSafeInteger(expectedEpoch) ||
      expectedEpoch < 0 ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      parsedWelcomes === undefined ||
      parsedAdd === undefined ||
      parsedRemove === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.messaging.submitCommit({
        conversationId,
        senderDeviceId: req.auth!.deviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        welcomes: parsedWelcomes,
        addMembers: parsedAdd,
        removeDeviceIds: parsedRemove,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw messagingFailure(err);
    }
  }

  @Post('conversations/:id/messages')
  @HttpCode(200)
  async sendEnvelope(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ envelopeId: string; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { envelopeId, payload, kind, recipientDeviceIds } = body as Record<string, unknown>;
    const decodedPayload = decodeBase64(payload, MAX_PAYLOAD_BYTES);
    const parsedKind = parseKind(kind);
    const parsedRecipients =
      recipientDeviceIds === undefined
        ? []
        : Array.isArray(recipientDeviceIds) && recipientDeviceIds.length <= MAX_MEMBERS && recipientDeviceIds.every(isValidId)
          ? recipientDeviceIds
          : undefined;

    if (!isValidId(envelopeId) || decodedPayload === undefined || parsedKind === undefined || parsedRecipients === undefined) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.messaging.sendEnvelope({
        conversationId,
        senderDeviceId: req.auth!.deviceId,
        envelopeId,
        kind: parsedKind,
        payload: decodedPayload,
        recipientDeviceIds: parsedRecipients,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw messagingFailure(err);
    }
  }

  @Get('mailbox')
  async fetchMailbox(
    @Query('limit') limitRaw: string | undefined,
    @Query('afterSeq') afterSeqRaw: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    envelopes: {
      seq: number;
      envelopeId: string;
      conversationId: string;
      senderDeviceId: string;
      kind: 'application' | 'commit' | 'welcome';
      payload: string;
      createdAtMs: number;
      expiresAtMs: number;
    }[];
    hasMore: boolean;
  }> {
    const limit = limitRaw === undefined ? 0 : Number(limitRaw);
    const afterSeq = afterSeqRaw === undefined ? 0 : Number(afterSeqRaw);
    if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.messaging.fetchMailbox({
        deviceId: req.auth!.deviceId,
        limit,
        afterSeq,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        envelopes: result.envelopes.map((e) => ({
          seq: e.seq,
          envelopeId: e.envelopeId,
          conversationId: e.conversationId,
          senderDeviceId: e.senderDeviceId,
          kind: formatKind(e.kind),
          payload: Buffer.from(e.payload).toString('base64'),
          createdAtMs: e.createdAtMs,
          expiresAtMs: e.expiresAtMs,
        })),
        hasMore: result.hasMore,
      };
    } catch (err) {
      throw messagingFailure(err);
    }
  }

  @Post('mailbox/ack')
  @HttpCode(200)
  async ackEnvelopes(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ deletedCount: number }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { envelopeIds } = body as Record<string, unknown>;
    if (!Array.isArray(envelopeIds) || envelopeIds.length > MAX_ACK_IDS || !envelopeIds.every(isValidId)) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.messaging.ackEnvelopes({
        deviceId: req.auth!.deviceId,
        envelopeIds,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw messagingFailure(err);
    }
  }
}
