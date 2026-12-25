import type { ConversationMemberInput, TargetedEnvelopeInput } from './messaging';
import type { HttpOptions } from './request';

export const GROUPS_API_ERROR_CODES = [
  'INVALID_REQUEST',
  'GROUP_SIZE_LIMIT',
  'GROUP_EXISTS',
  'GROUP_NOT_FOUND',
  'INVITE_NOT_FOUND',
  'NOT_A_MEMBER',
  'ADMIN_REQUIRED',
  'EPOCH_CONFLICT',
  'META_VERSION_CONFLICT',
  'GROUP_CLOSED',
  'INVITE_REVOKED',
  'INVITE_EXPIRED',
  'INVITE_EXHAUSTED',
  'UNAUTHENTICATED',
  'RATE_LIMITED',
  'NETWORK',
  'UNKNOWN',
] as const;

export type GroupsApiErrorCode = (typeof GROUPS_API_ERROR_CODES)[number];

const KNOWN_GROUPS_ERROR_CODES: ReadonlySet<string> = new Set(GROUPS_API_ERROR_CODES);

export const isGroupsApiErrorCode = (value: unknown): value is GroupsApiErrorCode =>
  typeof value === 'string' && KNOWN_GROUPS_ERROR_CODES.has(value);

export class GroupsApiError extends Error {
  constructor(
    readonly code: GroupsApiErrorCode,
    readonly status: number,
  ) {
    super(code);
    this.name = 'GroupsApiError';
  }
}

export type GroupRoleDto = 'ADMIN' | 'MEMBER';

export interface GroupMemberDeviceDto {
  deviceId: string;
  /** Base64-encoded 32-byte Ed25519 identity public key. */
  identityPublicKey: string;
}

export interface GroupMemberDto {
  accountId: string;
  role: GroupRoleDto;
  joinedAtMs: number;
  devices: GroupMemberDeviceDto[];
}

export interface GroupInviteDto {
  inviteId: string;
  createdByAccountId: string;
  createdAtMs: number;
  expiresAtMs: number;
  maxUses: number;
  useCount: number;
  revokedAtMs: number;
}

export interface GroupDetailsDto {
  conversationId: string;
  epoch: number;
  metaVersion: number;
  /** Base64-encoded AEAD encryptedMetadata bytes. */
  encryptedMetadata: string;
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
  members: GroupMemberDto[];
  activeInvites: GroupInviteDto[];
  closed: boolean;
  createdAtMs: number;
}

export interface GroupSummaryDto {
  conversationId: string;
  epoch: number;
  metaVersion: number;
  encryptedMetadata: string;
  memberCount: number;
  myRole: GroupRoleDto;
  closed: boolean;
  createdAtMs: number;
}

export interface ListMyGroupsResponse {
  groups: GroupSummaryDto[];
}

export interface CreateGroupRequest {
  conversationId: string;
  initialEpoch?: number;
  members?: ConversationMemberInput[];
  welcomes?: TargetedEnvelopeInput[];
  /** Base64-encoded AEAD encryptedMetadata bytes. */
  encryptedMetadata: string;
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
}

export interface AddGroupMembersRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS Commit bytes. */
  commitPayload: string;
  welcomes?: TargetedEnvelopeInput[];
  addMembers: ConversationMemberInput[];
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
}

export interface RemoveGroupMemberRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS Commit bytes. */
  commitPayload: string;
  removeDeviceIds: string[];
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
}

export interface LeaveGroupRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS Commit bytes (empty/omitted when last member leaves). */
  commitPayload?: string;
  removeDeviceIds?: string[];
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes (empty/omitted when last member leaves). */
  groupInfo?: string;
}

export interface LeaveGroupResponse {
  conversationId: string;
  epoch: number;
  promotedAdminAccountId: string;
  groupClosed: boolean;
}

export interface GroupCommitResponse {
  conversationId: string;
  epoch: number;
  deliveredCount: number;
}

export interface UpdateMemberRoleResponse {
  conversationId: string;
  targetAccountId: string;
  role: GroupRoleDto;
}

export interface UpdateGroupMetadataRequest {
  expectedMetaVersion: number;
  /** Base64-encoded AEAD encryptedMetadata bytes. */
  encryptedMetadata: string;
}

export interface UpdateGroupMetadataResponse {
  conversationId: string;
  metaVersion: number;
}

