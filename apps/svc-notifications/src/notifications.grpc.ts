import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  NotificationsServiceService,
  PushPlatform,
  PushTokenKind,
  VoipCallType,
  VoipPushKind,
  type ListCapturedPushesRequest,
  type ListCapturedPushesResponse,
  type RegisterPushTokenRequest,
  type RegisterPushTokenResponse,
  type SendGroupCallAlertPushRequest,
  type SendGroupCallAlertPushResponse,
  type SendVoipPushRequest,
  type SendVoipPushResponse,
  type UnregisterPushTokenRequest,
  type UnregisterPushTokenResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import {
  NotificationsError,
  type NotificationsErrorCode,
  type PushPlatformString,
  type PushTokenKindString,
  type VoipCallTypeString,
  type VoipPushKindString,
} from './notifications.errors';
import { NotificationsService } from './notifications.service';

const STATUS: Record<NotificationsErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  PLAINTEXT_FIELD_REJECTED: status.INVALID_ARGUMENT,
  CAPTURE_DISABLED: status.FAILED_PRECONDITION,
};

function fromProtoPlatform(platform: PushPlatform): PushPlatformString {
  switch (platform) {
    case PushPlatform.PUSH_PLATFORM_IOS:
      return 'ios';
    case PushPlatform.PUSH_PLATFORM_ANDROID:
      return 'android';
    case PushPlatform.PUSH_PLATFORM_WEB:
      return 'web';
    default:
      throw new NotificationsError('INVALID_REQUEST');
  }
}

function fromProtoTokenKind(kind: PushTokenKind): PushTokenKindString {
  switch (kind) {
    case PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP:
      return 'apns_voip';
    case PushTokenKind.PUSH_TOKEN_KIND_APNS_ALERT:
      return 'apns_alert';
    case PushTokenKind.PUSH_TOKEN_KIND_FCM:
      return 'fcm';
    default:
      throw new NotificationsError('INVALID_REQUEST');
  }
}

function toProtoTokenKind(kind: PushTokenKindString): PushTokenKind {
  switch (kind) {
    case 'apns_voip':
      return PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP;
    case 'apns_alert':
      return PushTokenKind.PUSH_TOKEN_KIND_APNS_ALERT;
    case 'fcm':
      return PushTokenKind.PUSH_TOKEN_KIND_FCM;
  }
}

function fromProtoVoipKind(kind: VoipPushKind): VoipPushKindString {
  switch (kind) {
    case VoipPushKind.VOIP_PUSH_KIND_INVITE:
      return 'invite';
    case VoipPushKind.VOIP_PUSH_KIND_CANCEL:
      return 'cancel';
    default:
      throw new NotificationsError('INVALID_REQUEST');
  }
}

function fromProtoCallType(callType: VoipCallType): VoipCallTypeString {
  switch (callType) {
    case VoipCallType.VOIP_CALL_TYPE_AUDIO:
      return 'audio';
    case VoipCallType.VOIP_CALL_TYPE_VIDEO:
      return 'video';
    default:
      throw new NotificationsError('INVALID_REQUEST');
  }
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof NotificationsError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers NotificationsService on the gRPC server. Failures carry the error code as status details. */
@Injectable()
export class NotificationsGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.host.addService(NotificationsServiceService, {
      registerPushToken: unary(
        (req: RegisterPushTokenRequest): Promise<RegisterPushTokenResponse> =>
          mapped(async () => {
            await this.notifications.registerPushToken({
              deviceId: req.deviceId,
              accountId: req.accountId,
              platform: fromProtoPlatform(req.platform),
              tokenKind: fromProtoTokenKind(req.tokenKind),
              token: req.token,
              bundleId: req.bundleId.length > 0 ? req.bundleId : undefined,
            });
            return {};
          }),
      ),
      unregisterPushToken: unary(
        (req: UnregisterPushTokenRequest): Promise<UnregisterPushTokenResponse> =>
          mapped(async () => {
            await this.notifications.unregisterPushToken({
              deviceId: req.deviceId,
              tokenKind: fromProtoTokenKind(req.tokenKind),
            });
            return {};
          }),
      ),
      sendVoipPush: unary(
        (req: SendVoipPushRequest): Promise<SendVoipPushResponse> =>
          mapped(() =>
            this.notifications.sendVoipPush({
              deviceId: req.deviceId,
              kind: fromProtoVoipKind(req.kind),
              callId: req.callId,
              conversationId: req.conversationId,
              callType: fromProtoCallType(req.callType),
              roomName: req.roomName.length > 0 ? req.roomName : undefined,
              livekitUrl: req.livekitUrl.length > 0 ? req.livekitUrl : undefined,
              livekitToken: req.livekitToken.length > 0 ? req.livekitToken : undefined,
              mlsEpoch: req.mlsEpoch,
              expiresAtMs: req.expiresAtMs,
            }),
          ),
      ),
      sendGroupCallAlertPush: unary(
        (req: SendGroupCallAlertPushRequest): Promise<SendGroupCallAlertPushResponse> =>
          mapped(() =>
            this.notifications.sendGroupCallAlertPush({
              deviceId: req.deviceId,
              callId: req.callId,
              conversationId: req.conversationId,
              callType: fromProtoCallType(req.callType),
              startedAtMs: req.startedAtMs,
            }),
          ),
      ),
      listCapturedPushes: unary(
        (req: ListCapturedPushesRequest): Promise<ListCapturedPushesResponse> =>
          mapped(async () => {
            const rows = await this.notifications.listCapturedPushes(req.deviceId);
            return {
              pushes: rows.map((row) => ({
                deviceId: row.deviceId,
                tokenKind: toProtoTokenKind(row.tokenKind),
                payloadJson: row.payloadJson,
                createdAtMs: row.createdAtMs,
              })),
            };
          }),
      ),
    });
  }
}
