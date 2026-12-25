import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  NotificationsServiceClient,
  type RegisterPushTokenRequest,
  type RegisterPushTokenResponse,
  type UnregisterPushTokenRequest,
  type UnregisterPushTokenResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-notifications expects in internal tokens. */
const AUDIENCE = 'svc-notifications';

@Injectable()
export class NotificationsClient implements OnApplicationShutdown {
  private client: NotificationsServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-notifications configured. */
  private get grpcClient(): NotificationsServiceClient {
    if (this.client === undefined) {
      if (this.config.notificationsGrpcAddress === undefined) throw new Error('notificationsGrpcAddress is not configured');
      this.client = new NotificationsServiceClient(this.config.notificationsGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  registerPushToken(req: RegisterPushTokenRequest): Promise<RegisterPushTokenResponse> {
    return callTraced(
      'wisetalk.notifications.v1.NotificationsService/RegisterPushToken',
      (metadata, cb) => this.grpcClient.registerPushToken(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  unregisterPushToken(req: UnregisterPushTokenRequest): Promise<UnregisterPushTokenResponse> {
    return callTraced(
      'wisetalk.notifications.v1.NotificationsService/UnregisterPushToken',
      (metadata, cb) => this.grpcClient.unregisterPushToken(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
