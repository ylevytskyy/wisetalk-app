import { status } from '@grpc/grpc-js';
import { Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { CallEndReason, CallKind, CallState, CallType } from '@wisetalk/contracts-proto';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { CallsClient } from './calls.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_ID_LEN = 128;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LEN;
}

function parseCallType(value: unknown): CallType | undefined {
  switch (value) {
    case 'audio':
      return CallType.CALL_TYPE_AUDIO;
    case 'video':
      return CallType.CALL_TYPE_VIDEO;
    default:
      return undefined;
  }
}

export function formatCallKind(value: CallKind | undefined): 'dm' | 'group' {
  return value === CallKind.CALL_KIND_GROUP ? 'group' : 'dm';
}

export function formatCallType(value: CallType): 'audio' | 'video' {
  return value === CallType.CALL_TYPE_VIDEO ? 'video' : 'audio';
}

function formatCallState(value: CallState): 'RINGING' | 'ACTIVE' | 'ENDED' {
  switch (value) {
    case CallState.CALL_STATE_RINGING:
      return 'RINGING';
    case CallState.CALL_STATE_ACTIVE:
      return 'ACTIVE';
    default:
      return 'ENDED';
  }
}

function formatEndReason(value: CallEndReason): 'completed' | 'declined' | 'cancelled' | 'missed' | undefined {
  switch (value) {
    case CallEndReason.CALL_END_REASON_COMPLETED:
      return 'completed';
    case CallEndReason.CALL_END_REASON_DECLINED:
      return 'declined';
    case CallEndReason.CALL_END_REASON_CANCELLED:
      return 'cancelled';
    case CallEndReason.CALL_END_REASON_MISSED:
      return 'missed';
    default:
      return undefined;
  }
}

const CALLS_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  NOT_A_MEMBER: { grpc: status.PERMISSION_DENIED, http: 403 },
  FORBIDDEN: { grpc: status.PERMISSION_DENIED, http: 403 },
  CALL_NOT_FOUND: { grpc: status.NOT_FOUND, http: 404 },
  CALLER_BUSY: { grpc: status.FAILED_PRECONDITION, http: 409 },
  CALLEE_BUSY: { grpc: status.FAILED_PRECONDITION, http: 409 },
  INVALID_STATE: { grpc: status.FAILED_PRECONDITION, http: 409 },
  CALL_FULL: { grpc: status.FAILED_PRECONDITION, http: 409 },
  GROUP_CALL_ALREADY_ACTIVE: { grpc: status.ALREADY_EXISTS, http: 409 },
};

export function callsFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : CALLS_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) {
    return new HttpException('upstream error (internal auth)', 502);
  }
  return upstreamFailure(err);
}

/**
 * 1:1 E2EE call signaling routes (M6 S3).
 * Behind AuthGuard; binds strictly to the authenticated Device and Account.
 * All bodyless JSON POST routes accept `{}`.
 */
@Controller('v1/calls')
@UseGuards(AuthGuard)
export class CallsController {
  constructor(@Inject(CallsClient) private readonly calls: CallsClient) {}

