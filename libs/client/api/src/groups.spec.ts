import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGroupsApi, GroupsApiError } from './index';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

let server: Server;
let baseUrl: string;
let seen: Seen[] = [];
let reply: { status: number; body?: unknown } = { status: 200, body: {} };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: text === '' ? undefined : JSON.parse(text),
      });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((done) => server.close(done)));

afterEach(() => {
  seen = [];
  reply = { status: 200, body: {} };
});

const FINGERPRINT = 'install-groups-123456';
const groupsApi = (clientType: 'native' | 'web' = 'native') =>
  createGroupsApi({ baseUrl, clientType, fingerprint: async () => FINGERPRINT });
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as GroupsApiError);

const SAMPLE_GROUP = {
  conversationId: 'grp-1',
  epoch: 1,
  metaVersion: 1,
  encryptedMetadata: 'AQID',
  groupInfo: 'BAUG',
  members: [
    {
      accountId: 'acc-alice',
      role: 'ADMIN' as const,
      joinedAtMs: 1000,
      devices: [{ deviceId: 'dev-alice', identityPublicKey: 'BwgJ' }],
    },
  ],
  activeInvites: [],
  closed: false,
  createdAtMs: 1000,
};

describe('createGroupsApi', () => {
  it('creates a group via POST /v1/groups', async () => {
    reply = { status: 201, body: SAMPLE_GROUP };

    const out = await groupsApi().createGroup('tok', {
      conversationId: 'grp-1',
      initialEpoch: 1,
      members: [{ accountId: 'acc-bob', deviceId: 'dev-bob' }],
      welcomes: [{ envelopeId: 'env-w1', recipientDeviceId: 'dev-bob', payload: 'AQID' }],
      encryptedMetadata: 'AQID',
      groupInfo: 'BAUG',
    });

    expect(out).toEqual(SAMPLE_GROUP);
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/groups',
      body: {
        conversationId: 'grp-1',
        initialEpoch: 1,
        members: [{ accountId: 'acc-bob', deviceId: 'dev-bob' }],
        welcomes: [{ envelopeId: 'env-w1', recipientDeviceId: 'dev-bob', payload: 'AQID' }],
        encryptedMetadata: 'AQID',
        groupInfo: 'BAUG',
      },
    });
    expect(seen[0].headers['authorization']).toBe('Bearer tok');
    expect(seen[0].headers['x-client-fingerprint']).toBe(FINGERPRINT);
  });

  it('lists my groups via GET /v1/groups', async () => {
    const body = {
      groups: [
        {
          conversationId: 'grp-1',
          epoch: 1,
          metaVersion: 1,
          encryptedMetadata: 'AQID',
          memberCount: 2,
          myRole: 'ADMIN',
          closed: false,
          createdAtMs: 1000,
        },
      ],
    };
    reply = { status: 200, body };

    expect(await groupsApi().listMyGroups('tok')).toEqual(body);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/groups' });
  });

  it('fetches group details via GET /v1/groups/:id', async () => {
    reply = { status: 200, body: SAMPLE_GROUP };

    expect(await groupsApi().getGroup('tok', 'grp-1')).toEqual(SAMPLE_GROUP);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/groups/grp-1' });
  });

  it('adds members via POST /v1/groups/:id/members', async () => {
    reply = { status: 200, body: { conversationId: 'grp-1', epoch: 2, deliveredCount: 2 } };

    const out = await groupsApi().addMembers('tok', 'grp-1', {
      expectedEpoch: 1,
      envelopeId: 'env-add-1',
      commitPayload: 'AQID',
      welcomes: [{ envelopeId: 'env-w2', recipientDeviceId: 'dev-charlie', payload: 'BAUG' }],
      addMembers: [{ accountId: 'acc-charlie', deviceId: 'dev-charlie' }],
      groupInfo: 'BwgJ',
    });

    expect(out).toEqual({ conversationId: 'grp-1', epoch: 2, deliveredCount: 2 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/groups/grp-1/members',
      body: {
        expectedEpoch: 1,
        envelopeId: 'env-add-1',
        commitPayload: 'AQID',
        welcomes: [{ envelopeId: 'env-w2', recipientDeviceId: 'dev-charlie', payload: 'BAUG' }],
        addMembers: [{ accountId: 'acc-charlie', deviceId: 'dev-charlie' }],
        groupInfo: 'BwgJ',
      },
    });
  });

  it('removes a member via DELETE /v1/groups/:id/members/:accountId with JSON body', async () => {
    reply = { status: 200, body: { conversationId: 'grp-1', epoch: 3, deliveredCount: 1 } };

    const out = await groupsApi().removeMember('tok', 'grp-1', 'acc-charlie', {
      expectedEpoch: 2,
      envelopeId: 'env-rem-1',
      commitPayload: 'AQID',
      removeDeviceIds: ['dev-charlie'],
      groupInfo: 'BAUG',
    });

    expect(out).toEqual({ conversationId: 'grp-1', epoch: 3, deliveredCount: 1 });
    expect(seen[0]).toMatchObject({
      method: 'DELETE',
      url: '/v1/groups/grp-1/members/acc-charlie',
      body: {
        expectedEpoch: 2,
        envelopeId: 'env-rem-1',
        commitPayload: 'AQID',
        removeDeviceIds: ['dev-charlie'],
        groupInfo: 'BAUG',
      },
    });
  });

  it('leaves a group via POST /v1/groups/:id/leave', async () => {
    reply = {
      status: 200,
      body: { conversationId: 'grp-1', epoch: 4, promotedAdminAccountId: 'acc-bob', groupClosed: false },
    };

    const out = await groupsApi().leaveGroup('tok', 'grp-1', {
      expectedEpoch: 3,
      envelopeId: 'env-leave-1',
      commitPayload: 'AQID',
      removeDeviceIds: ['dev-alice'],
      groupInfo: 'BAUG',
    });

    expect(out).toEqual({
      conversationId: 'grp-1',
      epoch: 4,
      promotedAdminAccountId: 'acc-bob',
      groupClosed: false,
    });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/groups/grp-1/leave',
    });
  });

  it('updates a member role via PATCH /v1/groups/:id/members/:accountId/role', async () => {
    reply = { status: 200, body: { conversationId: 'grp-1', targetAccountId: 'acc-bob', role: 'ADMIN' } };

    const out = await groupsApi().updateMemberRole('tok', 'grp-1', 'acc-bob', 'ADMIN');

    expect(out).toEqual({ conversationId: 'grp-1', targetAccountId: 'acc-bob', role: 'ADMIN' });
    expect(seen[0]).toMatchObject({
      method: 'PATCH',
      url: '/v1/groups/grp-1/members/acc-bob/role',
      body: { role: 'ADMIN' },
    });
  });

  it('updates group metadata via PUT /v1/groups/:id/metadata', async () => {
    reply = { status: 200, body: { conversationId: 'grp-1', metaVersion: 2 } };

    const out = await groupsApi().updateGroupMetadata('tok', 'grp-1', {
      expectedMetaVersion: 1,
      encryptedMetadata: 'AQID',
    });

    expect(out).toEqual({ conversationId: 'grp-1', metaVersion: 2 });
    expect(seen[0]).toMatchObject({
      method: 'PUT',
      url: '/v1/groups/grp-1/metadata',
      body: { expectedMetaVersion: 1, encryptedMetadata: 'AQID' },
    });
  });

  it('submits a self-update commit via POST /v1/groups/:id/commits', async () => {
    reply = { status: 200, body: { conversationId: 'grp-1', epoch: 5, deliveredCount: 2 } };

    const out = await groupsApi().submitGroupCommit('tok', 'grp-1', {
      expectedEpoch: 4,
      envelopeId: 'env-self-1',
      commitPayload: 'AQID',
      groupInfo: 'BAUG',
    });

    expect(out).toEqual({ conversationId: 'grp-1', epoch: 5, deliveredCount: 2 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/groups/grp-1/commits',
      body: { expectedEpoch: 4, envelopeId: 'env-self-1', commitPayload: 'AQID', groupInfo: 'BAUG' },
    });
  });

  it('creates and revokes invite links via POST /v1/groups/:id/invites and DELETE /v1/groups/:id/invites/:inviteId', async () => {
    reply = { status: 201, body: { inviteId: 'inv-1', token: 'tok-abc', expiresAtMs: 5000, maxUses: 10 } };

    const created = await groupsApi().createInviteLink('tok', 'grp-1', { expiresAtMs: 5000, maxUses: 10 });
    expect(created).toEqual({ inviteId: 'inv-1', token: 'tok-abc', expiresAtMs: 5000, maxUses: 10 });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/groups/grp-1/invites',
      body: { expiresAtMs: 5000, maxUses: 10 },
    });

    reply = { status: 200, body: { inviteId: 'inv-1', revokedAtMs: 6000 } };
    const revoked = await groupsApi().revokeInviteLink('tok', 'grp-1', 'inv-1');
    expect(revoked).toEqual({ inviteId: 'inv-1', revokedAtMs: 6000 });
    expect(seen[1]).toMatchObject({
      method: 'DELETE',
      url: '/v1/groups/grp-1/invites/inv-1',
    });
  });

  it('previews and joins an invite link without ever sending any #fragment over HTTP', async () => {
    const previewBody = {
      conversationId: 'grp-1',
      encryptedMetadata: 'AQID',
      metaVersion: 1,
      memberCount: 2,
      groupInfo: 'BAUG',
      currentEpoch: 1,
      alreadyMember: false,
    };
    reply = { status: 200, body: previewBody };

    const preview = await groupsApi().previewInviteLink('tok', 'tok-abc#SECRET_META_KEY_FRAGMENT');
    expect(preview).toEqual(previewBody);
    expect(seen[0].url).toBe('/v1/groups/invites/tok-abc');
    expect(seen[0].url).not.toContain('#');
    expect(seen[0].url).not.toContain('SECRET_META_KEY_FRAGMENT');
    expect(JSON.stringify(seen[0].headers)).not.toContain('SECRET_META_KEY_FRAGMENT');

    reply = { status: 200, body: SAMPLE_GROUP };
    const joined = await groupsApi().joinByInviteLink('tok', 'tok-abc#SECRET_META_KEY_FRAGMENT', {
      expectedEpoch: 1,
      envelopeId: 'env-join-1',
      commitPayload: 'AQID',
      groupInfo: 'BAUG',
    });
    expect(joined).toEqual(SAMPLE_GROUP);
    expect(seen[1].url).toBe('/v1/groups/invites/tok-abc/join');
    expect(seen[1].url).not.toContain('SECRET_META_KEY_FRAGMENT');
    expect(JSON.stringify(seen[1].body)).not.toContain('SECRET_META_KEY_FRAGMENT');
  });

  it.each([
    [400, 'INVALID_REQUEST'],
    [400, 'GROUP_SIZE_LIMIT'],
    [403, 'ADMIN_REQUIRED'],
    [403, 'NOT_A_MEMBER'],
    [404, 'GROUP_NOT_FOUND'],
    [404, 'INVITE_NOT_FOUND'],
    [409, 'GROUP_EXISTS'],
    [409, 'EPOCH_CONFLICT'],
    [409, 'META_VERSION_CONFLICT'],
    [409, 'GROUP_CLOSED'],
    [410, 'INVITE_REVOKED'],
    [410, 'INVITE_EXPIRED'],
    [410, 'INVITE_EXHAUSTED'],
  ])('maps %s %s into GroupsApiError', async (status, code) => {
    reply = { status, body: { statusCode: status, code } };

    const err = await failure(groupsApi().getGroup('tok', 'grp-1'));
    expect(err).toMatchObject({ name: 'GroupsApiError', status, code });
  });
});
