import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  GroupRole,
  GroupsServiceService,
  type AddMembersRequest,
  type CreateGroupRequest,
  type CreateInviteLinkRequest,
  type GetGroupRequest,
  type GroupDetails,
  type JoinByInviteLinkRequest,
  type LeaveGroupRequest,
  type ListMyGroupsRequest,
  type PreviewInviteLinkRequest,
  type RemoveMemberRequest,
  type RevokeInviteLinkRequest,
  type SubmitGroupCommitRequest,
  type UpdateGroupMetadataRequest,
  type UpdateMemberRoleRequest,
} from '@wisetalk/contracts-proto';
import { configureInternalAuth, GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { createAccessTokenSigner } from '@wisetalk/server-kernel';
import { createEdge } from '../edge.app';

const ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000001';
const DEVICE = '5b0f6c0e-0000-4000-8000-000000000011';
const PEER_ACCOUNT = '5b0f6c0e-0000-4000-8000-000000000002';
const PEER_DEVICE = '5b0f6c0e-0000-4000-8000-000000000022';

const session = generateKeyPairSync('ed25519');
const SESSION_PUBLIC = session.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = createAccessTokenSigner({
  kid: 'sess-1',
  privateKeyPem: session.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});
const bearer = (deviceId = DEVICE, accountId = ACCOUNT) => ({
  authorization: `Bearer ${signer({ accountId, deviceId }).token}`,
});
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

const SAMPLE_KEY = randomBytes(32);

function sampleGroup(conversationId = 'grp-1'): GroupDetails {
  return {
    conversationId,
    epoch: 1,
    metaVersion: 1,
    encryptedMetadata: Buffer.from('opaque-meta'),
    groupInfo: Buffer.from('group-info'),
    members: [
      {
        accountId: ACCOUNT,
        role: GroupRole.GROUP_ROLE_ADMIN,
        joinedAtMs: 1000,
        devices: [{ deviceId: DEVICE, identityPublicKey: SAMPLE_KEY }],
      },
    ],
    activeInvites: [],
    closed: false,
    createdAtMs: 1000,
  };
}

interface Fakes {
  createGroup?: (req: CreateGroupRequest) => Promise<object>;
  getGroup?: (req: GetGroupRequest) => Promise<object>;
  listMyGroups?: (req: ListMyGroupsRequest) => Promise<object>;
  addMembers?: (req: AddMembersRequest) => Promise<object>;
  removeMember?: (req: RemoveMemberRequest) => Promise<object>;
  leaveGroup?: (req: LeaveGroupRequest) => Promise<object>;
  updateMemberRole?: (req: UpdateMemberRoleRequest) => Promise<object>;
  updateGroupMetadata?: (req: UpdateGroupMetadataRequest) => Promise<object>;
  submitGroupCommit?: (req: SubmitGroupCommitRequest) => Promise<object>;
  createInviteLink?: (req: CreateInviteLinkRequest) => Promise<object>;
  revokeInviteLink?: (req: RevokeInviteLinkRequest) => Promise<object>;
  previewInviteLink?: (req: PreviewInviteLinkRequest) => Promise<object>;
  joinByInviteLink?: (req: JoinByInviteLinkRequest) => Promise<object>;
}

describe('Groups routes of edge', () => {
  let app: INestApplication | undefined;
  const hosts: GrpcServerHost[] = [];
  let calls: string[];

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
  });

  afterEach(async () => {
    await app?.close();
    await Promise.all(hosts.splice(0).map((h) => h.stop()));
    app = undefined;
  });

  async function startEdge(fakes: Fakes = {}): Promise<string> {
    calls = [];
    const groupsHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-groups' });
    groupsHost.addService(GroupsServiceService, {
      createGroup: unary(async (req: CreateGroupRequest) => {
        calls.push(`create:${req.conversationId}`);
        return (fakes.createGroup ?? (async () => ({ group: sampleGroup(req.conversationId) })))(req);
      }),
      getGroup: unary(async (req: GetGroupRequest) => {
        calls.push(`get:${req.conversationId}`);
        return (fakes.getGroup ?? (async () => ({ group: sampleGroup(req.conversationId) })))(req);
      }),
      listMyGroups: unary(async (req: ListMyGroupsRequest) => {
        calls.push(`list:${req.accountId}`);
        return (
          fakes.listMyGroups ??
          (async () => ({
            groups: [
              {
                conversationId: 'grp-1',
                epoch: 1,
                metaVersion: 1,
                encryptedMetadata: Buffer.from('opaque-meta'),
                memberCount: 2,
                myRole: GroupRole.GROUP_ROLE_ADMIN,
                closed: false,
                createdAtMs: 1000,
              },
            ],
          }))
        )(req);
      }),
      addMembers: unary(async (req: AddMembersRequest) => {
        calls.push(`add:${req.conversationId}`);
        return (
          fakes.addMembers ??
          (async () => ({ conversationId: req.conversationId, epoch: req.expectedEpoch + 1, deliveredCount: 2 }))
        )(req);
      }),
      removeMember: unary(async (req: RemoveMemberRequest) => {
        calls.push(`remove:${req.conversationId}:${req.targetAccountId}`);
        return (
          fakes.removeMember ??
          (async () => ({ conversationId: req.conversationId, epoch: req.expectedEpoch + 1, deliveredCount: 1 }))
        )(req);
      }),
      leaveGroup: unary(async (req: LeaveGroupRequest) => {
        calls.push(`leave:${req.conversationId}`);
        return (
          fakes.leaveGroup ??
          (async () => ({
            conversationId: req.conversationId,
            epoch: req.expectedEpoch + 1,
            promotedAdminAccountId: PEER_ACCOUNT,
            groupClosed: false,
          }))
        )(req);
      }),
      updateMemberRole: unary(async (req: UpdateMemberRoleRequest) => {
        calls.push(`role:${req.conversationId}:${req.targetAccountId}`);
        return (
          fakes.updateMemberRole ??
          (async () => ({ conversationId: req.conversationId, targetAccountId: req.targetAccountId, role: req.role }))
        )(req);
      }),
      updateGroupMetadata: unary(async (req: UpdateGroupMetadataRequest) => {
        calls.push(`meta:${req.conversationId}`);
        return (
          fakes.updateGroupMetadata ??
          (async () => ({ conversationId: req.conversationId, metaVersion: req.expectedMetaVersion + 1 }))
        )(req);
      }),
      submitGroupCommit: unary(async (req: SubmitGroupCommitRequest) => {
        calls.push(`commit:${req.conversationId}`);
        return (
          fakes.submitGroupCommit ??
          (async () => ({ conversationId: req.conversationId, epoch: req.expectedEpoch + 1, deliveredCount: 1 }))
        )(req);
      }),
      createInviteLink: unary(async (req: CreateInviteLinkRequest) => {
        calls.push(`invite-create:${req.conversationId}`);
        return (
          fakes.createInviteLink ??
          (async () => ({ inviteId: 'inv-1', token: 'tok-secret', expiresAtMs: req.expiresAtMs, maxUses: req.maxUses }))
        )(req);
      }),
      revokeInviteLink: unary(async (req: RevokeInviteLinkRequest) => {
        calls.push(`invite-revoke:${req.conversationId}:${req.inviteId}`);
        return (fakes.revokeInviteLink ?? (async () => ({ inviteId: req.inviteId, revokedAtMs: 5000 })))(req);
      }),
      previewInviteLink: unary(async (req: PreviewInviteLinkRequest) => {
        calls.push(`invite-preview:${req.token}`);
        return (
          fakes.previewInviteLink ??
          (async () => ({
            conversationId: 'grp-1',
            encryptedMetadata: Buffer.from('opaque-meta'),
            metaVersion: 1,
            memberCount: 2,
            groupInfo: Buffer.from('group-info'),
            currentEpoch: 1,
            alreadyMember: false,
          }))
        )(req);
      }),
      joinByInviteLink: unary(async (req: JoinByInviteLinkRequest) => {
        calls.push(`invite-join:${req.token}`);
        return (fakes.joinByInviteLink ?? (async () => ({ group: sampleGroup('grp-1') })))(req);
      }),
    });
    hosts.push(groupsHost);

    app = await createEdge(
      {
        echoGrpcAddress: '127.0.0.1:1',
        groupsGrpcAddress: `127.0.0.1:${await groupsHost.start()}`,
        sessionPublicKeys: { 'sess-1': SESSION_PUBLIC },
      },
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  it('enforces AuthGuard on all 13 /v1/groups/* routes and calls nobody on 401', async () => {
    const url = await startEdge();
    const expired = { authorization: `Bearer ${signer({ accountId: ACCOUNT, deviceId: DEVICE }, Date.now() - 20 * 60_000).token}` };
    const json = { 'content-type': 'application/json' };

    const checks = [
      fetch(`${url}/v1/groups`, { method: 'POST', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups`, { headers: expired }),
      fetch(`${url}/v1/groups/g1`, { headers: expired }),
      fetch(`${url}/v1/groups/g1/members`, { method: 'POST', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/members/u2`, { method: 'DELETE', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/leave`, { method: 'POST', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/members/u2/role`, { method: 'PATCH', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/metadata`, { method: 'PUT', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/commits`, { method: 'POST', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/invites`, { method: 'POST', headers: json, body: '{}' }),
      fetch(`${url}/v1/groups/g1/invites/i1`, { method: 'DELETE', headers: expired }),
      fetch(`${url}/v1/groups/invites/tok-1`, { headers: expired }),
      fetch(`${url}/v1/groups/invites/tok-1/join`, { method: 'POST', headers: json, body: '{}' }),
    ];

    for (const res of await Promise.all(checks)) {
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it('round-trips all 13 /v1/groups/* routes including PATCH role, DELETE member, and invite preview/join', async () => {
    const url = await startEdge();
    const h = { 'content-type': 'application/json', ...bearer() };

    // 1. POST /v1/groups
    const createRes = await fetch(`${url}/v1/groups`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        conversationId: 'grp-1',
        initialEpoch: 1,
        members: [{ accountId: PEER_ACCOUNT, deviceId: PEER_DEVICE }],
        welcomes: [{ envelopeId: 'w1', recipientDeviceId: PEER_DEVICE, payload: b64('welcome') }],
        encryptedMetadata: b64('opaque-meta'),
        groupInfo: b64('group-info'),
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.conversationId).toBe('grp-1');
    expect(created.members[0].devices[0].identityPublicKey).toBe(SAMPLE_KEY.toString('base64'));

    // 2. GET /v1/groups & 3. GET /v1/groups/:id
    const listRes = await fetch(`${url}/v1/groups`, { headers: bearer() });
    expect(listRes.status).toBe(200);
    expect((await listRes.json()).groups).toHaveLength(1);

    const getRes = await fetch(`${url}/v1/groups/grp-1`, { headers: bearer() });
    expect(getRes.status).toBe(200);
    expect((await getRes.json()).conversationId).toBe('grp-1');

    // 4. POST /v1/groups/:id/members (with 256 KiB payload to prove 2 MiB JSON limit)
    const bigGroupInfo = Buffer.alloc(256 * 1024, 0xab).toString('base64');
    const addRes = await fetch(`${url}/v1/groups/grp-1/members`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        expectedEpoch: 1,
        envelopeId: 'e-add',
        commitPayload: b64('commit'),
        addMembers: [{ accountId: PEER_ACCOUNT, deviceId: PEER_DEVICE }],
        groupInfo: bigGroupInfo,
      }),
    });
    expect(addRes.status).toBe(200);
    expect(await addRes.json()).toEqual({ conversationId: 'grp-1', epoch: 2, deliveredCount: 2 });

    // 5. PATCH /v1/groups/:id/members/:accountId/role
    const roleRes = await fetch(`${url}/v1/groups/grp-1/members/${PEER_ACCOUNT}/role`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ role: 'ADMIN' }),
    });
    expect(roleRes.status).toBe(200);
    expect(await roleRes.json()).toEqual({ conversationId: 'grp-1', targetAccountId: PEER_ACCOUNT, role: 'ADMIN' });

    // 6. PUT /v1/groups/:id/metadata
    const metaRes = await fetch(`${url}/v1/groups/grp-1/metadata`, {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ expectedMetaVersion: 1, encryptedMetadata: b64('meta-v2') }),
    });
    expect(metaRes.status).toBe(200);
    expect(await metaRes.json()).toEqual({ conversationId: 'grp-1', metaVersion: 2 });

    // 7. POST /v1/groups/:id/commits
    const commitRes = await fetch(`${url}/v1/groups/grp-1/commits`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ expectedEpoch: 2, envelopeId: 'e-self', commitPayload: b64('self'), groupInfo: b64('gi3') }),
    });
    expect(commitRes.status).toBe(200);
    expect((await commitRes.json()).epoch).toBe(3);

    // 8. POST /v1/groups/:id/invites -> 9. GET /v1/groups/invites/:token -> 10. POST /v1/groups/invites/:token/join -> 11. DELETE /v1/groups/:id/invites/:inviteId
    const invCreateRes = await fetch(`${url}/v1/groups/grp-1/invites`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ maxUses: 5 }),
    });
    expect(invCreateRes.status).toBe(201);
    const inv = await invCreateRes.json();
    expect(inv.token).toBe('tok-secret');

    const previewRes = await fetch(`${url}/v1/groups/invites/tok-secret`, { headers: bearer() });
    expect(previewRes.status).toBe(200);
    expect((await previewRes.json()).conversationId).toBe('grp-1');

    const joinRes = await fetch(`${url}/v1/groups/invites/tok-secret/join`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ expectedEpoch: 3, envelopeId: 'e-join', commitPayload: b64('ext'), groupInfo: b64('gi4') }),
    });
    expect(joinRes.status).toBe(200);
    expect((await joinRes.json()).conversationId).toBe('grp-1');

    const revokeRes = await fetch(`${url}/v1/groups/grp-1/invites/inv-1`, { method: 'DELETE', headers: bearer() });
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toEqual({ inviteId: 'inv-1', revokedAtMs: 5000 });

    // 12. DELETE /v1/groups/:id/members/:accountId
    const rmRes = await fetch(`${url}/v1/groups/grp-1/members/${PEER_ACCOUNT}`, {
      method: 'DELETE',
      headers: h,
      body: JSON.stringify({
        expectedEpoch: 4,
        envelopeId: 'e-rm',
        commitPayload: b64('rm'),
        removeDeviceIds: [PEER_DEVICE],
        groupInfo: b64('gi5'),
      }),
    });
    expect(rmRes.status).toBe(200);
    expect((await rmRes.json()).epoch).toBe(5);

    // 13. POST /v1/groups/:id/leave
    const leaveRes = await fetch(`${url}/v1/groups/grp-1/leave`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        expectedEpoch: 5,
        envelopeId: 'e-leave',
        commitPayload: b64('leave'),
        removeDeviceIds: [DEVICE],
        groupInfo: b64('gi6'),
      }),
    });
    expect(leaveRes.status).toBe(200);
    expect(await leaveRes.json()).toEqual({
      conversationId: 'grp-1',
      epoch: 6,
      promotedAdminAccountId: PEER_ACCOUNT,
      groupClosed: false,
    });
  });

  it('maps domain gRPC refusals to exact HTTP status codes (403 ADMIN_REQUIRED, 409 EPOCH_CONFLICT, 410 INVITE_REVOKED)', async () => {
    const url = await startEdge({
      addMembers: async () => {
        throw new GrpcError(grpc.status.PERMISSION_DENIED, 'ADMIN_REQUIRED');
      },
      submitGroupCommit: async () => {
        throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'EPOCH_CONFLICT');
      },
      previewInviteLink: async () => {
        throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'INVITE_REVOKED');
      },
    });
    const h = { 'content-type': 'application/json', ...bearer() };

    const adminErr = await fetch(`${url}/v1/groups/grp-1/members`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        expectedEpoch: 1,
        envelopeId: 'e1',
        commitPayload: b64('c'),
        addMembers: [{ accountId: PEER_ACCOUNT, deviceId: PEER_DEVICE }],
        groupInfo: b64('gi'),
      }),
    });
    expect(adminErr.status).toBe(403);
    expect(await adminErr.json()).toEqual({ statusCode: 403, code: 'ADMIN_REQUIRED' });

    const conflictErr = await fetch(`${url}/v1/groups/grp-1/commits`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ expectedEpoch: 1, envelopeId: 'e2', commitPayload: b64('c'), groupInfo: b64('gi') }),
    });
    expect(conflictErr.status).toBe(409);
    expect(await conflictErr.json()).toEqual({ statusCode: 409, code: 'EPOCH_CONFLICT' });

    const revokedErr = await fetch(`${url}/v1/groups/invites/tok-revoked`, { headers: bearer() });
    expect(revokedErr.status).toBe(410);
    expect(await revokedErr.json()).toEqual({ statusCode: 410, code: 'INVITE_REVOKED' });
  });
});
