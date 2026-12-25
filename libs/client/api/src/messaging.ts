import { createRequest, type HttpOptions } from './request';

export type EnvelopeKind = 'application' | 'commit' | 'welcome';

export interface ConversationMemberInput {
  deviceId: string;
  accountId: string;
}

export interface TargetedEnvelopeInput {
  envelopeId: string;
  recipientDeviceId: string;
  /** Base64-encoded MLS Welcome / Commit bytes. */
  payload: string;
}

export interface CreateConversationRequest {
  conversationId: string;
  members: ConversationMemberInput[];
  welcomes?: TargetedEnvelopeInput[];
}

export interface SubmitCommitRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS Commit bytes. */
  commitPayload: string;
  welcomes?: TargetedEnvelopeInput[];
  addMembers?: ConversationMemberInput[];
  removeDeviceIds?: string[];
}

export interface SendMessageEnvelopeRequest {
  envelopeId: string;
  /** Base64-encoded MLS ciphertext bytes. */
  payload: string;
  kind?: EnvelopeKind;
  recipientDeviceIds?: string[];
}

export interface MailboxEnvelope {
  seq: number;
  envelopeId: string;
  conversationId: string;
  senderDeviceId: string;
  kind: EnvelopeKind;
  /** Base64-encoded payload bytes. */
  payload: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface FetchMailboxOptions {
  limit?: number;
  afterSeq?: number;
}

export interface MessagingApi {
  /** `POST /v1/conversations` */
  createConversation(accessToken: string, req: CreateConversationRequest): Promise<{ conversationId: string; epoch: number }>;
  /** `POST /v1/conversations/:id/commits` */
  submitCommit(
    accessToken: string,
    conversationId: string,
    req: SubmitCommitRequest,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }>;
  /** `POST /v1/conversations/:id/messages` */
  sendMessageEnvelope(
    accessToken: string,
    conversationId: string,
    req: SendMessageEnvelopeRequest,
  ): Promise<{ envelopeId: string; deliveredCount: number }>;
  /** `GET /v1/mailbox` */
  fetchMailbox(accessToken: string, opts?: FetchMailboxOptions): Promise<{ envelopes: MailboxEnvelope[]; hasMore: boolean }>;
  /** `POST /v1/mailbox/ack` */
  ackMailbox(accessToken: string, envelopeIds: string[]): Promise<{ deletedCount: number }>;
}

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

export function createMessagingApi(options: HttpOptions): MessagingApi {
  const request = createRequest(options);
  return {
    async createConversation(accessToken, req) {
      return (await request('POST', '/v1/conversations', req, bearer(accessToken))) as {
        conversationId: string;
        epoch: number;
      };
    },
    async submitCommit(accessToken, conversationId, req) {
      const path = `/v1/conversations/${encodeURIComponent(conversationId)}/commits`;
      return (await request('POST', path, req, bearer(accessToken))) as {
        conversationId: string;
        epoch: number;
        deliveredCount: number;
      };
    },
    async sendMessageEnvelope(accessToken, conversationId, req) {
      const path = `/v1/conversations/${encodeURIComponent(conversationId)}/messages`;
      return (await request('POST', path, req, bearer(accessToken))) as {
        envelopeId: string;
        deliveredCount: number;
      };
    },
    async fetchMailbox(accessToken, opts) {
      const params = new URLSearchParams();
      if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
      if (opts?.afterSeq !== undefined) params.set('afterSeq', String(opts.afterSeq));
      const qs = params.toString();
      const path = qs === '' ? '/v1/mailbox' : `/v1/mailbox?${qs}`;
      return (await request('GET', path, undefined, bearer(accessToken))) as {
        envelopes: MailboxEnvelope[];
        hasMore: boolean;
      };
    },
    async ackMailbox(accessToken, envelopeIds) {
      return (await request('POST', '/v1/mailbox/ack', { envelopeIds }, bearer(accessToken))) as {
        deletedCount: number;
      };
    },
  };
}
