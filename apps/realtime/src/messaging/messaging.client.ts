import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  MessagingServiceClient,
  type AckEnvelopesRequest,
  type AckEnvelopesResponse,
  type ListConversationPeersRequest,
  type ListConversationPeersResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { REALTIME_CONFIG, type RealtimeConfig } from '../realtime.config';

const AUDIENCE = 'svc-messaging';

@Injectable()
export class RealtimeMessagingClient implements OnApplicationShutdown {
  private client: MessagingServiceClient | undefined;

  constructor(@Inject(REALTIME_CONFIG) private readonly config: RealtimeConfig) {}

  private get grpcClient(): MessagingServiceClient {
    if (this.client === undefined) {
      this.client = new MessagingServiceClient(this.config.messagingGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  ackEnvelopes(req: AckEnvelopesRequest): Promise<AckEnvelopesResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/AckEnvelopes',
      (metadata, cb) => this.grpcClient.ackEnvelopes(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  listConversationPeers(req: ListConversationPeersRequest): Promise<ListConversationPeersResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/ListConversationPeers',
      (metadata, cb) => this.grpcClient.listConversationPeers(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
