import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  CallsServiceClient,
  type AcceptCallRequest,
  type AcceptCallResponse,
  type CancelCallRequest,
  type CancelCallResponse,
  type DeclineCallRequest,
  type DeclineCallResponse,
  type EndCallRequest,
  type EndCallResponse,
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
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-calls expects in internal tokens. */
const AUDIENCE = 'svc-calls';

@Injectable()
export class CallsClient implements OnApplicationShutdown {
  private client: CallsServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-calls configured. */
  private get grpcClient(): CallsServiceClient {
    if (this.client === undefined) {
      if (this.config.callsGrpcAddress === undefined) throw new Error('callsGrpcAddress is not configured');
      this.client = new CallsServiceClient(this.config.callsGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  startCall(req: StartCallRequest): Promise<StartCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/StartCall',
      (metadata, cb) => this.grpcClient.startCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  markRinging(req: MarkRingingRequest): Promise<MarkRingingResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/MarkRinging',
      (metadata, cb) => this.grpcClient.markRinging(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  acceptCall(req: AcceptCallRequest): Promise<AcceptCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/AcceptCall',
      (metadata, cb) => this.grpcClient.acceptCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  declineCall(req: DeclineCallRequest): Promise<DeclineCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/DeclineCall',
      (metadata, cb) => this.grpcClient.declineCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  cancelCall(req: CancelCallRequest): Promise<CancelCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/CancelCall',
      (metadata, cb) => this.grpcClient.cancelCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  endCall(req: EndCallRequest): Promise<EndCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/EndCall',
      (metadata, cb) => this.grpcClient.endCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  heartbeatCall(req: HeartbeatCallRequest): Promise<HeartbeatCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/HeartbeatCall',
      (metadata, cb) => this.grpcClient.heartbeatCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getCall(req: GetCallRequest): Promise<GetCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/GetCall',
      (metadata, cb) => this.grpcClient.getCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  joinCall(req: JoinCallRequest): Promise<JoinCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/JoinCall',
      (metadata, cb) => this.grpcClient.joinCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  leaveCall(req: LeaveCallRequest): Promise<LeaveCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/LeaveCall',
      (metadata, cb) => this.grpcClient.leaveCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getActiveGroupCall(req: GetActiveGroupCallRequest): Promise<GetActiveGroupCallResponse> {
    return callTraced(
      'wisetalk.calls.v1.CallsService/GetActiveGroupCall',
      (metadata, cb) => this.grpcClient.getActiveGroupCall(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
