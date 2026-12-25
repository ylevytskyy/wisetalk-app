import { status } from '@grpc/grpc-js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  GroupRole,
  type GroupDetails,
  type GroupDeviceInput,
  type GroupTargetedEnvelope,
} from '@wisetalk/contracts-proto';
import { fail, upstreamFailure } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { GroupsClient } from './groups.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_ID = 128;
const MAX_DEVICES = 1_280;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_COMMIT_GROUP_INFO_BYTES = 512 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function decodeBase64(value: unknown, maxBytes: number): Buffer | undefined {
  if (typeof value !== 'string' || value === '' || !BASE64.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= 1 && bytes.length <= maxBytes && bytes.toString('base64') === value ? bytes : undefined;
}

function parseDeviceInputs(raw: unknown): GroupDeviceInput[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_DEVICES) return undefined;
  const out: GroupDeviceInput[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { deviceId, accountId } = item as Record<string, unknown>;
    if (!isValidId(deviceId) || !isValidId(accountId)) return undefined;
    out.push({ deviceId, accountId });
  }
  return out;
}

function parseWelcomes(raw: unknown): GroupTargetedEnvelope[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_DEVICES) return undefined;
  const out: GroupTargetedEnvelope[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { envelopeId, recipientDeviceId, payload } = item as Record<string, unknown>;
    const decoded = decodeBase64(payload, MAX_COMMIT_GROUP_INFO_BYTES);
    if (!isValidId(envelopeId) || !isValidId(recipientDeviceId) || decoded === undefined) return undefined;
    out.push({ envelopeId, recipientDeviceId, payload: decoded });
  }
  return out;
}

function parseRole(raw: unknown): GroupRole | undefined {
  if (raw === 'ADMIN') return GroupRole.GROUP_ROLE_ADMIN;
  if (raw === 'MEMBER') return GroupRole.GROUP_ROLE_MEMBER;
  return undefined;
}

function formatRole(role: GroupRole): 'ADMIN' | 'MEMBER' {
  return role === GroupRole.GROUP_ROLE_ADMIN ? 'ADMIN' : 'MEMBER';
}

export interface GroupDetailsDto {
  conversationId: string;
  epoch: number;
  metaVersion: number;
  encryptedMetadata: string;
  groupInfo: string;
  members: {
    accountId: string;
    role: 'ADMIN' | 'MEMBER';
    joinedAtMs: number;
    devices: { deviceId: string; identityPublicKey: string }[];
  }[];
  activeInvites: {
    inviteId: string;
    createdByAccountId: string;
    createdAtMs: number;
    expiresAtMs: number;
    maxUses: number;
    useCount: number;
    revokedAtMs: number;
  }[];
  closed: boolean;
  createdAtMs: number;
}

function formatGroupDetails(group: GroupDetails | undefined): GroupDetailsDto {
  if (group === undefined) throw new HttpException('upstream error', 502);
  return {
    conversationId: group.conversationId,
    epoch: group.epoch,
    metaVersion: group.metaVersion,
    encryptedMetadata: Buffer.from(group.encryptedMetadata).toString('base64'),
    groupInfo: Buffer.from(group.groupInfo).toString('base64'),
    members: group.members.map((m) => ({
      accountId: m.accountId,
      role: formatRole(m.role),
      joinedAtMs: m.joinedAtMs,
      devices: m.devices.map((d) => ({
        deviceId: d.deviceId,
        identityPublicKey: Buffer.from(d.identityPublicKey).toString('base64'),
      })),
    })),
    activeInvites: group.activeInvites.map((i) => ({
      inviteId: i.inviteId,
      createdByAccountId: i.createdByAccountId,
      createdAtMs: i.createdAtMs,
      expiresAtMs: i.expiresAtMs,
      maxUses: i.maxUses,
      useCount: i.useCount,
      revokedAtMs: i.revokedAtMs,
    })),
    closed: group.closed,
    createdAtMs: group.createdAtMs,
  };
}

