import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  ConversationKind,
  MessagingServiceClient,
  type CreateConversationResponse,
  type FindAcceptedCommitResponse,
  type ListConversationMembersResponse,
  type SubmitCommitResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './groups.database';
import { GroupsError } from './groups.errors';

const AUDIENCE = 'svc-messaging';
const CALLER_SERVICE = 'svc-groups';

export interface MessagingDeviceInput {
  deviceId: string;
  accountId: string;
}

export interface MessagingTargetedEnvelopeInput {
  envelopeId: string;
  recipientDeviceId: string;
  payload: Buffer;
}

/** A commit svc-messaging accepted earlier for exactly the same request. */
export interface AcceptedGroupCommit {
  epoch: number;
  /** Member devices now, which may differ from those right after the commit. */
  members: MessagingDeviceInput[];
  /** Those of `members` that joined after the commit. */
  joinedLaterDeviceIds: string[];
}

export interface GroupsMessagingGateway {
  createGroupConversation(input: {
    conversationId: string;
    creatorAccountId: string;
    creatorDeviceId: string;
    initialEpoch: number;
    members: MessagingDeviceInput[];
    welcomes: MessagingTargetedEnvelopeInput[];
  }): Promise<{ conversationId: string; epoch: number }>;

  submitGroupCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    expectedEpoch: number;
    envelopeId: string;
    commitPayload: Buffer;
    welcomes: MessagingTargetedEnvelopeInput[];
    addMembers: MessagingDeviceInput[];
    removeDeviceIds: string[];
    requestDigest: Buffer;
  }): Promise<{ conversationId: string; epoch: number; deliveredCount: number }>;

  findAcceptedCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    envelopeId: string;
    requestDigest: Buffer;
  }): Promise<AcceptedGroupCommit | undefined>;

  listConversationMembers(conversationId: string, requesterDeviceId: string): Promise<MessagingDeviceInput[]>;
}

function mapMessagingError(err: unknown): never {
  const { code, details } = err as { code?: grpc.status; details?: string };
  if (code === grpc.status.ALREADY_EXISTS && details === 'CONVERSATION_EXISTS') {
    throw new GroupsError('GROUP_EXISTS');
  }
  if (code === grpc.status.NOT_FOUND && details === 'CONVERSATION_NOT_FOUND') {
    throw new GroupsError('GROUP_NOT_FOUND');
  }
  if (code === grpc.status.FAILED_PRECONDITION && details === 'EPOCH_CONFLICT') {
    throw new GroupsError('EPOCH_CONFLICT');
  }
  if (code === grpc.status.PERMISSION_DENIED && details === 'NOT_A_MEMBER') {
    throw new GroupsError('NOT_A_MEMBER');
  }
  if (code === grpc.status.INVALID_ARGUMENT && (details === 'INVALID_REQUEST' || details === 'PAYLOAD_TOO_LARGE')) {
    throw new GroupsError('INVALID_REQUEST');
  }
  throw err;
}

/**
 * Whether svc-messaging surely did not apply the request. A full mailbox rolls the whole commit back, but has no code
 * of its own here; after any other unmapped error the outcome is unknown.
 */
export function isDefiniteRefusal(err: unknown): boolean {
  const { code, details } = err as { code?: unknown; details?: unknown };
  return err instanceof GroupsError || (code === grpc.status.RESOURCE_EXHAUSTED && details === 'MAILBOX_FULL');
}

/** Internal authenticated gRPC client to `svc-messaging` (one-way dependency, ADR 0013). */
@Injectable()
export class GroupsMessagingClient implements GroupsMessagingGateway, OnApplicationShutdown {
  private readonly client: MessagingServiceClient;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new MessagingServiceClient(config.messagingGrpcAddress, grpc.credentials.createInsecure());
    this.deadlineMs = config.upstreamDeadlineMs ?? 3000;
  }

  private deadline(): Date {
    return new Date(Date.now() + this.deadlineMs);
  }

  async createGroupConversation(input: {
    conversationId: string;
    creatorAccountId: string;
    creatorDeviceId: string;
    initialEpoch: number;
    members: MessagingDeviceInput[];
    welcomes: MessagingTargetedEnvelopeInput[];
  }): Promise<{ conversationId: string; epoch: number }> {
    try {
      const res = await callTraced<CreateConversationResponse>(
        'wisetalk.messaging.v1.MessagingService/CreateConversation',
        (metadata, cb) =>
          this.client.createConversation(
            {
              conversationId: input.conversationId,
              creatorAccountId: input.creatorAccountId,
              creatorDeviceId: input.creatorDeviceId,
              kind: ConversationKind.CONVERSATION_KIND_GROUP,
              initialEpoch: input.initialEpoch,
              members: input.members,
              welcomes: input.welcomes,
            },
            metadata,
            { deadline: this.deadline() },
            cb,
          ),
        { audience: AUDIENCE },
      );
      return { conversationId: res.conversationId, epoch: res.epoch };
    } catch (err) {
      mapMessagingError(err);
    }
  }

  async submitGroupCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    expectedEpoch: number;
    envelopeId: string;
    commitPayload: Buffer;
    welcomes: MessagingTargetedEnvelopeInput[];
    addMembers: MessagingDeviceInput[];
    removeDeviceIds: string[];
    requestDigest: Buffer;
  }): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    try {
      const res = await callTraced<SubmitCommitResponse>(
        'wisetalk.messaging.v1.MessagingService/SubmitCommit',
        (metadata, cb) =>
          this.client.submitCommit(
            {
              conversationId: input.conversationId,
              senderDeviceId: input.senderDeviceId,
              expectedEpoch: input.expectedEpoch,
              envelopeId: input.envelopeId,
              commitPayload: input.commitPayload,
              welcomes: input.welcomes,
              addMembers: input.addMembers,
              removeDeviceIds: input.removeDeviceIds,
              callerService: CALLER_SERVICE,
              requestDigest: input.requestDigest,
            },
            metadata,
            { deadline: this.deadline() },
            cb,
          ),
        { audience: AUDIENCE },
      );
      return { conversationId: res.conversationId, epoch: res.epoch, deliveredCount: res.deliveredCount };
    } catch (err) {
      mapMessagingError(err);
    }
  }

  async findAcceptedCommit(input: {
    conversationId: string;
    senderDeviceId: string;
    envelopeId: string;
    requestDigest: Buffer;
  }): Promise<AcceptedGroupCommit | undefined> {
    try {
      const res = await callTraced<FindAcceptedCommitResponse>(
        'wisetalk.messaging.v1.MessagingService/FindAcceptedCommit',
        (metadata, cb) => this.client.findAcceptedCommit(input, metadata, { deadline: this.deadline() }, cb),
        { audience: AUDIENCE },
      );
      if (!res.accepted) return undefined;
      return { epoch: res.epoch, members: res.members, joinedLaterDeviceIds: res.joinedLaterDeviceIds };
    } catch (err) {
      mapMessagingError(err);
    }
  }

  async listConversationMembers(conversationId: string, requesterDeviceId: string): Promise<MessagingDeviceInput[]> {
    try {
      const res = await callTraced<ListConversationMembersResponse>(
        'wisetalk.messaging.v1.MessagingService/ListConversationMembers',
        (metadata, cb) =>
          this.client.listConversationMembers({ conversationId, requesterDeviceId }, metadata, { deadline: this.deadline() }, cb),
        { audience: AUDIENCE },
      );
      return res.members.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId }));
    } catch (err) {
      mapMessagingError(err);
    }
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