  @Post()
  @HttpCode(200)
  async startCall(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    callId: string;
    roomName: string;
    livekitUrl: string;
    livekitToken: string;
    expiresAtMs: number;
    state: 'RINGING' | 'ACTIVE' | 'ENDED';
    kind: 'dm' | 'group';
    participants: Array<{ accountId: string; deviceId: string; joinedAtMs: number }>;
  }> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { conversationId, callType, mlsEpoch } = body as Record<string, unknown>;
    const parsedType = parseCallType(callType);
    if (
      !isValidId(conversationId) ||
      parsedType === undefined ||
      typeof mlsEpoch !== 'number' ||
      !Number.isSafeInteger(mlsEpoch) ||
      mlsEpoch < 0
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const started = await this.calls.startCall({
        conversationId,
        callerAccountId: req.auth!.accountId,
        callerDeviceId: req.auth!.deviceId,
        callType: parsedType,
        mlsEpoch,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        callId: started.callId,
        roomName: started.roomName,
        livekitUrl: started.livekitUrl,
        livekitToken: started.livekitToken,
        expiresAtMs: started.expiresAtMs,
        state: formatCallState(started.state),
        kind: formatCallKind(started.kind),
        participants: started.participants ?? [],
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/ringing')
  @HttpCode(204)
  async markRinging(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.calls.markRinging({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/accept')
  @HttpCode(200)
  async acceptCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    callId: string;
    roomName: string;
    livekitUrl: string;
    livekitToken: string;
    mlsEpoch: number;
  }> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const accepted = await this.calls.acceptCall({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
      return {
        callId: accepted.callId,
        roomName: accepted.roomName,
        livekitUrl: accepted.livekitUrl,
        livekitToken: accepted.livekitToken,
        mlsEpoch: accepted.mlsEpoch,
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/decline')
  @HttpCode(204)
  async declineCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.calls.declineCall({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/cancel')
  @HttpCode(204)
  async cancelCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.calls.cancelCall({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/end')
  @HttpCode(204)
  async endCall(
    @Param('callId') callId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    const cause = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['cause'] : undefined;
    if (cause !== undefined && cause !== 'e2ee_required') throw fail(400, 'INVALID_REQUEST');
    try {
      await this.calls.endCall({
        callId,
        accountId: req.auth!.accountId,
        deviceId: req.auth!.deviceId,
        cause: cause ?? '',
      });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/heartbeat')
  @HttpCode(204)
  async heartbeatCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<void> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      await this.calls.heartbeatCall({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/join')
  @HttpCode(200)
  async joinCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    callId: string;
    conversationId: string;
    callType: 'audio' | 'video';
    roomName: string;
    livekitUrl: string;
    livekitToken: string;
    mlsEpoch: number;
    participants: Array<{ accountId: string; deviceId: string; joinedAtMs: number }>;
  }> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const joined = await this.calls.joinCall({
        callId,
        accountId: req.auth!.accountId,
        deviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        callId: joined.callId,
        conversationId: joined.conversationId,
        callType: formatCallType(joined.callType),
        roomName: joined.roomName,
        livekitUrl: joined.livekitUrl,
        livekitToken: joined.livekitToken,
        mlsEpoch: joined.mlsEpoch,
        participants: joined.participants ?? [],
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Post(':callId/leave')
  @HttpCode(200)
  async leaveCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ callEnded: boolean; remainingParticipants: number }> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const left = await this.calls.leaveCall({
        callId,
        accountId: req.auth!.accountId,
        deviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        callEnded: left.callEnded,
        remainingParticipants: left.remainingParticipants,
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }

  @Get(':callId')
  async getCall(
    @Param('callId') callId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    callId: string;
    conversationId: string;
    callType: 'audio' | 'video';
    state: 'RINGING' | 'ACTIVE' | 'ENDED';
    endReason?: 'completed' | 'declined' | 'cancelled' | 'missed';
    mlsEpoch: number;
    startedAtMs: number;
    answeredAtMs?: number;
    endedAtMs?: number;
    kind: 'dm' | 'group';
    participants: Array<{ accountId: string; deviceId: string; joinedAtMs: number }>;
  }> {
    if (!isValidId(callId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const c = await this.calls.getCall({ callId, accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
      const endReason = formatEndReason(c.endReason);
      return {
        callId: c.callId,
        conversationId: c.conversationId,
        callType: formatCallType(c.callType),
        state: formatCallState(c.state),
        ...(endReason !== undefined ? { endReason } : {}),
        mlsEpoch: c.mlsEpoch,
        startedAtMs: c.startedAtMs,
        ...(c.answeredAtMs > 0 ? { answeredAtMs: c.answeredAtMs } : {}),
        ...(c.endedAtMs > 0 ? { endedAtMs: c.endedAtMs } : {}),
        kind: formatCallKind(c.kind),
        participants: c.participants ?? [],
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }
}