const GROUPS_REFUSALS: Record<string, { grpc: status; http: number }> = {
  INVALID_REQUEST: { grpc: status.INVALID_ARGUMENT, http: 400 },
  GROUP_SIZE_LIMIT: { grpc: status.INVALID_ARGUMENT, http: 400 },
  GROUP_EXISTS: { grpc: status.ALREADY_EXISTS, http: 409 },
  GROUP_NOT_FOUND: { grpc: status.NOT_FOUND, http: 404 },
  INVITE_NOT_FOUND: { grpc: status.NOT_FOUND, http: 404 },
  NOT_A_MEMBER: { grpc: status.PERMISSION_DENIED, http: 403 },
  ADMIN_REQUIRED: { grpc: status.PERMISSION_DENIED, http: 403 },
  EPOCH_CONFLICT: { grpc: status.FAILED_PRECONDITION, http: 409 },
  META_VERSION_CONFLICT: { grpc: status.FAILED_PRECONDITION, http: 409 },
  GROUP_CLOSED: { grpc: status.FAILED_PRECONDITION, http: 409 },
  INVITE_REVOKED: { grpc: status.FAILED_PRECONDITION, http: 410 },
  INVITE_EXPIRED: { grpc: status.FAILED_PRECONDITION, http: 410 },
  INVITE_EXHAUSTED: { grpc: status.FAILED_PRECONDITION, http: 410 },
};

function groupsFailure(err: unknown): HttpException {
  const { code, details } = err as { code?: status; details?: string };
  const refusal = details === undefined ? undefined : GROUPS_REFUSALS[details];
  if (refusal !== undefined && refusal.grpc === code) return fail(refusal.http, details!);
  if (code === status.UNAUTHENTICATED || code === status.PERMISSION_DENIED) {
    return new HttpException('upstream error (internal auth)', 502);
  }
  return upstreamFailure(err);
}

/**
 * Group lifecycle, role management, opaque E2EE metadata, and External-Commit invite-link routes (M7 S3).
 * All routes sit behind AuthGuard and act strictly for the authenticated Account/Device.
 */
@Controller('v1/groups')
@UseGuards(AuthGuard)
export class GroupsController {
  constructor(@Inject(GroupsClient) private readonly groups: GroupsClient) {}

