import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  IdentityServiceClient,
  type ApproveLinkSessionRequest,
  type ApproveLinkSessionResponse,
  type CompleteLinkSessionRequest,
  type CompleteLinkSessionResponse,
  type CreateLinkSessionRequest,
  type CreateLinkSessionResponse,
  type GetDeviceKeyRequest,
  type GetDeviceKeyResponse,
  type GetHistoryReadyRequest,
  type GetHistoryReadyResponse,
  type ListMyDevicesRequest,
  type ListMyDevicesResponse,
  type ListNoticesRequest,
  type ListNoticesResponse,
  type PeekDevCodeResponse,
  type PublishHistoryReadyRequest,
  type PublishHistoryReadyResponse,
  type ReadFinalNoticesRequest,
  type ReadFinalNoticesResponse,
  type RefreshRequest,
  type RefreshResponse,
  type RequestCodeRequest,
  type RequestCodeResponse,
  type RevokeDeviceRequest,
  type RevokeDeviceResponse,
  type SetPinRequest,
  type SetPinResponse,
  type VerifyCodeRequest,
  type VerifyCodeResponse,
  type VerifyPinRequest,
  type VerifyPinResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-identity expects in internal tokens. */
const AUDIENCE = 'svc-identity';

/** RequestCode runs the OTP provider chain (up to 3 providers x 5 s timeout each in svc-identity): its deadline must exceed that. */
const REQUEST_CODE_DEADLINE_MS = 20_000;

@Injectable()
export class IdentityClient implements OnApplicationShutdown {
  private client: IdentityServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-identity configured. */
  private get grpcClient(): IdentityServiceClient {
    if (this.client === undefined) {
      if (this.config.identityGrpcAddress === undefined) throw new Error('identityGrpcAddress is not configured');
      this.client = new IdentityServiceClient(this.config.identityGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  requestCode(req: RequestCodeRequest): Promise<RequestCodeResponse> {
    const deadline = new Date(Date.now() + (this.config.requestCodeDeadlineMs ?? REQUEST_CODE_DEADLINE_MS));
    return callTraced('wisetalk.identity.v1.IdentityService/RequestCode', (metadata, cb) => this.grpcClient.requestCode(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  verifyCode(req: VerifyCodeRequest): Promise<VerifyCodeResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/VerifyCode', (metadata, cb) => this.grpcClient.verifyCode(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  setPin(req: SetPinRequest): Promise<SetPinResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/SetPin', (metadata, cb) => this.grpcClient.setPin(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  verifyPin(req: VerifyPinRequest): Promise<VerifyPinResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/VerifyPin', (metadata, cb) => this.grpcClient.verifyPin(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  listNotices(req: ListNoticesRequest): Promise<ListNoticesResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/ListNotices', (metadata, cb) => this.grpcClient.listNotices(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  /** The identity public key of a live Device; NOT_FOUND with details DEVICE_NOT_FOUND once it is revoked. */
  getDeviceKey(req: GetDeviceKeyRequest): Promise<GetDeviceKeyResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/GetDeviceKey', (metadata, cb) => this.grpcClient.getDeviceKey(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  readFinalNotices(req: ReadFinalNoticesRequest): Promise<ReadFinalNoticesResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/ReadFinalNotices', (metadata, cb) => this.grpcClient.readFinalNotices(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  refresh(req: RefreshRequest): Promise<RefreshResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/Refresh', (metadata, cb) => this.grpcClient.refresh(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  /** Test-only; svc-identity answers UNIMPLEMENTED unless it runs with DEV_OTP_SINK=1. */
  peekDevCode(phone: string): Promise<PeekDevCodeResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/PeekDevCode', (metadata, cb) => this.grpcClient.peekDevCode({ phone }, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  listMyDevices(req: ListMyDevicesRequest): Promise<ListMyDevicesResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/ListMyDevices', (metadata, cb) => this.grpcClient.listMyDevices(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  revokeDevice(req: RevokeDeviceRequest): Promise<RevokeDeviceResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/RevokeDevice', (metadata, cb) => this.grpcClient.revokeDevice(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  createLinkSession(req: CreateLinkSessionRequest): Promise<CreateLinkSessionResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/CreateLinkSession', (metadata, cb) => this.grpcClient.createLinkSession(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  approveLinkSession(req: ApproveLinkSessionRequest): Promise<ApproveLinkSessionResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/ApproveLinkSession', (metadata, cb) => this.grpcClient.approveLinkSession(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  completeLinkSession(req: CompleteLinkSessionRequest): Promise<CompleteLinkSessionResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/CompleteLinkSession', (metadata, cb) => this.grpcClient.completeLinkSession(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  publishHistoryReady(req: PublishHistoryReadyRequest): Promise<PublishHistoryReadyResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/PublishHistoryReady', (metadata, cb) => this.grpcClient.publishHistoryReady(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  getHistoryReady(req: GetHistoryReadyRequest): Promise<GetHistoryReadyResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.identity.v1.IdentityService/GetHistoryReady', (metadata, cb) => this.grpcClient.getHistoryReady(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
