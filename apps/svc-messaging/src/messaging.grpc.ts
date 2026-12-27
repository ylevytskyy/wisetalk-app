import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  ConversationKind,
  EnvelopeKind,
  MessagingServiceService,
  type AckEnvelopesRequest,
  type AckEnvelopesResponse,
  type CheckMembershipRequest,
  type CheckMembershipResponse,
  type CreateConversationRequest,
  type CreateConversationResponse,
  type FetchMailboxRequest,
  type FetchMailboxResponse,
  type FindAcceptedCommitRequest,
  type FindAcceptedCommitResponse,
  type ListConversationMembersRequest,
  type ListConversationMembersResponse,
  type ListConversationPeersRequest,
  type ListConversationPeersResponse,
  type SendEnvelopeRequest,
  type SendEnvelopeResponse,
  type SubmitCommitRequest,
  type SubmitCommitResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { ConversationsService } from './conversations/conversations.service';
import { MailboxService } from './mailbox/mailbox.service';
import {
  MessagingError,
  type ConversationKindString,
  type EnvelopeKindString,
  type MessagingErrorCode,
} from './messaging.errors';

const STATUS: Record<MessagingErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  PAYLOAD_TOO_LARGE: status.INVALID_ARGUMENT,
  CONVERSATION_EXISTS: status.ALREADY_EXISTS,
  CONVERSATION_NOT_FOUND: status.NOT_FOUND,
  NOT_A_MEMBER: status.PERMISSION_DENIED,
  USE_GROUPS_API: status.PERMISSION_DENIED,
  EPOCH_CONFLICT: status.FAILED_PRECONDITION,
  MAILBOX_FULL: status.RESOURCE_EXHAUSTED,
};

function fromProtoConversationKind(kind: ConversationKind | undefined): ConversationKindString {
  switch (kind) {
    case undefined:
    case ConversationKind.CONVERSATION_KIND_UNSPECIFIED:
    case ConversationKind.CONVERSATION_KIND_DM:
      return 'dm';
    case ConversationKind.CONVERSATION_KIND_GROUP:
      return 'group';
    default:
      throw new MessagingError('INVALID_REQUEST');
  }
}

function toProtoConversationKind(kind: ConversationKindString): ConversationKind {
  switch (kind) {
    case 'dm':
      return ConversationKind.CONVERSATION_KIND_DM;
    case 'group':
      return ConversationKind.CONVERSATION_KIND_GROUP;
  }
}

function fromProtoKind(kind: EnvelopeKind): EnvelopeKindString {
  switch (kind) {
    case EnvelopeKind.ENVELOPE_KIND_APPLICATION:
      return 'application';
    case EnvelopeKind.ENVELOPE_KIND_COMMIT:
      return 'commit';
    case EnvelopeKind.ENVELOPE_KIND_WELCOME:
      return 'welcome';
    default:
      throw new MessagingError('INVALID_REQUEST');
  }
}

