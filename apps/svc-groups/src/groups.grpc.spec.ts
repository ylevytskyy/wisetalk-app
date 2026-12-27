import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ConversationKind,
  GroupRole,
  GroupsServiceClient,
  IdentityServiceService,
  MessagingServiceService,
  type CreateConversationRequest,
  type GetDeviceKeyRequest,
  type ListAccountDevicesRequest,
  type FindAcceptedCommitRequest,
  type ListConversationMembersRequest,
  type SubmitCommitRequest,
} from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcError, GrpcServerHost, signInternalToken, unary } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('GroupsService over gRPC', () => {
  let pg: TestPostgres;
  let app: INestApplicationContext | undefined;
  let client: GroupsServiceClient | undefined;
  let messagingHost: GrpcServerHost | undefined;
  let identityHost: GrpcServerHost | undefined;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_groups', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    await messagingHost?.stop();
    await identityHost?.stop();
    app = client = messagingHost = identityHost = undefined;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-groups')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('enforces internal auth and round-trips all 13 RPCs against internal svc-messaging & svc-identity', async () => {
    const aliceAcc = randomUUID();
    const aliceDev = randomUUID();
    const bobAcc = randomUUID();
    const bobDev = randomUUID();
    const daveAcc = randomUUID();
    const daveDev = randomUUID();
    const aliceKey = randomBytes(32);
    const bobKey = randomBytes(32);
    const daveKey = randomBytes(32);

    const devicesByAcc = new Map<string, string[]>([
      [aliceAcc, [aliceDev]],
      [bobAcc, [bobDev]],
      [daveAcc, [daveDev]],
    ]);
    const keysByDev = new Map<string, Buffer>([
      [aliceDev, aliceKey],
      [bobDev, bobKey],
      [daveDev, daveKey],
    ]);

    const convState = new Map<string, { epoch: number; members: Map<string, string> }>();
    const seenCallerServices: string[] = [];
    let changedLater: { members: Array<{ accountId: string; deviceId: string }>; joinedLaterDeviceIds: string[] } = {
      members: [],
      joinedLaterDeviceIds: [],
    };
    const acceptedCommits = new Map<string, { epoch: number; digest: Buffer }>();

    messagingHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-messaging' });
    messagingHost.addService(MessagingServiceService, {
      createConversation: unary(async (req: CreateConversationRequest) => {
        expect(req.kind).toBe(ConversationKind.CONVERSATION_KIND_GROUP);
        const members = new Map<string, string>([[req.creatorDeviceId, req.creatorAccountId]]);
        for (const m of req.members) members.set(m.deviceId, m.accountId);
        convState.set(req.conversationId, { epoch: req.initialEpoch, members });
        return { conversationId: req.conversationId, epoch: req.initialEpoch };
      }),
      submitCommit: unary(async (req: SubmitCommitRequest) => {
        seenCallerServices.push(req.callerService);
        const conv = convState.get(req.conversationId);
        if (!conv) throw new GrpcError(grpc.status.NOT_FOUND, 'CONVERSATION_NOT_FOUND');
        if (conv.epoch !== req.expectedEpoch) throw new GrpcError(grpc.status.FAILED_PRECONDITION, 'EPOCH_CONFLICT');
        conv.epoch += 1;
        for (const m of req.addMembers) conv.members.set(m.deviceId, m.accountId);
        for (const d of req.removeDeviceIds) conv.members.delete(d);
        acceptedCommits.set(req.envelopeId, { epoch: conv.epoch, digest: Buffer.from(req.requestDigest!) });
        return { conversationId: req.conversationId, epoch: conv.epoch, deliveredCount: conv.members.size };
      }),
      findAcceptedCommit: unary(async (req: FindAcceptedCommitRequest) => {
        const known = acceptedCommits.get(req.envelopeId);
        return known === undefined || !known.digest.equals(Buffer.from(req.requestDigest))
          ? { accepted: false, epoch: 0, members: [], joinedLaterDeviceIds: [] }
          : { accepted: true, epoch: known.epoch, ...changedLater };
      }),
      listConversationMembers: unary(async (req: ListConversationMembersRequest) => {
        const conv = convState.get(req.conversationId);
        if (!conv) throw new GrpcError(grpc.status.NOT_FOUND, 'CONVERSATION_NOT_FOUND');
        return {
          members: [...conv.members.entries()].map(([deviceId, accountId]) => ({ deviceId, accountId })),
          kind: ConversationKind.CONVERSATION_KIND_GROUP,
          currentEpoch: conv.epoch,
        };
      }),
    });
    const messagingPort = await messagingHost.start();

    identityHost = new GrpcServerHost({ address: '127.0.0.1:0', internalAuthAudience: 'svc-identity' });
    identityHost.addService(IdentityServiceService, {
      listAccountDevices: unary(async (req: ListAccountDevicesRequest) => ({
        accounts: req.accountIds.map((accountId) => ({ accountId, deviceIds: devicesByAcc.get(accountId) ?? [] })),
      })),
      getDeviceKey: unary(async (req: GetDeviceKeyRequest) => {
        const key = keysByDev.get(req.deviceId);
        if (!key) throw new GrpcError(grpc.status.NOT_FOUND, 'DEVICE_NOT_FOUND');
        return { identityPublicKey: key };
      }),
    });
    const identityPort = await identityHost.start();

    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_groups', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        messagingGrpcAddress: `127.0.0.1:${messagingPort}`,
        identityGrpcAddress: `127.0.0.1:${identityPort}`,
        migrationsFolder,
      }),
      { logger: false },
    );
    client = new GroupsServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());

    // Internal auth enforcement.
    expect(
      await failure(callUnary((cb) => client!.listMyGroups({ accountId: aliceAcc }, cb))),
    ).toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    expect(
      await failure(callUnary((cb) => client!.listMyGroups({ accountId: aliceAcc }, md(signInternalToken('svc-keys')), cb))),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED });

    // 1. CreateGroup
    const convId = randomUUID();
    const created = await callUnary((cb) =>
      client!.createGroup(
        {
          conversationId: convId,
          creatorAccountId: aliceAcc,
          creatorDeviceId: aliceDev,
          initialEpoch: 1,
          members: [{ accountId: aliceAcc, deviceId: aliceDev }],
          welcomes: [],
          encryptedMetadata: Buffer.from('meta-v1'),
          groupInfo: Buffer.from('gi-1'),
        },
        md(),
        cb,
      ),
    );
    expect(created.group?.epoch).toBe(1);
    expect(Buffer.from(created.group!.members[0]!.devices[0]!.identityPublicKey)).toEqual(aliceKey);

    // 2. AddMembers (Bob)
    const added = await callUnary((cb) =>
      client!.addMembers(
        {
          conversationId: convId,
          actorAccountId: aliceAcc,
          actorDeviceId: aliceDev,
          expectedEpoch: 1,
          envelopeId: 'env-add-bob',
          commitPayload: Buffer.from('c-add-bob'),
          welcomes: [{ envelopeId: 'w-bob', recipientDeviceId: bobDev, payload: Buffer.from('welcome-bob') }],
          addMembers: [{ accountId: bobAcc, deviceId: bobDev }],
          groupInfo: Buffer.from('gi-2'),
        },
        md(),
        cb,
      ),
    );
    expect(added.epoch).toBe(2);

    // 3. GetGroup & 4. ListMyGroups
    const fetched = await callUnary((cb) =>
      client!.getGroup({ conversationId: convId, requesterAccountId: bobAcc, requesterDeviceId: bobDev }, md(), cb),
    );
    expect(fetched.group?.members).toHaveLength(2);
    const listed = await callUnary((cb) => client!.listMyGroups({ accountId: bobAcc }, md(), cb));
    expect(listed.groups).toHaveLength(1);

    // 5. UpdateMemberRole & 6. UpdateGroupMetadata & 7. SubmitGroupCommit
    const promoted = await callUnary((cb) =>
      client!.updateMemberRole(
        { conversationId: convId, actorAccountId: aliceAcc, targetAccountId: bobAcc, role: GroupRole.GROUP_ROLE_ADMIN },
        md(),
        cb,
      ),
    );
    expect(promoted.role).toBe(GroupRole.GROUP_ROLE_ADMIN);

    const updatedMeta = await callUnary((cb) =>
      client!.updateGroupMetadata(
        { conversationId: convId, actorAccountId: bobAcc, expectedMetaVersion: 1, encryptedMetadata: Buffer.from('meta-v2') },
        md(),
        cb,
      ),
    );
    expect(updatedMeta.metaVersion).toBe(2);

    const selfCommit = await callUnary((cb) =>
      client!.submitGroupCommit(
        {
          conversationId: convId,
          actorAccountId: bobAcc,
          actorDeviceId: bobDev,
          expectedEpoch: 2,
          envelopeId: 'env-self-1',
          commitPayload: Buffer.from('c-self'),
          groupInfo: Buffer.from('gi-3'),
        },
        md(),
        cb,
      ),
    );
    expect(selfCommit.epoch).toBe(3);

    // 8. CreateInviteLink -> 9. PreviewInviteLink -> 10. JoinByInviteLink -> 11. RevokeInviteLink
    const invite = await callUnary((cb) =>
      client!.createInviteLink({ conversationId: convId, actorAccountId: aliceAcc, expiresAtMs: 0, maxUses: 5 }, md(), cb),
    );
    const preview = await callUnary((cb) =>
      client!.previewInviteLink({ token: invite.token, requesterAccountId: daveAcc }, md(), cb),
    );
    expect(preview.conversationId).toBe(convId);
    expect(preview.currentEpoch).toBe(3);

    const joined = await callUnary((cb) =>
      client!.joinByInviteLink(
        {
          token: invite.token,
          joinerAccountId: daveAcc,
          joinerDeviceId: daveDev,
          expectedEpoch: 3,
          envelopeId: 'env-join-dave',
          commitPayload: Buffer.from('c-ext-dave'),
          groupInfo: Buffer.from('gi-4'),
        },
        md(),
        cb,
      ),
    );
    expect(joined.group?.epoch).toBe(4);

    const revoked = await callUnary((cb) =>
      client!.revokeInviteLink({ conversationId: convId, actorAccountId: aliceAcc, inviteId: invite.inviteId }, md(), cb),
    );
    expect(revoked.revokedAtMs).toBeGreaterThan(0);

    // 12. RemoveMember (Dave) & 13. LeaveGroup (Alice)
    const removeDave = () => callUnary((cb) =>
      client!.removeMember(
        {
          conversationId: convId,
          actorAccountId: aliceAcc,
          actorDeviceId: aliceDev,
          targetAccountId: daveAcc,
          expectedEpoch: 4,
          envelopeId: 'env-rm-dave',
          commitPayload: Buffer.from('c-rm-dave'),
          removeDeviceIds: [daveDev],
          groupInfo: Buffer.from('gi-5'),
        },
        md(),
        cb,
      ),
    );
    expect((await removeDave()).epoch).toBe(5);

    // The same RemoveMember again, as if its groups-side record had failed. svc-messaging says that Dave came back
    // since, so he stays; then that he did not, so he goes.
    const forget = async (envelopeId: string) => {
      const lost = await pg.admin.query('DELETE FROM groups.commit_idempotency WHERE envelope_id = $1', [envelopeId]);
      expect(lost.rowCount).toBe(1);
    };
    const daveIsIn = async () => {
      const { rows } = await pg.admin.query(
        'SELECT 1 FROM groups.members WHERE conversation_id = $1 AND account_id = $2 AND removed_at IS NULL',
        [convId, daveAcc],
      );
      return rows.length === 1;
    };
    await pg.admin.query('UPDATE groups.members SET removed_at = NULL WHERE conversation_id = $1 AND account_id = $2', [convId, daveAcc]);
    await forget('env-rm-dave');
    changedLater = { members: [{ accountId: daveAcc, deviceId: daveDev }], joinedLaterDeviceIds: [daveDev] };
    expect((await removeDave()).epoch).toBe(5);
    expect(await daveIsIn()).toBe(true);
    await forget('env-rm-dave');
    changedLater = { members: [], joinedLaterDeviceIds: [] };
    expect((await removeDave()).epoch).toBe(5);
    expect(await daveIsIn()).toBe(false);

    const leave = () => callUnary((cb) =>
      client!.leaveGroup(
        {
          conversationId: convId,
          actorAccountId: aliceAcc,
          actorDeviceId: aliceDev,
          expectedEpoch: 5,
          envelopeId: 'env-leave-alice',
          commitPayload: Buffer.from('c-leave-alice'),
          removeDeviceIds: [aliceDev],
          groupInfo: Buffer.from('gi-6'),
        },
        md(),
        cb,
      ),
    );
    expect((await leave()).epoch).toBe(6);

    // 14. The same LeaveGroup again: Alice is no member any more, and is still answered.
    await forget('env-leave-alice');
    expect((await leave()).epoch).toBe(6);
    expect(seenCallerServices.every((s) => s === 'svc-groups')).toBe(true);
  });
});
