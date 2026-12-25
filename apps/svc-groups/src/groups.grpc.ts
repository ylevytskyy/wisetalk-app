import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  GroupRole,
  GroupsServiceService,
  type AddMembersRequest,
  type AddMembersResponse,
  type AddOwnDeviceRequest,
  type AddOwnDeviceResponse,
  type CreateGroupRequest,
  type CreateGroupResponse,
  type CreateInviteLinkRequest,
  type CreateInviteLinkResponse,
  type GetGroupRequest,
  type GetGroupResponse,
  type GroupDetails,
  type JoinByInviteLinkRequest,
  type JoinByInviteLinkResponse,
  type LeaveGroupRequest,
  type LeaveGroupResponse,
  type ListMyGroupsRequest,
  type ListMyGroupsResponse,
  type PreviewInviteLinkRequest,
  type PreviewInviteLinkResponse,
  type RemoveMemberRequest,
  type RemoveMemberResponse,
  type RemoveOwnDeviceRequest,
  type RemoveOwnDeviceResponse,
  type RevokeInviteLinkRequest,
  type RevokeInviteLinkResponse,
  type SubmitGroupCommitRequest,
  type SubmitGroupCommitResponse,
  type UpdateGroupMetadataRequest,
  type UpdateGroupMetadataResponse,
  type UpdateMemberRoleRequest,
  type UpdateMemberRoleResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { GroupsError, type GroupRoleString, type GroupsErrorCode } from './groups.errors';
import { GroupsService, type GroupDetailsResult } from './groups.service';

const STATUS: Record<GroupsErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  GROUP_SIZE_LIMIT: status.INVALID_ARGUMENT,
  GROUP_EXISTS: status.ALREADY_EXISTS,
  GROUP_NOT_FOUND: status.NOT_FOUND,
  INVITE_NOT_FOUND: status.NOT_FOUND,
  NOT_A_MEMBER: status.PERMISSION_DENIED,
  ADMIN_REQUIRED: status.PERMISSION_DENIED,
  EPOCH_CONFLICT: status.FAILED_PRECONDITION,
  META_VERSION_CONFLICT: status.FAILED_PRECONDITION,
  GROUP_CLOSED: status.FAILED_PRECONDITION,
  INVITE_REVOKED: status.FAILED_PRECONDITION,
  INVITE_EXPIRED: status.FAILED_PRECONDITION,
  INVITE_EXHAUSTED: status.FAILED_PRECONDITION,
};

function toProtoRole(role: GroupRoleString): GroupRole {
  return role === 'ADMIN' ? GroupRole.GROUP_ROLE_ADMIN : GroupRole.GROUP_ROLE_MEMBER;
}

function fromProtoRole(role: GroupRole): GroupRoleString {
  switch (role) {
    case GroupRole.GROUP_ROLE_ADMIN:
      return 'ADMIN';
    case GroupRole.GROUP_ROLE_MEMBER:
      return 'MEMBER';
    default:
      throw new GroupsError('INVALID_REQUEST');
  }
}

