import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { MessagingServiceClient, type CheckMembershipResponse } from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './media.database';
import type { MembershipChecker } from './media.service';

const AUDIENCE = 'svc-messaging';

/** Internal authenticated gRPC client to `svc-messaging` for `CheckMembership`. */
@Injectable()
export class MessagingMembershipClient implements MembershipChecker, OnApplicationShutdown {
  private readonly client: MessagingServiceClient;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new MessagingServiceClient(config.messagingGrpcAddress, grpc.credentials.createInsecure());
    this.deadlineMs = config.messagingDeadlineMs ?? 3000;
  }

  async checkMembership(conversationId: string, deviceId: string): Promise<boolean> {
    const deadline = new Date(Date.now() + this.deadlineMs);
    const res = await callTraced<CheckMembershipResponse>(
      'wisetalk.messaging.v1.MessagingService/CheckMembership',
      (metadata, cb) => this.client.checkMembership({ conversationId, deviceId }, metadata, { deadline }, cb),
      { audience: AUDIENCE },
    );
    return res.isMember;
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
