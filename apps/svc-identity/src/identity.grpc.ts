import { status } from '@grpc/grpc-js';
import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import {
  IdentityServiceService,
  LinkSessionStatus,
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
  type ListAccountDevicesRequest,
  type ListAccountDevicesResponse,
  type ListMyDevicesRequest,
  type ListMyDevicesResponse,
  type ListNoticesRequest,
  type ListNoticesResponse,
  type PeekDevCodeRequest,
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
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { AccountError, AccountsService, type AccountErrorCode } from './accounts/accounts.service';
import { LinkingError, LinkingService, type LinkingErrorCode } from './linking/linking.service';
import { NoticesService } from './notices/notices.service';
import { LockError, LockService, type LockErrorCode } from './lock/lock.service';
import { DEV_OTP_SINK, type DevOtpSink } from './otp/dev-sink';
import { OtpError, OtpService, type OtpErrorCode } from './otp/otp.service';
import { SessionError, SessionService, type SessionErrorCode } from './session/session.service';
import { TokenEndpointRateLimiter } from './session/token-rate-limit';

const STATUS: Record<OtpErrorCode | AccountErrorCode | SessionErrorCode | LockErrorCode | LinkingErrorCode, status> = {
  RATE_LIMITED: status.RESOURCE_EXHAUSTED,
  UNSUPPORTED_REGION: status.INVALID_ARGUMENT,
  INVALID_PHONE: status.INVALID_ARGUMENT,
  PROVIDER_UNAVAILABLE: status.UNAVAILABLE,
  INVALID_CODE: status.INVALID_ARGUMENT,
  INVALID_DEVICE: status.INVALID_ARGUMENT,
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  // Not the internal-auth UNAUTHENTICATED: callers tell the two apart by the details.
  INVALID_REFRESH: status.UNAUTHENTICATED,
  DEVICE_NOT_FOUND: status.NOT_FOUND,
  LINK_SESSION_NOT_FOUND: status.NOT_FOUND,
  LINK_SESSION_EXPIRED: status.FAILED_PRECONDITION,
  LINK_KEY_MISMATCH: status.FAILED_PRECONDITION,
  MAX_DEVICES_REACHED: status.FAILED_PRECONDITION,
  PRIMARY_DEVICE_REQUIRED: status.FAILED_PRECONDITION,
  CANNOT_REVOKE_PRIMARY: status.FAILED_PRECONDITION,
  // Registration Lock refusals. Not PERMISSION_DENIED or UNAUTHENTICATED: those mean internal-auth failures to callers.
  PIN_REQUIRED: status.FAILED_PRECONDITION,
  INVALID_PIN: status.FAILED_PRECONDITION,
  REGISTRATION_LOCKED: status.FAILED_PRECONDITION,
  INVALID_PIN_FORMAT: status.INVALID_ARGUMENT,
};

/** Registers the IdentityService contract on the gRPC server. Failures carry the OTP error code as the status details. */
@Injectable()
export class IdentityGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(LockService) private readonly locks: LockService,
    @Inject(NoticesService) private readonly notices: NoticesService,
    @Inject(LinkingService) private readonly linking: LinkingService,
    @Optional() @Inject(DEV_OTP_SINK) private readonly sink?: DevOtpSink,
    @Optional() @Inject(TokenEndpointRateLimiter) private readonly tokenLimiter?: TokenEndpointRateLimiter,
  ) {}

  onModuleInit(): void {
    this.host.addService(IdentityServiceService, {
      requestCode: unary(async (req: RequestCodeRequest): Promise<RequestCodeResponse> => {
        try {
          await this.otp.requestCode({ phone: req.phone, clientIp: req.clientIp, fingerprint: req.fingerprint });
        } catch (err) {
          if (err instanceof OtpError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
        return {};
      }),
      verifyCode: unary(async (req: VerifyCodeRequest): Promise<VerifyCodeResponse> => {
        try {
          const { accountId, deviceId, session } = await this.accounts.verifyCode({ phone: req.phone, code: req.code, deviceName: req.deviceName, identityPublicKey: req.identityPublicKey, pin: req.pin, clientIp: req.clientIp });
          return { accountId, deviceId, session };
        } catch (err) {
          if (err instanceof OtpError || err instanceof AccountError || err instanceof LockError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      setPin: unary(async (req: SetPinRequest): Promise<SetPinResponse> => {
        try {
          await this.locks.setPin(req.accountId, req.deviceId, req.pin, req.currentPin);
          return {};
        } catch (err) {
          if (err instanceof LockError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      verifyPin: unary(async (req: VerifyPinRequest): Promise<VerifyPinResponse> => {
        try {
          return await this.accounts.verifyPin({ phone: req.phone, code: req.code, pin: req.pin, clientIp: req.clientIp });
        } catch (err) {
          if (err instanceof OtpError || err instanceof AccountError || err instanceof LockError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      refresh: unary(async (req: RefreshRequest): Promise<RefreshResponse> => {
        if (this.tokenLimiter !== undefined) {
          const verdict = await this.tokenLimiter.admitRefresh(req.clientIp);
          if (!verdict.ok) throw new GrpcError(status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
        }
        try {
          return { session: await this.sessions.refresh(req.refreshToken) };
        } catch (err) {
          if (err instanceof SessionError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      revokeDevice: unary(async (req: RevokeDeviceRequest): Promise<RevokeDeviceResponse> => {
        try {
          const caller =
            req.callerAccountId && req.callerDeviceId
              ? { accountId: req.callerAccountId, deviceId: req.callerDeviceId }
              : undefined;
          await this.sessions.revokeDevice(req.deviceId, caller);
          return {};
        } catch (err) {
          if (err instanceof SessionError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      listNotices: unary(async (req: ListNoticesRequest): Promise<ListNoticesResponse> => ({ notices: await this.notices.list(req.accountId, req.deviceId) })),
      getDeviceKey: unary(async (req: GetDeviceKeyRequest): Promise<GetDeviceKeyResponse> => {
        try {
          return { identityPublicKey: await this.accounts.liveDeviceKey(req.deviceId) };
        } catch (err) {
          if (err instanceof AccountError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      listAccountDevices: unary(async (req: ListAccountDevicesRequest): Promise<ListAccountDevicesResponse> => {
        const devicesByAccount = await this.accounts.listActiveDevices(req.accountIds);
        return {
          accounts: [...devicesByAccount.entries()].map(([accountId, deviceIds]) => ({ accountId, deviceIds })),
        };
      }),
      readFinalNotices: unary(async (req: ReadFinalNoticesRequest): Promise<ReadFinalNoticesResponse> => {
        if (this.tokenLimiter !== undefined) {
          const verdict = await this.tokenLimiter.admitFinalNotices(req.clientIp);
          if (!verdict.ok) throw new GrpcError(status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
        }
        try {
          return { notices: await this.notices.readFinal(req.refreshToken) };
        } catch (err) {
          if (err instanceof SessionError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      listMyDevices: unary(async (req: ListMyDevicesRequest): Promise<ListMyDevicesResponse> => ({
        devices: await this.accounts.listMyDevices(req.accountId),
      })),
      createLinkSession: unary(async (req: CreateLinkSessionRequest): Promise<CreateLinkSessionResponse> => {
        if (this.tokenLimiter !== undefined) {
          const verdict = await this.tokenLimiter.admitLinkCreate(req.clientIp);
          if (!verdict.ok) throw new GrpcError(status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
        }
        try {
          return await this.linking.createSession({
            deviceName: req.deviceName,
            identityPublicKey: req.identityPublicKey,
          });
        } catch (err) {
          if (err instanceof LinkingError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      approveLinkSession: unary(async (req: ApproveLinkSessionRequest): Promise<ApproveLinkSessionResponse> => {
        try {
          const linkedDevice = await this.linking.approveSession({
            sessionId: req.sessionId,
            approverAccountId: req.approverAccountId,
            approverDeviceId: req.approverDeviceId,
            expectedIdentityPublicKey: req.expectedIdentityPublicKey,
            deviceName: req.deviceName || undefined,
          });
          return { linkedDevice };
        } catch (err) {
          if (err instanceof LinkingError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      completeLinkSession: unary(async (req: CompleteLinkSessionRequest): Promise<CompleteLinkSessionResponse> => {
        if (this.tokenLimiter !== undefined) {
          const verdict = await this.tokenLimiter.admitLinkComplete(req.sessionId);
          if (!verdict.ok) throw new GrpcError(status.RESOURCE_EXHAUSTED, 'RATE_LIMITED');
        }
        try {
          const result = await this.linking.completeSession({
            sessionId: req.sessionId,
            pollSecret: req.pollSecret,
          });
          if (result.status === LinkSessionStatus.LINK_SESSION_STATUS_PENDING) {
            return {
              status: LinkSessionStatus.LINK_SESSION_STATUS_PENDING,
              accountId: '',
              deviceId: '',
              slot: 0,
              session: undefined,
              primaryDeviceId: '',
            };
          }
          return result;
        } catch (err) {
          if (err instanceof LinkingError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      publishHistoryReady: unary(async (req: PublishHistoryReadyRequest): Promise<PublishHistoryReadyResponse> => {
        try {
          return await this.linking.publishHistoryReady({
            sessionId: req.sessionId,
            accountId: req.accountId,
            primaryDeviceId: req.primaryDeviceId,
            targetDeviceId: req.targetDeviceId,
            sealedManifest: req.sealedManifest,
          });
        } catch (err) {
          if (err instanceof LinkingError) throw new GrpcError(STATUS[err.code], err.code);
          throw err;
        }
      }),
      getHistoryReady: unary(async (req: GetHistoryReadyRequest): Promise<GetHistoryReadyResponse> => {
        return await this.linking.getHistoryReady({
          sessionId: req.sessionId,
          accountId: req.accountId,
          requesterDeviceId: req.requesterDeviceId,
        });
      }),
      // Test-only: left unimplemented unless the dev sink is on.
      ...(this.sink === undefined
        ? {}
        : { peekDevCode: unary(async (req: PeekDevCodeRequest): Promise<PeekDevCodeResponse> => ({ code: this.sink?.peek(req.phone) ?? '' })) }),
    });
  }
}