function toProtoGroupDetails(g: GroupDetailsResult): GroupDetails {
  return {
    conversationId: g.conversationId,
    epoch: g.epoch,
    metaVersion: g.metaVersion,
    encryptedMetadata: g.encryptedMetadata,
    groupInfo: g.groupInfo,
    members: g.members.map((m) => ({
      accountId: m.accountId,
      role: toProtoRole(m.role),
      joinedAtMs: m.joinedAtMs,
      devices: m.devices.map((d) => ({
        deviceId: d.deviceId,
        identityPublicKey: d.identityPublicKey,
      })),
    })),
    activeInvites: g.activeInvites.map((i) => ({
      inviteId: i.inviteId,
      createdByAccountId: i.createdByAccountId,
      createdAtMs: i.createdAtMs,
      expiresAtMs: i.expiresAtMs,
      maxUses: i.maxUses,
      useCount: i.useCount,
      revokedAtMs: i.revokedAtMs,
    })),
    closed: g.closed,
    createdAtMs: g.createdAtMs,
  };
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GroupsError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers GroupsService on the gRPC server. Failures carry the domain error code as status details. */
@Injectable()
export class GroupsGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(GroupsService) private readonly groups: GroupsService,
  ) {}

  onModuleInit(): void {
    this.host.addService(GroupsServiceService, {
      createGroup: unary(
        (req: CreateGroupRequest): Promise<CreateGroupResponse> =>
          mapped(async () => ({
            group: toProtoGroupDetails(
              await this.groups.createGroup({
                conversationId: req.conversationId,
                creatorAccountId: req.creatorAccountId,
                creatorDeviceId: req.creatorDeviceId,
                initialEpoch: req.initialEpoch,
                members: req.members.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId })),
                welcomes: req.welcomes.map((w) => ({
                  envelopeId: w.envelopeId,
                  recipientDeviceId: w.recipientDeviceId,
                  payload: Buffer.from(w.payload),
                })),
                encryptedMetadata: Buffer.from(req.encryptedMetadata),
                groupInfo: Buffer.from(req.groupInfo),
              }),
            ),
          })),
      ),
      getGroup: unary(
        (req: GetGroupRequest): Promise<GetGroupResponse> =>
          mapped(async () => ({
            group: toProtoGroupDetails(await this.groups.getGroup(req.conversationId, req.requesterAccountId)),
          })),
      ),
      listMyGroups: unary(
        (req: ListMyGroupsRequest): Promise<ListMyGroupsResponse> =>
          mapped(async () => ({
            groups: (await this.groups.listMyGroups(req.accountId)).map((g) => ({
              conversationId: g.conversationId,
              epoch: g.epoch,
              metaVersion: g.metaVersion,
              encryptedMetadata: g.encryptedMetadata,
              memberCount: g.memberCount,
              myRole: toProtoRole(g.myRole),
              closed: g.closed,
              createdAtMs: g.createdAtMs,
            })),
          })),
      ),
      addMembers: unary(
        (req: AddMembersRequest): Promise<AddMembersResponse> =>
          mapped(() =>
            this.groups.addMembers({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              welcomes: req.welcomes.map((w) => ({
                envelopeId: w.envelopeId,
                recipientDeviceId: w.recipientDeviceId,
                payload: Buffer.from(w.payload),
              })),
              addMembers: req.addMembers.map((m) => ({ deviceId: m.deviceId, accountId: m.accountId })),
              groupInfo: Buffer.from(req.groupInfo),
            }),
          ),
      ),
      removeMember: unary(
        (req: RemoveMemberRequest): Promise<RemoveMemberResponse> =>
          mapped(() =>
            this.groups.removeMember({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              targetAccountId: req.targetAccountId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              removeDeviceIds: req.removeDeviceIds,
              groupInfo: Buffer.from(req.groupInfo),
            }),
          ),
      ),
      leaveGroup: unary(
        (req: LeaveGroupRequest): Promise<LeaveGroupResponse> =>
          mapped(() =>
            this.groups.leaveGroup({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              removeDeviceIds: req.removeDeviceIds,
              groupInfo: Buffer.from(req.groupInfo),
            }),
          ),
      ),
      updateMemberRole: unary(
        (req: UpdateMemberRoleRequest): Promise<UpdateMemberRoleResponse> =>
          mapped(async () => {
            const res = await this.groups.updateMemberRole({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              targetAccountId: req.targetAccountId,
              role: fromProtoRole(req.role),
            });
            return {
              conversationId: res.conversationId,
              targetAccountId: res.targetAccountId,
              role: toProtoRole(res.role),
            };
          }),
      ),
      updateGroupMetadata: unary(
        (req: UpdateGroupMetadataRequest): Promise<UpdateGroupMetadataResponse> =>
          mapped(() =>
            this.groups.updateGroupMetadata({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              expectedMetaVersion: req.expectedMetaVersion,
              encryptedMetadata: Buffer.from(req.encryptedMetadata),
            }),
          ),
      ),
      submitGroupCommit: unary(
        (req: SubmitGroupCommitRequest): Promise<SubmitGroupCommitResponse> =>
          mapped(() =>
            this.groups.submitGroupCommit({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              groupInfo: Buffer.from(req.groupInfo),
            }),
          ),
      ),
      addOwnDevice: unary(
        (req: AddOwnDeviceRequest): Promise<AddOwnDeviceResponse> =>
          mapped(() => {
            if (!req.welcome) throw new GroupsError('INVALID_REQUEST');
            return this.groups.addOwnDevice({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              targetDeviceId: req.targetDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              welcome: {
                envelopeId: req.welcome.envelopeId,
                recipientDeviceId: req.welcome.recipientDeviceId,
                payload: Buffer.from(req.welcome.payload),
              },
              groupInfo: Buffer.from(req.groupInfo),
            });
          }),
      ),
      removeOwnDevice: unary(
        (req: RemoveOwnDeviceRequest): Promise<RemoveOwnDeviceResponse> =>
          mapped(() =>
            this.groups.removeOwnDevice({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              actorDeviceId: req.actorDeviceId,
              targetDeviceId: req.targetDeviceId,
              expectedEpoch: req.expectedEpoch,
              envelopeId: req.envelopeId,
              commitPayload: Buffer.from(req.commitPayload),
              groupInfo: Buffer.from(req.groupInfo),
            }),
          ),
      ),
      createInviteLink: unary(
        (req: CreateInviteLinkRequest): Promise<CreateInviteLinkResponse> =>
          mapped(() =>
            this.groups.createInviteLink({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              expiresAtMs: req.expiresAtMs,
              maxUses: req.maxUses,
            }),
          ),
      ),
      revokeInviteLink: unary(
        (req: RevokeInviteLinkRequest): Promise<RevokeInviteLinkResponse> =>
          mapped(() =>
            this.groups.revokeInviteLink({
              conversationId: req.conversationId,
              actorAccountId: req.actorAccountId,
              inviteId: req.inviteId,
            }),
          ),
      ),
      previewInviteLink: unary(
        (req: PreviewInviteLinkRequest): Promise<PreviewInviteLinkResponse> =>
          mapped(() =>
            this.groups.previewInviteLink({
              token: req.token,
              requesterAccountId: req.requesterAccountId,
            }),
          ),
      ),
      joinByInviteLink: unary(
        (req: JoinByInviteLinkRequest): Promise<JoinByInviteLinkResponse> =>
          mapped(async () => ({
            group: toProtoGroupDetails(
              await this.groups.joinByInviteLink({
                token: req.token,
                joinerAccountId: req.joinerAccountId,
                joinerDeviceId: req.joinerDeviceId,
                expectedEpoch: req.expectedEpoch,
                envelopeId: req.envelopeId,
                commitPayload: Buffer.from(req.commitPayload),
                groupInfo: Buffer.from(req.groupInfo),
              }),
            ),
          })),
      ),
    });
  }
}