function toProtoKind(kind: EnvelopeKindString): EnvelopeKind {
  switch (kind) {
    case 'application':
      return EnvelopeKind.ENVELOPE_KIND_APPLICATION;
    case 'commit':
      return EnvelopeKind.ENVELOPE_KIND_COMMIT;
    case 'welcome':
      return EnvelopeKind.ENVELOPE_KIND_WELCOME;
  }
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MessagingError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers MessagingService on the gRPC server. Failures carry the error code as status details. */
@Injectable()
export class MessagingGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(ConversationsService) private readonly conversations: ConversationsService,
    @Inject(MailboxService) private readonly mailbox: MailboxService,
  ) {}

  onModuleInit(): void {
    this.host.addService(MessagingServiceService, {
      createConversation: unary(
        (req: CreateConversationRequest): Promise<CreateConversationResponse> =>
          mapped(() =>
            this.conversations.createConversation({
              conversationId: req.conversationId,
              creatorAccountId: req.creatorAccountId,
              creatorDeviceId: req.creatorDeviceId,
              kind: fromProtoConversationKind(req.kind),
              initialEpoch: req.initialEpoch,
              members: req.members.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId })),
              welcomes: req.welcomes.map((w) => ({
                envelopeId: w.envelopeId,
                recipientDeviceId: w.recipientDeviceId,
                payload: Buffer.from(w.payload),
              })),
            }),
          ),
      ),
      submitCommit: unary(
        (req: SubmitCommitRequest): Promise<SubmitCommitResponse> =>
          mapped(() =>
            this.conversations.submitCommit({
              conversationId: req.conversationId,
              senderDeviceId: req.senderDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              welcomes: req.welcomes.map((w) => ({
                envelopeId: w.envelopeId,
                recipientDeviceId: w.recipientDeviceId,
                payload: Buffer.from(w.payload),
              })),
              addMembers: req.addMembers.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId })),
              removeDeviceIds: req.removeDeviceIds,
              callerService: req.callerService,
              requestDigest: req.requestDigest === undefined ? undefined : Buffer.from(req.requestDigest),
            }),
          ),
      ),
      findAcceptedCommit: unary(
        (req: FindAcceptedCommitRequest): Promise<FindAcceptedCommitResponse> =>
          mapped(async () => {
            const found = await this.conversations.findAcceptedCommit({
              conversationId: req.conversationId,
              senderDeviceId: req.senderDeviceId,
              envelopeId: req.envelopeId,
              requestDigest: Buffer.from(req.requestDigest),
            });
            return found === undefined
              ? { accepted: false, epoch: 0, members: [], joinedLaterDeviceIds: [] }
              : { accepted: true, ...found };
          }),
      ),
      sendEnvelope: unary(
        (req: SendEnvelopeRequest): Promise<SendEnvelopeResponse> =>
          mapped(() =>
            this.mailbox.sendEnvelope({
              conversationId: req.conversationId,
              senderDeviceId: req.senderDeviceId,
              envelopeId: req.envelopeId,
              kind: fromProtoKind(req.kind),
              payload: Buffer.from(req.payload),
              recipientDeviceIds: req.recipientDeviceIds,
            }),
          ),
      ),
      fetchMailbox: unary(
        (req: FetchMailboxRequest): Promise<FetchMailboxResponse> =>
          mapped(async () => {
            const res = await this.mailbox.fetchMailbox({
              deviceId: req.deviceId,
              limit: req.limit === 0 ? undefined : req.limit,
              afterSeq: req.afterSeq,
            });
            return {
              envelopes: res.envelopes.map((e) => ({
                seq: e.seq,
                envelopeId: e.envelopeId,
                conversationId: e.conversationId,
                senderDeviceId: e.senderDeviceId,
                kind: toProtoKind(e.kind),
                payload: e.payload,
                createdAtMs: e.createdAtMs,
                expiresAtMs: e.expiresAtMs,
              })),
              hasMore: res.hasMore,
            };
          }),
      ),
      ackEnvelopes: unary(
        (req: AckEnvelopesRequest): Promise<AckEnvelopesResponse> =>
          mapped(() =>
            this.mailbox.ackEnvelopes({
              deviceId: req.deviceId,
              envelopeIds: req.envelopeIds,
            }),
          ),
      ),
      listConversationPeers: unary(
        (req: ListConversationPeersRequest): Promise<ListConversationPeersResponse> =>
          mapped(() => this.conversations.listConversationPeers(req.accountId)),
      ),
      checkMembership: unary(
        (req: CheckMembershipRequest): Promise<CheckMembershipResponse> =>
          mapped(async () => ({
            isMember: await this.conversations.checkMembership(req.conversationId, req.deviceId),
          })),
      ),
      listConversationMembers: unary(
        (req: ListConversationMembersRequest): Promise<ListConversationMembersResponse> =>
          mapped(async () => {
            const res = await this.conversations.listConversationMembers(req.conversationId, req.requesterDeviceId);
            return {
              members: res.members,
              kind: toProtoConversationKind(res.kind),
              currentEpoch: res.currentEpoch,
            };
          }),
      ),
    });
  }
}