  @Post()
  @HttpCode(201)
  async createGroup(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<GroupDetailsDto> {
    if (typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { conversationId, initialEpoch, members, welcomes, encryptedMetadata, groupInfo } = body as Record<string, unknown>;
    const parsedEpoch = initialEpoch === undefined ? 0 : initialEpoch;
    const parsedMembers = members === undefined ? [] : parseDeviceInputs(members);
    const parsedWelcomes = parseWelcomes(welcomes);
    const decodedMeta = decodeBase64(encryptedMetadata, MAX_METADATA_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);

    if (
      !isValidId(conversationId) ||
      !isNonNegativeInt(parsedEpoch) ||
      parsedMembers === undefined ||
      parsedWelcomes === undefined ||
      decodedMeta === undefined ||
      decodedGroupInfo === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.createGroup({
        conversationId,
        creatorAccountId: req.auth!.accountId,
        creatorDeviceId: req.auth!.deviceId,
        initialEpoch: parsedEpoch,
        members: parsedMembers,
        welcomes: parsedWelcomes,
        encryptedMetadata: decodedMeta,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return formatGroupDetails(result.group);
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Get()
  async listMyGroups(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    groups: {
      conversationId: string;
      epoch: number;
      metaVersion: number;
      encryptedMetadata: string;
      memberCount: number;
      myRole: 'ADMIN' | 'MEMBER';
      closed: boolean;
      createdAtMs: number;
    }[];
  }> {
    try {
      const result = await this.groups.listMyGroups({ accountId: req.auth!.accountId });
      res.setHeader('Cache-Control', 'no-store');
      return {
        groups: result.groups.map((g) => ({
          conversationId: g.conversationId,
          epoch: g.epoch,
          metaVersion: g.metaVersion,
          encryptedMetadata: Buffer.from(g.encryptedMetadata).toString('base64'),
          memberCount: g.memberCount,
          myRole: formatRole(g.myRole),
          closed: g.closed,
          createdAtMs: g.createdAtMs,
        })),
      };
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  // Declared before `:id` so `/v1/groups/invites/:token` never matches `:id = 'invites'`.
  @Get('invites/:token')
  async previewInviteLink(
    @Param('token') token: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    conversationId: string;
    encryptedMetadata: string;
    metaVersion: number;
    memberCount: number;
    groupInfo: string;
    currentEpoch: number;
    alreadyMember: boolean;
  }> {
    if (!isValidId(token)) throw fail(400, 'INVALID_REQUEST');
    try {
      const preview = await this.groups.previewInviteLink({
        token,
        requesterAccountId: req.auth!.accountId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        conversationId: preview.conversationId,
        encryptedMetadata: Buffer.from(preview.encryptedMetadata).toString('base64'),
        metaVersion: preview.metaVersion,
        memberCount: preview.memberCount,
        groupInfo: Buffer.from(preview.groupInfo).toString('base64'),
        currentEpoch: preview.currentEpoch,
        alreadyMember: preview.alreadyMember,
      };
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post('invites/:token/join')
  @HttpCode(200)
  async joinByInviteLink(
    @Param('token') token: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<GroupDetailsDto> {
    if (!isValidId(token) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedEpoch, envelopeId, commitPayload, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);

    if (
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const joined = await this.groups.joinByInviteLink({
        token,
        joinerAccountId: req.auth!.accountId,
        joinerDeviceId: req.auth!.deviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return formatGroupDetails(joined.group);
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Get(':id')
  async getGroup(
    @Param('id') conversationId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<GroupDetailsDto> {
    if (!isValidId(conversationId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.groups.getGroup({
        conversationId,
        requesterAccountId: req.auth!.accountId,
        requesterDeviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return formatGroupDetails(result.group);
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/members')
  @HttpCode(200)
  async addMembers(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedEpoch, envelopeId, commitPayload, welcomes, addMembers, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const parsedWelcomes = parseWelcomes(welcomes);
    const parsedAdd = parseDeviceInputs(addMembers);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);

    if (
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      parsedWelcomes === undefined ||
      parsedAdd === undefined ||
      parsedAdd.length === 0 ||
      decodedGroupInfo === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.addMembers({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        welcomes: parsedWelcomes,
        addMembers: parsedAdd,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Delete(':id/members/:accountId')
  @HttpCode(200)
  async removeMember(
    @Param('id') conversationId: string,
    @Param('accountId') targetAccountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || !isValidId(targetAccountId) || typeof body !== 'object' || body === null) {
      throw fail(400, 'INVALID_REQUEST');
    }
    const { expectedEpoch, envelopeId, commitPayload, removeDeviceIds, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);
    const parsedRemove =
      Array.isArray(removeDeviceIds) &&
      removeDeviceIds.length > 0 &&
      removeDeviceIds.length <= MAX_DEVICES &&
      removeDeviceIds.every(isValidId)
        ? removeDeviceIds
        : undefined;

    if (
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined ||
      parsedRemove === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.removeMember({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        targetAccountId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        removeDeviceIds: parsedRemove,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/leave')
  @HttpCode(200)
  async leaveGroup(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; promotedAdminAccountId: string; groupClosed: boolean }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedEpoch, envelopeId, commitPayload, removeDeviceIds, groupInfo } = body as Record<string, unknown>;
    const decodedCommit =
      commitPayload === undefined || commitPayload === ''
        ? Buffer.alloc(0)
        : decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo =
      groupInfo === undefined || groupInfo === ''
        ? Buffer.alloc(0)
        : decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);
    const parsedRemove =
      removeDeviceIds === undefined
        ? []
        : Array.isArray(removeDeviceIds) && removeDeviceIds.length <= MAX_DEVICES && removeDeviceIds.every(isValidId)
          ? removeDeviceIds
          : undefined;

    if (
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined ||
      parsedRemove === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.leaveGroup({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        removeDeviceIds: parsedRemove,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Patch(':id/members/:accountId/role')
  @HttpCode(200)
  async updateMemberRole(
    @Param('id') conversationId: string,
    @Param('accountId') targetAccountId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; targetAccountId: string; role: 'ADMIN' | 'MEMBER' }> {
    if (!isValidId(conversationId) || !isValidId(targetAccountId) || typeof body !== 'object' || body === null) {
      throw fail(400, 'INVALID_REQUEST');
    }
    const { role } = body as Record<string, unknown>;
    const parsedRole = parseRole(role);
    if (parsedRole === undefined) throw fail(400, 'INVALID_REQUEST');

    try {
      const result = await this.groups.updateMemberRole({
        conversationId,
        actorAccountId: req.auth!.accountId,
        targetAccountId,
        role: parsedRole,
      });
      res.setHeader('Cache-Control', 'no-store');
      return {
        conversationId: result.conversationId,
        targetAccountId: result.targetAccountId,
        role: formatRole(result.role),
      };
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Put(':id/metadata')
  @HttpCode(200)
  async updateGroupMetadata(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; metaVersion: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedMetaVersion, encryptedMetadata } = body as Record<string, unknown>;
    const decodedMeta = decodeBase64(encryptedMetadata, MAX_METADATA_BYTES);
    if (
      typeof expectedMetaVersion !== 'number' ||
      !Number.isSafeInteger(expectedMetaVersion) ||
      expectedMetaVersion < 1 ||
      decodedMeta === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.updateGroupMetadata({
        conversationId,
        actorAccountId: req.auth!.accountId,
        expectedMetaVersion,
        encryptedMetadata: decodedMeta,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/commits')
  @HttpCode(200)
  async submitGroupCommit(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expectedEpoch, envelopeId, commitPayload, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);

    if (
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.submitGroupCommit({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/invites')
  @HttpCode(201)
  async createInviteLink(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ inviteId: string; token: string; expiresAtMs: number; maxUses: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { expiresAtMs, maxUses } = body as Record<string, unknown>;
    const parsedExpires = expiresAtMs === undefined ? 0 : expiresAtMs;
    const parsedMaxUses = maxUses === undefined ? 0 : maxUses;
    if (!isNonNegativeInt(parsedExpires) || !isNonNegativeInt(parsedMaxUses)) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.createInviteLink({
        conversationId,
        actorAccountId: req.auth!.accountId,
        expiresAtMs: parsedExpires,
        maxUses: parsedMaxUses,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Delete(':id/invites/:inviteId')
  @HttpCode(200)
  async revokeInviteLink(
    @Param('id') conversationId: string,
    @Param('inviteId') inviteId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ inviteId: string; revokedAtMs: number }> {
    if (!isValidId(conversationId) || !isValidId(inviteId)) throw fail(400, 'INVALID_REQUEST');
    try {
      const result = await this.groups.revokeInviteLink({
        conversationId,
        actorAccountId: req.auth!.accountId,
        inviteId,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/devices/add')
  @HttpCode(200)
  async addOwnDevice(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { targetDeviceId, expectedEpoch, envelopeId, commitPayload, welcome, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);
    const w = typeof welcome === 'object' && welcome !== null ? (welcome as Record<string, unknown>) : undefined;
    const decodedWelcome = w ? decodeBase64(w['payload'], MAX_COMMIT_GROUP_INFO_BYTES) : undefined;
    if (
      !isValidId(targetDeviceId) ||
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined ||
      w === undefined ||
      !isValidId(w['envelopeId']) ||
      !isValidId(w['recipientDeviceId']) ||
      decodedWelcome === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.addOwnDevice({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        targetDeviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        welcome: {
          envelopeId: w['envelopeId'],
          recipientDeviceId: w['recipientDeviceId'],
          payload: decodedWelcome,
        },
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }

  @Post(':id/devices/remove')
  @HttpCode(200)
  async removeOwnDevice(
    @Param('id') conversationId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ conversationId: string; epoch: number; deliveredCount: number }> {
    if (!isValidId(conversationId) || typeof body !== 'object' || body === null) throw fail(400, 'INVALID_REQUEST');
    const { targetDeviceId, expectedEpoch, envelopeId, commitPayload, groupInfo } = body as Record<string, unknown>;
    const decodedCommit = decodeBase64(commitPayload, MAX_COMMIT_GROUP_INFO_BYTES);
    const decodedGroupInfo = decodeBase64(groupInfo, MAX_COMMIT_GROUP_INFO_BYTES);
    if (
      !isValidId(targetDeviceId) ||
      !isNonNegativeInt(expectedEpoch) ||
      !isValidId(envelopeId) ||
      decodedCommit === undefined ||
      decodedGroupInfo === undefined
    ) {
      throw fail(400, 'INVALID_REQUEST');
    }

    try {
      const result = await this.groups.removeOwnDevice({
        conversationId,
        actorAccountId: req.auth!.accountId,
        actorDeviceId: req.auth!.deviceId,
        targetDeviceId,
        expectedEpoch,
        envelopeId,
        commitPayload: decodedCommit,
        groupInfo: decodedGroupInfo,
      });
      res.setHeader('Cache-Control', 'no-store');
      return result;
    } catch (err) {
      throw groupsFailure(err);
    }
  }
}