export interface SubmitGroupCommitRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS Commit bytes. */
  commitPayload: string;
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
}

export interface CreateInviteLinkRequest {
  expiresAtMs?: number;
  maxUses?: number;
}

export interface CreateInviteLinkResponse {
  inviteId: string;
  token: string;
  expiresAtMs: number;
  maxUses: number;
}

export interface RevokeInviteLinkResponse {
  inviteId: string;
  revokedAtMs: number;
}

export interface PreviewInviteLinkResponse {
  conversationId: string;
  /** Base64-encoded AEAD encryptedMetadata bytes. */
  encryptedMetadata: string;
  metaVersion: number;
  memberCount: number;
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
  currentEpoch: number;
  alreadyMember: boolean;
}

export interface JoinByInviteLinkRequest {
  expectedEpoch: number;
  envelopeId: string;
  /** Base64-encoded MLS External Commit bytes. */
  commitPayload: string;
  /** Base64-encoded TLS-serialized MLS GroupInfo bytes. */
  groupInfo: string;
}

export interface AddOwnDeviceRequest {
  targetDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: string;
  welcome: TargetedEnvelopeInput;
  groupInfo: string;
}

export interface RemoveOwnDeviceRequest {
  targetDeviceId: string;
  expectedEpoch: number;
  envelopeId: string;
  commitPayload: string;
  groupInfo: string;
}

export interface GroupsApi {
  /** `POST /v1/groups` */
  createGroup(accessToken: string, req: CreateGroupRequest): Promise<GroupDetailsDto>;
  /** `GET /v1/groups` */
  listMyGroups(accessToken: string): Promise<ListMyGroupsResponse>;
  /** `GET /v1/groups/:id` */
  getGroup(accessToken: string, conversationId: string): Promise<GroupDetailsDto>;
  /** `POST /v1/groups/:id/members` */
  addMembers(accessToken: string, conversationId: string, req: AddGroupMembersRequest): Promise<GroupCommitResponse>;
  /** `DELETE /v1/groups/:id/members/:accountId` */
  removeMember(
    accessToken: string,
    conversationId: string,
    targetAccountId: string,
    req: RemoveGroupMemberRequest,
  ): Promise<GroupCommitResponse>;
  /** `POST /v1/groups/:id/leave` */
  leaveGroup(accessToken: string, conversationId: string, req: LeaveGroupRequest): Promise<LeaveGroupResponse>;
  /** `PATCH /v1/groups/:id/members/:accountId/role` */
  updateMemberRole(
    accessToken: string,
    conversationId: string,
    targetAccountId: string,
    role: GroupRoleDto,
  ): Promise<UpdateMemberRoleResponse>;
  /** `PUT /v1/groups/:id/metadata` */
  updateGroupMetadata(
    accessToken: string,
    conversationId: string,
    req: UpdateGroupMetadataRequest,
  ): Promise<UpdateGroupMetadataResponse>;
  /** `POST /v1/groups/:id/commits` */
  submitGroupCommit(
    accessToken: string,
    conversationId: string,
    req: SubmitGroupCommitRequest,
  ): Promise<GroupCommitResponse>;
  /** `POST /v1/groups/:id/invites` */
  createInviteLink(
    accessToken: string,
    conversationId: string,
    req?: CreateInviteLinkRequest,
  ): Promise<CreateInviteLinkResponse>;
  /** `DELETE /v1/groups/:id/invites/:inviteId` */
  revokeInviteLink(accessToken: string, conversationId: string, inviteId: string): Promise<RevokeInviteLinkResponse>;
  /** `GET /v1/groups/invites/:token` (strips any `#fragment` so `groupMetaKey` is never transmitted). */
  previewInviteLink(accessToken: string, token: string): Promise<PreviewInviteLinkResponse>;
  /** `POST /v1/groups/invites/:token/join` (strips any `#fragment` so `groupMetaKey` is never transmitted). */
  joinByInviteLink(accessToken: string, token: string, req: JoinByInviteLinkRequest): Promise<GroupDetailsDto>;
  addOwnDevice(accessToken: string, conversationId: string, req: AddOwnDeviceRequest): Promise<GroupCommitResponse>;
  removeOwnDevice(accessToken: string, conversationId: string, req: RemoveOwnDeviceRequest): Promise<GroupCommitResponse>;
}

