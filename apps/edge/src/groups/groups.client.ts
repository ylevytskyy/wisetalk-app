import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  GroupsServiceClient,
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
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-groups expects in internal tokens. */
const AUDIENCE = 'svc-groups';

@Injectable()
export class GroupsClient implements OnApplicationShutdown {
  private client: GroupsServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-groups configured. */
  private get grpcClient(): GroupsServiceClient {
    if (this.client === undefined) {
      if (this.config.groupsGrpcAddress === undefined) throw new Error('groupsGrpcAddress is not configured');
      this.client = new GroupsServiceClient(this.config.groupsGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  createGroup(req: CreateGroupRequest): Promise<CreateGroupResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/CreateGroup',
      (metadata, cb) => this.grpcClient.createGroup(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getGroup(req: GetGroupRequest): Promise<GetGroupResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/GetGroup',
      (metadata, cb) => this.grpcClient.getGroup(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  listMyGroups(req: ListMyGroupsRequest): Promise<ListMyGroupsResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/ListMyGroups',
      (metadata, cb) => this.grpcClient.listMyGroups(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  addMembers(req: AddMembersRequest): Promise<AddMembersResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/AddMembers',
      (metadata, cb) => this.grpcClient.addMembers(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  removeMember(req: RemoveMemberRequest): Promise<RemoveMemberResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/RemoveMember',
      (metadata, cb) => this.grpcClient.removeMember(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  leaveGroup(req: LeaveGroupRequest): Promise<LeaveGroupResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/LeaveGroup',
      (metadata, cb) => this.grpcClient.leaveGroup(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  updateMemberRole(req: UpdateMemberRoleRequest): Promise<UpdateMemberRoleResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/UpdateMemberRole',
      (metadata, cb) => this.grpcClient.updateMemberRole(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  updateGroupMetadata(req: UpdateGroupMetadataRequest): Promise<UpdateGroupMetadataResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/UpdateGroupMetadata',
      (metadata, cb) => this.grpcClient.updateGroupMetadata(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  submitGroupCommit(req: SubmitGroupCommitRequest): Promise<SubmitGroupCommitResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/SubmitGroupCommit',
      (metadata, cb) => this.grpcClient.submitGroupCommit(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  createInviteLink(req: CreateInviteLinkRequest): Promise<CreateInviteLinkResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/CreateInviteLink',
      (metadata, cb) => this.grpcClient.createInviteLink(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  revokeInviteLink(req: RevokeInviteLinkRequest): Promise<RevokeInviteLinkResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/RevokeInviteLink',
      (metadata, cb) => this.grpcClient.revokeInviteLink(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  previewInviteLink(req: PreviewInviteLinkRequest): Promise<PreviewInviteLinkResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/PreviewInviteLink',
      (metadata, cb) => this.grpcClient.previewInviteLink(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  joinByInviteLink(req: JoinByInviteLinkRequest): Promise<JoinByInviteLinkResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/JoinByInviteLink',
      (metadata, cb) => this.grpcClient.joinByInviteLink(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  addOwnDevice(req: AddOwnDeviceRequest): Promise<AddOwnDeviceResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/AddOwnDevice',
      (metadata, cb) => this.grpcClient.addOwnDevice(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  removeOwnDevice(req: RemoveOwnDeviceRequest): Promise<RemoveOwnDeviceResponse> {
    return callTraced(
      'wisetalk.groups.v1.GroupsService/RemoveOwnDevice',
      (metadata, cb) => this.grpcClient.removeOwnDevice(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
