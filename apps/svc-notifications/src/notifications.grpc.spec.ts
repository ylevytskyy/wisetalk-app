import 'reflect-metadata';
import * as grpc from '@grpc/grpc-js';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  NotificationsServiceClient,
  PushPlatform,
  PushTokenKind,
  VoipCallType,
  VoipPushKind,
} from '@wisetalk/contracts-proto';
import { callUnary, configureInternalAuth, GrpcServerHost, signInternalToken } from '@wisetalk/server-grpc';
import { provisionServiceSchema } from '@wisetalk/server-kernel';
import { startPostgres, type TestPostgres } from '@wisetalk/server-testing';
import { AppModule } from './app.module';
import type { PushProviderConfig } from './notifications.database';
import { SCHEMA } from './schema';

const migrationsFolder = new URL('../migrations', import.meta.url).pathname;
const ROLE_PASSWORD = 'test-only-password';

describe('NotificationsService over gRPC', () => {
  let pg: TestPostgres;
  let app: INestApplicationContext | undefined;
  let client: NotificationsServiceClient | undefined;
  let apnsServer: http2.Http2Server | undefined;
  let fcmServer: http.Server | undefined;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    configureInternalAuth({
      issuer: 'edge',
      kid: 'edge-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeysPem: { 'edge-1': publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    });
    pg = await startPostgres();
    await provisionServiceSchema(pg.admin, { schema: SCHEMA, role: 'svc_notifications', password: ROLE_PASSWORD });
  });

  afterEach(async () => {
    client?.close();
    await app?.close();
    if (apnsServer !== undefined) {
      await new Promise<void>((resolve) => apnsServer!.close(() => resolve()));
      apnsServer = undefined;
    }
    if (fcmServer !== undefined) {
      await new Promise<void>((resolve) => fcmServer!.close(() => resolve()));
      fcmServer = undefined;
    }
    app = client = undefined;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  async function startService(push: PushProviderConfig): Promise<NotificationsServiceClient> {
    app = await NestFactory.createApplicationContext(
      AppModule.register({
        databaseUrl: pg.urlFor('svc_notifications', ROLE_PASSWORD),
        grpcAddress: '127.0.0.1:0',
        migrationsFolder,
        push,
      }),
      { logger: false },
    );
    client = new NotificationsServiceClient(`127.0.0.1:${app.get(GrpcServerHost).boundPort}`, grpc.credentials.createInsecure());
    return client;
  }

  const md = (token?: string) => {
    const m = new grpc.Metadata();
    m.set('authorization', `Bearer ${token ?? signInternalToken('svc-notifications')}`);
    return m;
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: grpc.ServiceError) => e);

  it('enforces internal auth (UNAUTHENTICATED without token, PERMISSION_DENIED for wrong audience)', async () => {
    const c = await startService({ mode: 'capture' });

    expect(
      await failure(
        callUnary((cb) =>
          c.registerPushToken(
            {
              deviceId: randomUUID(),
              accountId: randomUUID(),
              platform: PushPlatform.PUSH_PLATFORM_IOS,
              tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
              token: 'tok-1',
              bundleId: 'app.wisetalk.mobile',
            },
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.UNAUTHENTICATED });

    expect(
      await failure(
        callUnary((cb) =>
          c.registerPushToken(
            {
              deviceId: randomUUID(),
              accountId: randomUUID(),
              platform: PushPlatform.PUSH_PLATFORM_IOS,
              tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
              token: 'tok-1',
              bundleId: 'app.wisetalk.mobile',
            },
            md(signInternalToken('svc-calls')),
            cb,
          ),
        ),
      ),
    ).toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('dispatches INVITE and CANCEL VoIP pushes to mock APNs HTTP/2 and FCM HTTP v1 servers and prunes stale tokens', async () => {
    const apnsReceived: { path: string; headers: http2.IncomingHttpHeaders; body: string }[] = [];
    let apnsNextStatus = 200;
    apnsServer = http2.createServer();
    apnsServer.on('stream', (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        apnsReceived.push({
          path: String(headers[':path'] ?? ''),
          headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        stream.respond({ ':status': apnsNextStatus, 'content-type': 'application/json' });
        stream.end(apnsNextStatus === 410 ? JSON.stringify({ reason: 'Unregistered' }) : '');
      });
    });
    await new Promise<void>((resolve) => apnsServer!.listen(0, '127.0.0.1', resolve));
    const apnsEndpoint = `http://127.0.0.1:${(apnsServer.address() as AddressInfo).port}`;

    const fcmReceived: { url: string; body: string }[] = [];
    let fcmUnregistered = false;
    fcmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/token') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'tok-fcm', expires_in: 3600 }));
          return;
        }
        fcmReceived.push({ url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
        if (fcmUnregistered) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                code: 404,
                status: 'NOT_FOUND',
                details: [{ errorCode: 'UNREGISTERED' }],
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: 'projects/wt-test/messages/1' }));
      });
    });
    await new Promise<void>((resolve) => fcmServer!.listen(0, '127.0.0.1', resolve));
    const fcmBase = `http://127.0.0.1:${(fcmServer.address() as AddressInfo).port}`;

    const ecKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    const c = await startService({
      mode: 'live',
      apns: {
        teamId: 'TEAM123456',
        keyId: 'KEY1234567',
        privateKeyPem: ecKey,
        defaultBundleId: 'app.wisetalk.mobile',
        endpoint: apnsEndpoint,
      },
      fcm: {
        projectId: 'wt-test',
        clientEmail: 'fcm@wt-test.iam.gserviceaccount.com',
        privateKeyPem: rsaKey,
        tokenUri: `${fcmBase}/token`,
        endpoint: fcmBase,
      },
    });

    const deviceId = randomUUID();
    const accountId = randomUUID();

    await callUnary((cb) =>
      c.registerPushToken(
        {
          deviceId,
          accountId,
          platform: PushPlatform.PUSH_PLATFORM_IOS,
          tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
          token: 'apns-voip-tok-1',
          bundleId: 'app.wisetalk.mobile',
        },
        md(),
        cb,
      ),
    );
    await callUnary((cb) =>
      c.registerPushToken(
        {
          deviceId,
          accountId,
          platform: PushPlatform.PUSH_PLATFORM_ANDROID,
          tokenKind: PushTokenKind.PUSH_TOKEN_KIND_FCM,
          token: 'fcm-tok-1',
          bundleId: '',
        },
        md(),
        cb,
      ),
    );

    // Send INVITE
    const inviteRes = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_INVITE,
          callId: 'call-101',
          conversationId: 'conv-202',
          callType: VoipCallType.VOIP_CALL_TYPE_VIDEO,
          roomName: 'wt-call-call-101',
          livekitUrl: 'wss://lk.example.test',
          livekitToken: 'ring-jwt',
          mlsEpoch: 4,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(inviteRes).toEqual({ deliveredCount: 2, prunedCount: 0 });
    expect(apnsReceived).toHaveLength(1);
    expect(apnsReceived[0]!.headers['apns-push-type']).toBe('voip');
    expect(apnsReceived[0]!.headers['apns-topic']).toBe('app.wisetalk.mobile.voip');
    expect(JSON.parse(apnsReceived[0]!.body)).toMatchObject({
      incomingCall: { serverCallId: 'call-101', hasVideo: true, metadata: { conversationId: 'conv-202', mlsEpoch: 4 } },
    });

    expect(fcmReceived).toHaveLength(1);
    const fcmMsg = JSON.parse(fcmReceived[0]!.body).message;
    expect(fcmMsg.android.priority).toBe('HIGH');
    expect(fcmMsg.notification).toBeUndefined();
    expect(fcmMsg.data.messageType).toBe('incomingCall');
    expect(JSON.parse(fcmMsg.data.incomingCall)).toMatchObject({ serverCallId: 'call-101', hasVideo: true });

    // ListCapturedPushes is disabled in live mode
    expect(
      await failure(callUnary((cb) => c.listCapturedPushes({ deviceId }, md(), cb))),
    ).toMatchObject({ code: grpc.status.FAILED_PRECONDITION, details: 'CAPTURE_DISABLED' });

    // Now simulate FCM UNREGISTERED on CANCEL. Apple gets no cancel: an iPhone must show a call for
    // every call push, so this one would ring as "Invalid Call".
    fcmUnregistered = true;
    const cancelRes = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_CANCEL,
          callId: 'call-101',
          conversationId: 'conv-202',
          callType: VoipCallType.VOIP_CALL_TYPE_VIDEO,
          roomName: '',
          livekitUrl: '',
          livekitToken: '',
          mlsEpoch: 0,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(cancelRes).toEqual({ deliveredCount: 0, prunedCount: 1 });
    expect(apnsReceived).toHaveLength(1);

    // An INVITE refused with APNs 410 removes the Apple token too.
    apnsNextStatus = 410;
    const secondInvite = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_INVITE,
          callId: 'call-102',
          conversationId: 'conv-202',
          callType: VoipCallType.VOIP_CALL_TYPE_AUDIO,
          roomName: 'wt-call-call-102',
          livekitUrl: 'wss://lk.example.test',
          livekitToken: 'ring-jwt',
          mlsEpoch: 4,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(secondInvite).toEqual({ deliveredCount: 0, prunedCount: 1 });

    // Verify stale rows were deleted from notifications.push_tokens
    const remaining = await pg.admin.query('SELECT count(*)::int AS cnt FROM notifications.push_tokens WHERE device_id = $1', [deviceId]);
    expect(remaining.rows[0].cnt).toBe(0);
  });

  it('captures INVITE and CANCEL payloads in capture mode and returns them via ListCapturedPushes', async () => {
    const c = await startService({ mode: 'capture' });
    const deviceId = randomUUID();
    const accountId = randomUUID();

    await callUnary((cb) =>
      c.registerPushToken(
        {
          deviceId,
          accountId,
          platform: PushPlatform.PUSH_PLATFORM_IOS,
          tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
          token: 'capture-apns-tok',
          bundleId: 'app.wisetalk.mobile',
        },
        md(),
        cb,
      ),
    );

    const inviteRes = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_INVITE,
          callId: 'call-cap-1',
          conversationId: 'conv-cap-1',
          callType: VoipCallType.VOIP_CALL_TYPE_AUDIO,
          roomName: 'wt-call-call-cap-1',
          livekitUrl: 'wss://lk.example.test',
          livekitToken: 'ring-jwt-cap',
          mlsEpoch: 2,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(inviteRes).toEqual({ deliveredCount: 1, prunedCount: 0 });

    const cancelRes = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_CANCEL,
          callId: 'call-cap-1',
          conversationId: 'conv-cap-1',
          callType: VoipCallType.VOIP_CALL_TYPE_AUDIO,
          roomName: '',
          livekitUrl: '',
          livekitToken: '',
          mlsEpoch: 0,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(cancelRes).toEqual({ deliveredCount: 1, prunedCount: 0 });

    const listed = await callUnary((cb) => c.listCapturedPushes({ deviceId }, md(), cb));
    expect(listed.pushes).toHaveLength(2);
    expect(listed.pushes[0]!.tokenKind).toBe(PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP);
    expect(JSON.parse(listed.pushes[0]!.payloadJson)).toEqual({
      type: 'callInvite',
      callId: 'call-cap-1',
      conversationId: 'conv-cap-1',
      callType: 'audio',
      roomName: 'wt-call-call-cap-1',
      livekitUrl: 'wss://lk.example.test',
      livekitToken: 'ring-jwt-cap',
      mlsEpoch: 2,
      expiresAtMs: 1_790_000_060_000,
    });
    expect(JSON.parse(listed.pushes[1]!.payloadJson)).toEqual({
      type: 'callEnded',
      callId: 'call-cap-1',
      conversationId: 'conv-cap-1',
      callType: 'audio',
      mlsEpoch: 0,
      expiresAtMs: 1_790_000_060_000,
    });

    // Unregistering stops further deliveries
    await callUnary((cb) =>
      c.unregisterPushToken(
        { deviceId, tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP },
        md(),
        cb,
      ),
    );
    const afterUnreg = await callUnary((cb) =>
      c.sendVoipPush(
        {
          deviceId,
          kind: VoipPushKind.VOIP_PUSH_KIND_CANCEL,
          callId: 'call-cap-2',
          conversationId: 'conv-cap-1',
          callType: VoipCallType.VOIP_CALL_TYPE_AUDIO,
          roomName: '',
          livekitUrl: '',
          livekitToken: '',
          mlsEpoch: 0,
          expiresAtMs: 1_790_000_060_000,
        },
        md(),
        cb,
      ),
    );
    expect(afterUnreg).toEqual({ deliveredCount: 0, prunedCount: 0 });
  });

  it('captures zero-plaintext SendGroupCallAlertPush for APNS_ALERT and FCM tokens (ignoring APNS_VOIP)', async () => {
    const c = await startService({ mode: 'capture' });
    const deviceId = randomUUID();
    const accountId = randomUUID();

    await callUnary((cb) =>
      c.registerPushToken(
        {
          deviceId,
          accountId,
          platform: PushPlatform.PUSH_PLATFORM_IOS,
          tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_VOIP,
          token: 'voip-tok-ignored',
          bundleId: 'app.wisetalk.mobile',
        },
        md(),
        cb,
      ),
    );
    await callUnary((cb) =>
      c.registerPushToken(
        {
          deviceId,
          accountId,
          platform: PushPlatform.PUSH_PLATFORM_IOS,
          tokenKind: PushTokenKind.PUSH_TOKEN_KIND_APNS_ALERT,
          token: 'alert-tok-1',
          bundleId: 'app.wisetalk.mobile',
        },
        md(),
        cb,
      ),
    );

    const res = await callUnary((cb) =>
      c.sendGroupCallAlertPush(
        {
          deviceId,
          callId: 'gcall-cap-1',
          conversationId: 'group-cap-1',
          callType: VoipCallType.VOIP_CALL_TYPE_VIDEO,
          startedAtMs: 1_790_000_000_000,
        },
        md(),
        cb,
      ),
    );
    expect(res).toEqual({ deliveredCount: 1, prunedCount: 0 });

    const listed = await callUnary((cb) => c.listCapturedPushes({ deviceId }, md(), cb));
    expect(listed.pushes).toHaveLength(1);
    expect(listed.pushes[0]!.tokenKind).toBe(PushTokenKind.PUSH_TOKEN_KIND_APNS_ALERT);
    expect(JSON.parse(listed.pushes[0]!.payloadJson)).toEqual({
      type: 'groupCallStarted',
      callId: 'gcall-cap-1',
      conversationId: 'group-cap-1',
      callType: 'video',
      startedAtMs: 1_790_000_000_000,
    });
  });
});