/** Strips any `#fragment` before placing an invite token into an HTTP URL path. */
function stripFragment(token: string): string {
  const hashIdx = token.indexOf('#');
  return hashIdx === -1 ? token : token.slice(0, hashIdx);
}

export function createGroupsApi(options: HttpOptions): GroupsApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const web = options.clientType === 'web';
  const fetchFn = options.fetch ?? fetch;

  async function edgeRequest(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    accessToken: string,
    body?: object,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-client-fingerprint': await options.fingerprint(),
      ...(web ? { 'x-client-type': 'web' } : {}),
      authorization: `Bearer ${accessToken}`,
    };

    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(web ? { credentials: 'include' as const } : {}),
      });
    } catch {
      throw new GroupsApiError('NETWORK', 0);
    }

    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const code = (parsed as { code?: unknown } | undefined)?.code;
      throw new GroupsApiError(isGroupsApiErrorCode(code) ? code : 'UNKNOWN', res.status);
    }
    return parsed;
  }

  return {
    async createGroup(accessToken, req) {
      return (await edgeRequest('POST', '/v1/groups', accessToken, req)) as GroupDetailsDto;
    },

    async listMyGroups(accessToken) {
      return (await edgeRequest('GET', '/v1/groups', accessToken)) as ListMyGroupsResponse;
    },

    async getGroup(accessToken, conversationId) {
      return (await edgeRequest(
        'GET',
        `/v1/groups/${encodeURIComponent(conversationId)}`,
        accessToken,
      )) as GroupDetailsDto;
    },

    async addMembers(accessToken, conversationId, req) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/members`,
        accessToken,
        req,
      )) as GroupCommitResponse;
    },

    async removeMember(accessToken, conversationId, targetAccountId, req) {
      return (await edgeRequest(
        'DELETE',
        `/v1/groups/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(targetAccountId)}`,
        accessToken,
        req,
      )) as GroupCommitResponse;
    },

    async leaveGroup(accessToken, conversationId, req) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/leave`,
        accessToken,
        req,
      )) as LeaveGroupResponse;
    },

    async updateMemberRole(accessToken, conversationId, targetAccountId, role) {
      return (await edgeRequest(
        'PATCH',
        `/v1/groups/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(targetAccountId)}/role`,
        accessToken,
        { role },
      )) as UpdateMemberRoleResponse;
    },

    async updateGroupMetadata(accessToken, conversationId, req) {
      return (await edgeRequest(
        'PUT',
        `/v1/groups/${encodeURIComponent(conversationId)}/metadata`,
        accessToken,
        req,
      )) as UpdateGroupMetadataResponse;
    },

    async submitGroupCommit(accessToken, conversationId, req) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/commits`,
        accessToken,
        req,
      )) as GroupCommitResponse;
    },

    async createInviteLink(accessToken, conversationId, req = {}) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/invites`,
        accessToken,
        req,
      )) as CreateInviteLinkResponse;
    },

    async revokeInviteLink(accessToken, conversationId, inviteId) {
      return (await edgeRequest(
        'DELETE',
        `/v1/groups/${encodeURIComponent(conversationId)}/invites/${encodeURIComponent(inviteId)}`,
        accessToken,
      )) as RevokeInviteLinkResponse;
    },

    async previewInviteLink(accessToken, token) {
      const cleanToken = stripFragment(token);
      return (await edgeRequest(
        'GET',
        `/v1/groups/invites/${encodeURIComponent(cleanToken)}`,
        accessToken,
      )) as PreviewInviteLinkResponse;
    },

    async joinByInviteLink(accessToken, token, req) {
      const cleanToken = stripFragment(token);
      return (await edgeRequest(
        'POST',
        `/v1/groups/invites/${encodeURIComponent(cleanToken)}/join`,
        accessToken,
        req,
      )) as GroupDetailsDto;
    },

    async addOwnDevice(accessToken, conversationId, req) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/devices/add`,
        accessToken,
        req,
      )) as GroupCommitResponse;
    },

    async removeOwnDevice(accessToken, conversationId, req) {
      return (await edgeRequest(
        'POST',
        `/v1/groups/${encodeURIComponent(conversationId)}/devices/remove`,
        accessToken,
        req,
      )) as GroupCommitResponse;
    },
  };
}
