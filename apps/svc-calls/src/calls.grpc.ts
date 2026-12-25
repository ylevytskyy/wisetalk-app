import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  CallEndReason,
  CallKind,
  CallsServiceService,
  CallState,
  CallType,
  type AcceptCallRequest,
  type AcceptCallResponse,
  type CancelCallRequest,
  type CancelCallResponse,
  type DeclineCallRequest,
  type DeclineCallResponse,
  type EndCallRequest,
  type EndCallResponse,
  type EvictParticipantsRequest,
  type EvictParticipantsResponse,
  type GetActiveGroupCallRequest,
  type GetActiveGroupCallResponse,
  type GetCallRequest,
  type GetCallResponse,
  type HeartbeatCallRequest,
  type HeartbeatCallResponse,
  type JoinCallRequest,
  type JoinCallResponse,
  type LeaveCallRequest,
  type LeaveCallResponse,
  type MarkRingingRequest,
  type MarkRingingResponse,
  type StartCallRequest,
  type StartCallResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import {
  CallsError,
  type CallEndReasonString,
  type CallKindString,
  type CallsErrorCode,
  type CallStateString,
  type CallTypeString,
} from './calls.errors';
import { CallsService } from './calls.service';

const STATUS: Record<CallsErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  NOT_A_MEMBER: status.PERMISSION_DENIED,
  FORBIDDEN: status.PERMISSION_DENIED,
  CALL_NOT_FOUND: status.NOT_FOUND,
  CALLER_BUSY: status.FAILED_PRECONDITION,
  CALLEE_BUSY: status.FAILED_PRECONDITION,
  INVALID_STATE: status.FAILED_PRECONDITION,
  CALL_FULL: status.FAILED_PRECONDITION,
  GROUP_CALL_ALREADY_ACTIVE: status.ALREADY_EXISTS,
};

function toProtoCallKind(value: CallKindString): CallKind {
  return value === 'group' ? CallKind.CALL_KIND_GROUP : CallKind.CALL_KIND_DM;
}

function fromProtoCallType(value: CallType): CallTypeString {
  switch (value) {
    case CallType.CALL_TYPE_AUDIO:
      return 'audio';
    case CallType.CALL_TYPE_VIDEO:
      return 'video';
    default:
      throw new CallsError('INVALID_REQUEST');
  }
}

function toProtoCallType(value: CallTypeString): CallType {
  return value === 'video' ? CallType.CALL_TYPE_VIDEO : CallType.CALL_TYPE_AUDIO;
}

function toProtoCallState(value: CallStateString): CallState {
  switch (value) {
    case 'RINGING':
      return CallState.CALL_STATE_RINGING;
    case 'ACTIVE':
      return CallState.CALL_STATE_ACTIVE;
    case 'ENDED':
      return CallState.CALL_STATE_ENDED;
  }
}

