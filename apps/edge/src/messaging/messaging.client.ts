import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  MessagingServiceClient,
  type AckEnvelopesRequest,
  type AckEnvelopesResponse,
  type CreateConversationRequest,
  type CreateConversationResponse,
  type FetchMailboxRequest,
  type FetchMailboxResponse,
  type SendEnvelopeRequest,
  type SendEnvelopeResponse,
  type SubmitCommitRequest,
  type SubmitCommitResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-messaging expects in internal tokens. */
const AUDIENCE = 'svc-messaging';

@Injectable()
export class MessagingClient implements OnApplicationShutdown {
  private client: MessagingServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-messaging configured. */
  private get grpcClient(): MessagingServiceClient {
    if (this.client === undefined) {
      if (this.config.messagingGrpcAddress === undefined) throw new Error('messagingGrpcAddress is not configured');
      this.client = new MessagingServiceClient(this.config.messagingGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  createConversation(req: CreateConversationRequest): Promise<CreateConversationResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/CreateConversation',
      (metadata, cb) => this.grpcClient.createConversation(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  submitCommit(req: SubmitCommitRequest): Promise<SubmitCommitResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/SubmitCommit',
      (metadata, cb) => this.grpcClient.submitCommit(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  sendEnvelope(req: SendEnvelopeRequest): Promise<SendEnvelopeResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/SendEnvelope',
      (metadata, cb) => this.grpcClient.sendEnvelope(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  fetchMailbox(req: FetchMailboxRequest): Promise<FetchMailboxResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/FetchMailbox',
      (metadata, cb) => this.grpcClient.fetchMailbox(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  ackEnvelopes(req: AckEnvelopesRequest): Promise<AckEnvelopesResponse> {
    return callTraced(
      'wisetalk.messaging.v1.MessagingService/AckEnvelopes',
      (metadata, cb) => this.grpcClient.ackEnvelopes(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
