import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  ConversationKind,
  MessagingServiceClient,
  type ListConversationMembersResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './calls.database';
import { CallsError } from './calls.errors';
import type { ConversationMembersResult, MessagingMembersGateway } from './calls.service';

const AUDIENCE = 'svc-messaging';

/** Internal authenticated gRPC client to `svc-messaging` for `ListConversationMembers`. */
@Injectable()
export class CallsMessagingClient implements MessagingMembersGateway, OnApplicationShutdown {
  private readonly client: MessagingServiceClient;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new MessagingServiceClient(config.messagingGrpcAddress, grpc.credentials.createInsecure());
    this.deadlineMs = config.upstreamDeadlineMs ?? 3000;
  }

  async listConversationMembers(conversationId: string, requesterDeviceId: string): Promise<ConversationMembersResult> {
    const deadline = new Date(Date.now() + this.deadlineMs);
    try {
      const res = await callTraced<ListConversationMembersResponse>(
        'wisetalk.messaging.v1.MessagingService/ListConversationMembers',
        (metadata, cb) =>
          this.client.listConversationMembers({ conversationId, requesterDeviceId }, metadata, { deadline }, cb),
        { audience: AUDIENCE },
      );
      return {
        members: res.members.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId })),
        kind: res.kind === ConversationKind.CONVERSATION_KIND_GROUP ? 'group' : 'dm',
        currentEpoch: Number(res.currentEpoch ?? 0),
      };
    } catch (err) {
      const { code, details } = err as { code?: grpc.status; details?: string };
      if (code === grpc.status.PERMISSION_DENIED && details === 'NOT_A_MEMBER') {
        throw new CallsError('NOT_A_MEMBER');
      }
      if (code === grpc.status.INVALID_ARGUMENT && details === 'INVALID_REQUEST') {
        throw new CallsError('INVALID_REQUEST');
      }
      throw err;
    }
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
