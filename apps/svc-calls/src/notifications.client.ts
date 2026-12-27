import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  NotificationsServiceClient,
  VoipCallType,
  VoipPushKind,
  type SendGroupCallAlertPushResponse,
  type SendVoipPushResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './calls.database';
import type { GroupCallAlertPushDispatch, VoipPushDispatch, VoipPushGateway } from './calls.service';

const AUDIENCE = 'svc-notifications';

/** Internal authenticated gRPC client to `svc-notifications` for `SendVoipPush`. */
@Injectable()
export class CallsNotificationsClient implements VoipPushGateway, OnApplicationShutdown {
  private readonly client: NotificationsServiceClient;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new NotificationsServiceClient(config.notificationsGrpcAddress, grpc.credentials.createInsecure());
    // Nobody waits for a push, and Apple or Google may take up to two 5 s requests. Giving up earlier
    // would let a cancel leave while the invite is still being sent.
    this.deadlineMs = config.upstreamDeadlineMs ?? 12_000;
  }

  async sendVoipPush(dispatch: VoipPushDispatch): Promise<void> {
    const deadline = new Date(Date.now() + this.deadlineMs);
    await callTraced<SendVoipPushResponse>(
      'wisetalk.notifications.v1.NotificationsService/SendVoipPush',
      (metadata, cb) =>
        this.client.sendVoipPush(
          {
            deviceId: dispatch.deviceId,
            kind: dispatch.kind === 'invite' ? VoipPushKind.VOIP_PUSH_KIND_INVITE : VoipPushKind.VOIP_PUSH_KIND_CANCEL,
            callId: dispatch.callId,
            conversationId: dispatch.conversationId,
            callType: dispatch.callType === 'video' ? VoipCallType.VOIP_CALL_TYPE_VIDEO : VoipCallType.VOIP_CALL_TYPE_AUDIO,
            roomName: dispatch.roomName ?? '',
            livekitUrl: dispatch.livekitUrl ?? '',
            livekitToken: dispatch.livekitToken ?? '',
            mlsEpoch: dispatch.mlsEpoch ?? 0,
            expiresAtMs: dispatch.expiresAtMs,
          },
          metadata,
          { deadline },
          cb,
        ),
      { audience: AUDIENCE },
    );
  }

  async sendGroupCallAlertPush(dispatch: GroupCallAlertPushDispatch): Promise<void> {
    const deadline = new Date(Date.now() + this.deadlineMs);
    await callTraced<SendGroupCallAlertPushResponse>(
      'wisetalk.notifications.v1.NotificationsService/SendGroupCallAlertPush',
      (metadata, cb) =>
        this.client.sendGroupCallAlertPush(
          {
            deviceId: dispatch.deviceId,
            callId: dispatch.callId,
            conversationId: dispatch.conversationId,
            callType: dispatch.callType === 'video' ? VoipCallType.VOIP_CALL_TYPE_VIDEO : VoipCallType.VOIP_CALL_TYPE_AUDIO,
            startedAtMs: dispatch.startedAtMs,
          },
          metadata,
          { deadline },
          cb,
        ),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