function toProtoEndReason(value: CallEndReasonString | undefined): CallEndReason {
  switch (value) {
    case 'completed':
      return CallEndReason.CALL_END_REASON_COMPLETED;
    case 'declined':
      return CallEndReason.CALL_END_REASON_DECLINED;
    case 'cancelled':
      return CallEndReason.CALL_END_REASON_CANCELLED;
    case 'missed':
      return CallEndReason.CALL_END_REASON_MISSED;
    default:
      return CallEndReason.CALL_END_REASON_UNSPECIFIED;
  }
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CallsError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers CallsService on the gRPC server. Failures carry the error code as status details. */
@Injectable()
export class CallsGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(CallsService) private readonly calls: CallsService,
  ) {}

  onModuleInit(): void {
    this.host.addService(CallsServiceService, {
      startCall: unary(
        (req: StartCallRequest): Promise<StartCallResponse> =>
          mapped(async () => {
            const res = await this.calls.startCall({
              conversationId: req.conversationId,
              callerAccountId: req.callerAccountId,
              callerDeviceId: req.callerDeviceId,
              callType: fromProtoCallType(req.callType),
              mlsEpoch: req.mlsEpoch,
            });
            return {
              callId: res.callId,
              roomName: res.roomName,
              livekitUrl: res.livekitUrl,
              livekitToken: res.livekitToken,
              expiresAtMs: res.expiresAtMs,
              state: toProtoCallState(res.state),
              kind: toProtoCallKind(res.kind),
              participants: res.participants,
            };
          }),
      ),
      markRinging: unary(
        (req: MarkRingingRequest): Promise<MarkRingingResponse> =>
          mapped(async () => {
            await this.calls.markRinging(req.callId, req.accountId, req.deviceId);
            return {};
          }),
      ),
      acceptCall: unary(
        (req: AcceptCallRequest): Promise<AcceptCallResponse> =>
          mapped(() => this.calls.acceptCall(req.callId, req.accountId, req.deviceId)),
      ),
      declineCall: unary(
        (req: DeclineCallRequest): Promise<DeclineCallResponse> =>
          mapped(async () => {
            await this.calls.declineCall(req.callId, req.accountId, req.deviceId);
            return {};
          }),
      ),
      cancelCall: unary(
        (req: CancelCallRequest): Promise<CancelCallResponse> =>
          mapped(async () => {
            await this.calls.cancelCall(req.callId, req.accountId, req.deviceId);
            return {};
          }),
      ),
      endCall: unary(
        (req: EndCallRequest): Promise<EndCallResponse> =>
          mapped(async () => {
            await this.calls.endCall(req.callId, req.accountId, req.deviceId, req.cause);
            return {};
          }),
      ),
      heartbeatCall: unary(
        (req: HeartbeatCallRequest): Promise<HeartbeatCallResponse> =>
          mapped(async () => {
            await this.calls.heartbeatCall(req.callId, req.accountId, req.deviceId);
            return {};
          }),
      ),
      getCall: unary(
        (req: GetCallRequest): Promise<GetCallResponse> =>
          mapped(async () => {
            const res = await this.calls.getCall(req.callId, req.accountId, req.deviceId);
            return {
              callId: res.callId,
              conversationId: res.conversationId,
              callType: toProtoCallType(res.callType),
              state: toProtoCallState(res.state),
              endReason: toProtoEndReason(res.endReason),
              mlsEpoch: res.mlsEpoch,
              startedAtMs: res.startedAtMs,
              answeredAtMs: res.answeredAtMs ?? 0,
              endedAtMs: res.endedAtMs ?? 0,
              kind: toProtoCallKind(res.kind),
              participants: res.participants,
            };
          }),
      ),
      joinCall: unary(
        (req: JoinCallRequest): Promise<JoinCallResponse> =>
          mapped(async () => {
            const res = await this.calls.joinCall(req.callId, req.accountId, req.deviceId);
            return {
              callId: res.callId,
              conversationId: res.conversationId,
              callType: toProtoCallType(res.callType),
              roomName: res.roomName,
              livekitUrl: res.livekitUrl,
              livekitToken: res.livekitToken,
              mlsEpoch: res.mlsEpoch,
              participants: res.participants,
            };
          }),
      ),
      leaveCall: unary(
        (req: LeaveCallRequest): Promise<LeaveCallResponse> =>
          mapped(() => this.calls.leaveCall(req.callId, req.accountId, req.deviceId)),
      ),
      getActiveGroupCall: unary(
        (req: GetActiveGroupCallRequest): Promise<GetActiveGroupCallResponse> =>
          mapped(async () => {
            const active = await this.calls.getActiveGroupCall(req.conversationId, req.accountId, req.deviceId);
            return active === undefined
              ? {}
              : {
                  activeCall: {
                    callId: active.callId,
                    conversationId: active.conversationId,
                    callType: toProtoCallType(active.callType),
                    mlsEpoch: active.mlsEpoch,
                    startedAtMs: active.startedAtMs,
                    participants: active.participants,
                  },
                };
          }),
      ),
      evictParticipants: unary(
        (req: EvictParticipantsRequest): Promise<EvictParticipantsResponse> =>
          mapped(() => this.calls.evictParticipants(req.conversationId, req.deviceIds, req.reason)),
      ),
    });
  }
}
