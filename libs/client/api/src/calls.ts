import type { HttpOptions } from './request';

export const CALLS_API_ERROR_CODES = [
  'INVALID_REQUEST',
  'NOT_A_MEMBER',
  'FORBIDDEN',
  'CALL_NOT_FOUND',
  'CALLER_BUSY',
  'CALLEE_BUSY',
  'INVALID_STATE',
  'CALL_FULL',
  'GROUP_CALL_ALREADY_ACTIVE',
  'UNAUTHENTICATED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type CallsApiErrorCode = (typeof CALLS_API_ERROR_CODES)[number];

const KNOWN_CALLS_ERROR_CODES: ReadonlySet<string> = new Set(CALLS_API_ERROR_CODES);

export const isCallsApiErrorCode = (value: unknown): value is CallsApiErrorCode =>
  typeof value === 'string' && KNOWN_CALLS_ERROR_CODES.has(value);

export class CallsApiError extends Error {
  constructor(
    readonly code: CallsApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'CallsApiError';
  }
}

export type CallKind = 'dm' | 'group';
export type CallMediaType = 'audio' | 'video';
export type CallLifecycleState = 'RINGING' | 'ACTIVE' | 'ENDED';
export type CallEndReason = 'completed' | 'declined' | 'cancelled' | 'missed';
/** Why the caller of `endCall` is hanging up, when it is not a plain hang-up. */
export type CallEndCause = 'e2ee_required';

export interface EndCallOptions {
  cause?: CallEndCause;
}

export interface CallParticipantDto {
  accountId: string;
  deviceId: string;
  joinedAtMs: number;
}

export interface StartCallRequest {
  conversationId: string;
  callType: CallMediaType;
  mlsEpoch: number;
}

export interface StartCallResponse {
  callId: string;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  expiresAtMs: number;
  state: CallLifecycleState;
  kind?: CallKind;
  participants?: CallParticipantDto[];
}

export interface AcceptCallResponse {
  callId: string;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  mlsEpoch: number;
}

export interface JoinCallResponse {
  callId: string;
  conversationId: string;
  callType: CallMediaType;
  roomName: string;
  livekitUrl: string;
  livekitToken: string;
  mlsEpoch: number;
  participants: CallParticipantDto[];
}

export interface LeaveCallResponse {
  callEnded: boolean;
  remainingParticipants: number;
}

export interface ActiveGroupCallDto {
  callId: string;
  conversationId: string;
  callType: CallMediaType;
  mlsEpoch: number;
  startedAtMs: number;
  participants: CallParticipantDto[];
}

export interface GetActiveGroupCallResponse {
  activeCall: ActiveGroupCallDto | null;
}

export interface GetCallResponse {
  callId: string;
  conversationId: string;
  callType: CallMediaType;
  state: CallLifecycleState;
  endReason?: CallEndReason;
  mlsEpoch: number;
  startedAtMs: number;
  answeredAtMs?: number;
  endedAtMs?: number;
  kind?: CallKind;
  participants?: CallParticipantDto[];
}

export interface CallsApi {
  /** `POST /v1/calls` */
  startCall(accessToken: string, req: StartCallRequest): Promise<StartCallResponse>;
  /** `POST /v1/calls/:callId/ringing` */
  markRinging(accessToken: string, callId: string): Promise<void>;
  /** `POST /v1/calls/:callId/accept` */
  acceptCall(accessToken: string, callId: string): Promise<AcceptCallResponse>;
  /** `POST /v1/calls/:callId/decline` */
  declineCall(accessToken: string, callId: string): Promise<void>;
  /** `POST /v1/calls/:callId/cancel` */
  cancelCall(accessToken: string, callId: string): Promise<void>;
  /** `POST /v1/calls/:callId/end` */
  endCall(accessToken: string, callId: string, options?: EndCallOptions): Promise<void>;
  /** `POST /v1/calls/:callId/heartbeat` */
  heartbeatCall(accessToken: string, callId: string): Promise<void>;
  /** `GET /v1/calls/:callId` */
  getCall(accessToken: string, callId: string): Promise<GetCallResponse>;
  /** `POST /v1/calls/:callId/join` */
  joinCall?(accessToken: string, callId: string): Promise<JoinCallResponse>;
  /** `POST /v1/calls/:callId/leave` */
  leaveCall?(accessToken: string, callId: string): Promise<LeaveCallResponse>;
  /** `GET /v1/conversations/:id/active-call` */
  getActiveGroupCall?(accessToken: string, conversationId: string): Promise<GetActiveGroupCallResponse>;
}

export function createCallsApi(options: HttpOptions): CallsApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const web = options.clientType === 'web';
  const fetchFn = options.fetch ?? fetch;

  async function edgeRequest(
    method: 'GET' | 'POST',
    path: string,
    accessToken: string,
    body?: object,
  ): Promise<unknown> {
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
      throw new CallsApiError('NETWORK', 0);
    }

    if (res.status === 204 && res.ok) {
      return undefined;
    }

    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      throw new CallsApiError(isCallsApiErrorCode(code) ? code : 'UNKNOWN', res.status);
    }
    return parsed;
  }

  return {
    async startCall(accessToken, req) {
      return (await edgeRequest('POST', '/v1/calls', accessToken, req)) as StartCallResponse;
    },

    async markRinging(accessToken, callId) {
      await edgeRequest('POST', `/v1/calls/${encodeURIComponent(callId)}/ringing`, accessToken, {});
    },

    async acceptCall(accessToken, callId) {
      return (await edgeRequest(
        'POST',
        `/v1/calls/${encodeURIComponent(callId)}/accept`,
        accessToken,
        {},
      )) as AcceptCallResponse;
    },

    async declineCall(accessToken, callId) {
      await edgeRequest('POST', `/v1/calls/${encodeURIComponent(callId)}/decline`, accessToken, {});
    },

    async cancelCall(accessToken, callId) {
      await edgeRequest('POST', `/v1/calls/${encodeURIComponent(callId)}/cancel`, accessToken, {});
    },

    async endCall(accessToken, callId, options) {
      const body = options?.cause === undefined ? {} : { cause: options.cause };
      await edgeRequest('POST', `/v1/calls/${encodeURIComponent(callId)}/end`, accessToken, body);
    },

    async heartbeatCall(accessToken, callId) {
      await edgeRequest(
        'POST',
        `/v1/calls/${encodeURIComponent(callId)}/heartbeat`,
        accessToken,
        {},
      );
    },

    async getCall(accessToken, callId) {
      return (await edgeRequest(
        'GET',
        `/v1/calls/${encodeURIComponent(callId)}`,
        accessToken,
      )) as GetCallResponse;
    },

    async joinCall(accessToken, callId) {
      return (await edgeRequest(
        'POST',
        `/v1/calls/${encodeURIComponent(callId)}/join`,
        accessToken,
        {},
      )) as JoinCallResponse;
    },

    async leaveCall(accessToken, callId) {
      return (await edgeRequest(
        'POST',
        `/v1/calls/${encodeURIComponent(callId)}/leave`,
        accessToken,
        {},
      )) as LeaveCallResponse;
    },

    async getActiveGroupCall(accessToken, conversationId) {
      return (await edgeRequest(
        'GET',
        `/v1/conversations/${encodeURIComponent(conversationId)}/active-call`,
        accessToken,
      )) as GetActiveGroupCallResponse;
    },
  };
}
