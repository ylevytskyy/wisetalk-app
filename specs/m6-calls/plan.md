---
status: done
type: build
blocked-by: [none]
size: "18–26 d (7 slices counted, owner calendar days including review; estimates, not measured)"
---

# M6 — 1:1 Calls + VoIP Push: build plan

Spec: `specs/m6-calls/spec.md`. Task file: `specs/m6-calls/task.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0004`, `0006`, `0008`, `0011`, `0012`. Diff base `origin/main`.

## Goal

End-to-end encrypted 1:1 voice and video Calls with VoIP push signaling across iOS, Android, and web: MLS exporter → HKDF call media keys in `wt-crypto-core`, `svc-calls` (gRPC `4207`) + `svc-notifications` (gRPC `4208`), `realtime` call signaling frames, `libs/client/calls` (LiveKit E2EE with strict encrypted-track gate + `expo-callkit-telecom` + `expo-task-manager` cancel bridge), `libs/features/calls` + `ChatScreen` call buttons & E2EE call-event timeline rows, verified by a real-LiveKit 2-user + unauthorized 3rd-user Playwright gate (`mobile:calls-e2e`).

### Global constraints (verbatim from the spec)

- Push & verification scope: full `svc-notifications` (APNs PushKit HTTP/2 `.p8` JWT + FCM HTTP v1 high-priority data push + `capture` provider) and native `expo-callkit-telecom` + `expo-task-manager` wiring; CI gates on real-LiveKit 2-user E2EE web Playwright + backend/crypto integration tests; native killed-state verified locally.
- Zero-plaintext push (ADR 0012): VoIP push payload carries only opaque IDs (`callId`, `conversationId`, `callType`, `roomName`, `livekitUrl`, `livekitToken`, `mlsEpoch`, `expiresAtMs`) — never caller name or phone number; killed-state CallKit/Core-Telecom shows generic `"WiseTalk Call"` until JS boots on Answer.
- 1:1 Call feature set: voice & video calls, incoming ring/accept/decline, caller cancel-while-ringing, 45-second ring timeout → missed call, busy guard (`409 CALLEE_BUSY` / `CALLER_BUSY`), mute/unmute, speaker/audio route toggle, camera toggle & flip, mid-call audio↔video upgrade, hang-up, and E2EE call-event entries (`kind: 'call_event'`) in chat timeline.
- Media E2EE: OpenMLS `export_secret("wisetalk-call", &[], 32)` → HKDF-SHA256 info `"wisetalk-call-v1" || epoch_u32_be` → 64-char lowercase hex string (PBKDF2 on both web and RN LiveKit SDKs); reject any track with `publication.isEncrypted === false` or participant without E2EE (`E2EE_REQUIRED`).
- UI text Ukrainian & English; server errors are codes; no raw token literals; `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`); `pnpm license:check` and `cargo deny check licenses` pass.

## Context digest

Inspected directly on `main` (`17b5bd0`, 2026-11-25):
- Ports: `edge` HTTP `3105`, `svc-identity` gRPC `4201`, `svc-keys` `4202`, `svc-contacts` `4203`, `svc-messaging` `4204`, `realtime` WS/HTTP `4205`, `svc-media` `4206`. New `svc-calls` takes gRPC **`4207`** and `svc-notifications` takes gRPC **`4208`** (outside Compose `4100–4119`).
- LiveKit runs in `infra/docker-compose.yml` (`livekit/livekit-server:v1.13.7`, ports `127.0.0.1:4105:7880` and `127.0.0.1:4109:7881`).
- `libs/ui/components/src/{CallControls,IncomingCallScreen,ParticipantTile}.tsx` already exist from M2 with unit tests and Storybook visual snapshots.
- `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` has 7 RPCs including `CheckMembership`; adding `ListConversationMembers` is non-breaking.
- `libs/client/realtime/src/protocol.ts` defines typed `ClientFrame` / `ServerFrame` unions and `parseServerFrame()`.
- `libs/client/store/src/message-store.ts` defines `StoredMessage` with optional `media?: StoredMediaAttachment`; adding optional `callEvent?: StoredCallEvent` follows the exact M5 migration pattern.
- `docs/versions.md` already pins LiveKit and VoIP packages (`@livekit/react-native` 3.0.0, `@livekit/react-native-webrtc` 144.2.0, `livekit-client` 2.22.3, `livekit-server-sdk` 2.19.1, `expo-callkit-telecom` 0.5.0, `expo-notifications` 57.0.21, `expo-task-manager` 57.0.21).

## Testing seam & tiers

- **Primary acceptance seam:** Two-browser-context (+ unauthorized 3rd user) Playwright e2e (`apps/mobile/e2e/calls.spec.ts`, target `mobile:calls-e2e`) driving the built web export against real `edge`, `realtime`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications` (`PUSH_PROVIDER=capture`) + Testcontainers Postgres, Valkey, Redpanda, SeaweedFS, and LiveKit (`livekit/livekit-server:v1.13.7`), using Chromium fake media streams.
- **Service integration seam:** Testcontainers Postgres + Valkey + Redpanda + LiveKit specs for `svc-calls`, `svc-notifications`, `svc-messaging`, `realtime`, and `edge`, gated in CI `integration`.
- **Device tiers (`AGENTS.md`):** Web Playwright + backend/crypto integration gate in CI; native iOS simulator / Android arm64 emulator + physical device killed-state CallKit/Core-Telecom proof captured locally (non-gating in CI, matching M3–M5 policy).

## Slices

Branches: `../wisetalk-wt/m6-<slice>` on `m6/<slice>` off integration branch `m6/calls`.

Waves (disjoint write sets per wave):
`(S1, S2) → (S1b, S3) → S4 → S5 → S6`

---

- **Slice S1: MLS call-key exporter in `wt-crypto-core` + web WASM (`libs/client/crypto`).** Blocked by: None.
  - **User stories:** #1, #5.
  - **Write set:** `libs/client/crypto/core/src/{lib.rs,call.rs}`, `libs/client/crypto/core/wasm/src/lib.rs`, `libs/client/crypto/src/{crypto-types.ts,crypto.ts,crypto.web.ts,call.spec.ts}`, `libs/client/crypto/fixtures/call-key-vectors.json`.
  - **Interfaces:**
    - Consumes: OpenMLS `MlsGroup::export_secret`, `hkdf::Hkdf<Sha256>`, `zeroize`.
    - Produces:
      - `CALL_EXPORTER_LABEL = "wisetalk-call"`, `CALL_HKDF_INFO_PREFIX = "wisetalk-call-v1"`
      - `CallKeyMaterial = { epoch: number; keyBytes: Uint8Array; keyHex: string }`
      - `exportCallKey(groupId: Uint8Array): Promise<CallKeyMaterial>` (reads current group epoch + `export_secret("wisetalk-call", &[], 32)`, runs HKDF-SHA256 with info `"wisetalk-call-v1" || epoch_u32_be`, returns 32-byte key + 64-char lowercase hex; throws `UnknownGroupError` if group missing)
      - `deriveCallKeyFromSecret(exporterSecret: Uint8Array, epoch: number): Promise<CallKeyMaterial>` (deterministic HKDF helper locked by `call-key-vectors.json`).
  - **Fact owners:** `wt-crypto-core` is the sole owner of call-key derivation; no JS re-implementation of the HKDF/exporter math.
  - **Inventory rows:** `libs/client/crypto/src/{crypto.ts,crypto-types.ts,crypto.web.ts}` (preserved exports + additive call-key exports).
  - **Observable failure:** Two peers in the same MLS group/epoch deriving mismatched LiveKit E2EE keys (causing silent black video / garbled audio) or passing raw `Uint8Array` instead of hex string (causing web vs RN PBKDF2/HKDF mismatch).
  - **Acceptance:**
    - Given Alice and Bob in the same 1:1 MLS group at epoch `E`, When both call `exportCallKey(groupId)`, Then both obtain identical 32-byte `keyBytes` and 64-char lowercase `keyHex` matching `call-key-vectors.json`.
    - Given a different MLS group or a different epoch `E+1`, When deriving a call key, Then the output differs from epoch `E`.
    - Given an unknown `groupId`, When calling `exportCallKey`, Then it rejects with `UnknownGroupError`.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/core/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto && cargo deny check licenses`
  - **Device tier:** Rust unit + web WASM (CI).

- **Slice S1b: Native uniffi bindings for call-key exporter (`libs/client/crypto`).** Blocked by: S1.
  - **User stories:** #1, #5.
  - **Write set:** `libs/client/crypto/module/rust/src/lib.rs`, `libs/client/crypto/module/rust/src/surface.rs`, `libs/client/crypto/src/{crypto.native.ts,crypto.native.spec.ts}`.
  - **Interfaces:**
    - Consumes: `wt-crypto-core` `export_call_key` and `derive_call_key_from_secret`.
    - Produces: native `exportCallKey` and `deriveCallKeyFromSecret` matching `crypto.ts` and `call-key-vectors.json`.
  - **Fact owners:** Same single `wt-crypto-core` derivation.
  - **Inventory rows:** `libs/client/crypto/src/crypto.native.ts`.
  - **Observable failure:** Native iOS/Android client deriving a different call key from web or crashing across the uniffi `strictByteArrays = true` (`Uint8Array`) boundary.
  - **Acceptance:**
    - Given `call-key-vectors.json`, When exercised through the native uniffi Rust surface and `crypto.native.spec.ts`, Then outputs match byte-for-byte with web WASM.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/module/rust/Cargo.toml && pnpm nx run-many -t lint test -p client-crypto`
  - **Device tier:** Native Rust uniffi surface + Jest (CI).

- **Slice S2: `svc-notifications` (gRPC `4208`) + `edge` `/v1/devices/me/push-tokens` + CORS `DELETE` + APNs PushKit / FCM HTTP v1 / Capture providers.** Blocked by: None.
  - **User stories:** #2, #4.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/notifications/v1/notifications.proto`, `libs/contracts/proto/src/**`, `apps/svc-notifications/**` (generated via `@wisetalk/tools:service svc-notifications --grpcPort 4208`; includes `src/provision.ts`, Drizzle `migrations/`, schema `notifications` / role `svc_notifications`, `build-app.mjs ... --copy migrations`), `apps/edge/src/notifications/{notifications.client.ts,push-tokens.controller.ts,push-tokens.controller.spec.ts}`, `apps/edge/src/{cors.ts,cors.spec.ts,edge.module.ts,echo.client.ts,main.ts}`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: `server-grpc` internal auth, `server-kernel` (`ClosingPool`, OTel), `edge` `AuthGuard`, Node built-in `http2` (APNs) + `fetch` (FCM HTTP v1) + `node:crypto` ES256/RS256 JWT signing (zero extra runtime push SDK deps needed!).
    - Produces:
      - `NotificationsService` gRPC: `RegisterPushToken`, `UnregisterPushToken`, `SendVoipPush`, `ListCapturedPushes` (enabled only when `PUSH_PROVIDER=capture`).
      - `edge` CORS allows `DELETE` (`GET, POST, PUT, DELETE, OPTIONS`).
      - `edge` REST:
        - `PUT /v1/devices/me/push-tokens` (`{ platform: 'ios' | 'android' | 'web', tokenKind: 'apns_voip' | 'apns_alert' | 'fcm', token, bundleId? }`) → `204`
        - `DELETE /v1/devices/me/push-tokens/:tokenKind` → `204`
      - Zero-plaintext VoIP push payload schema: `{ type: 'callInvite' | 'callEnded', callId, conversationId, callType, roomName?, livekitUrl?, livekitToken?, mlsEpoch?, expiresAtMs }` (`livekitToken` TTL `<= 60 s` ring window) — explicitly rejects/strips any caller name or phone fields.
  - **Fact owners:** `svc-notifications` (`notifications.push_tokens`) is the sole owner of per-Device push tokens and delivery dispatch.
  - **Inventory rows:** `apps/edge/src/{cors.ts,edge.module.ts,echo.client.ts,main.ts}`, `.github/workflows/ci.yml`.
  - **Observable failure:** Killed-state device never receives a VoIP push, stale/revoked tokens cause repeated failures, browser `DELETE /v1/devices/me/push-tokens/:tokenKind` fails CORS preflight, or caller phone/name leaks into push relay payloads.
  - **Acceptance:**
    - Given a signed-in Device registering `apns_voip` and `fcm` tokens via `edge`, When `SendVoipPush(INVITE)` and `SendVoipPush(CANCEL)` are invoked against local mock APNs HTTP/2 and FCM HTTP v1 servers, Then exact APNs (`apns-push-type: voip`, `apns-topic: <bundleId>.voip`, valid ES256 JWT) and FCM (`android.priority: HIGH`, data-only) requests are sent with zero plaintext name/phone fields.
    - Given APNs returns `410 Unregistered` or FCM returns `UNREGISTERED`, When `SendVoipPush` runs, Then the stale token row is deleted from `notifications.push_tokens`.
    - Given `PUSH_PROVIDER=capture`, When `SendVoipPush` runs, Then `ListCapturedPushes(deviceId)` returns the exact delivered invite/cancel payloads; CORS preflight for `DELETE` returns `204` with `DELETE` in `Access-Control-Allow-Methods`.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-notifications edge`
  - **Device tier:** Node + Testcontainers Postgres + mock HTTP/2 APNs & HTTP FCM servers (CI).

- **Slice S3: `svc-calls` (gRPC `4207`) + `svc-messaging.ListConversationMembers` + `edge` `/v1/calls/*` + `realtime` call signaling.** Blocked by: S2.
  - **User stories:** #1, #2, #3, #5.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto`, `libs/contracts/proto/proto/wisetalk/calls/v1/calls.proto`, `libs/contracts/proto/src/**`, `apps/svc-messaging/src/{conversations/conversations.service.ts,messaging.grpc.ts,messaging.service.spec.ts,messaging.grpc.spec.ts}`, `apps/svc-calls/**` (generated via `@wisetalk/tools:service svc-calls --grpcPort 4207`; includes `src/provision.ts`, Drizzle `migrations/`, schema `calls` / role `svc_calls`, `build-app.mjs ... --copy migrations`), `apps/realtime/src/{calls/,ws/,realtime.module.ts,realtime.integration.spec.ts}`, `libs/client/realtime/src/{protocol.ts,client.ts,client.spec.ts}`, `apps/edge/src/calls/{calls.client.ts,calls.controller.ts,calls.controller.spec.ts}`, `apps/edge/src/{edge.module.ts,echo.client.ts,main.ts}`, `package.json`, `pnpm-lock.yaml`, `.github/workflows/ci.yml`.
  - **Interfaces:**
    - Consumes: `svc-messaging.ListConversationMembers`, `svc-notifications.SendVoipPush`, `livekit-server-sdk` (`AccessToken`, `RoomServiceClient`), Valkey (`call:<deviceId>` pub/sub + per-Account `call:busy:<accountId>` lock keys with bounded TTLs), `ClosingPool`.
    - Produces:
      - `MessagingService.ListConversationMembers(conversationId, requesterDeviceId) → { members: ConversationMember[] }` (`403 NOT_A_MEMBER` if requester not in conversation).
      - `CallsService` gRPC: `StartCall`, `MarkRinging`, `AcceptCall`, `DeclineCall`, `CancelCall`, `EndCall`, `HeartbeatCall`, `GetCall`.
      - **Authorization & concurrency invariants:**
        - Minimal LiveKit grants (`room: wt-call-<callId>`, `roomJoin: true`, `roomCreate: false`, `canPublish: true`, `canSubscribe: true`). VoIP push token TTL `<= 60 s` (ring window); `AcceptCall` mints a fresh active-call token (`3600 s`).
        - Role guards: only caller may `CancelCall`; only a callee device may `MarkRinging`/`AcceptCall`/`DeclineCall`; only caller or accepted callee may `EndCall`/`HeartbeatCall`; only caller or callee may `GetCall` (else `403 FORBIDDEN`).
        - Atomic transitions: `UPDATE calls.calls SET ... WHERE call_id = $1 AND state = 'RINGING' RETURNING *` (and `state = 'ACTIVE'` for `EndCall`).
        - Per-Account busy lock in Valkey (`call:busy:<accountId>`): TTL `CALL_RING_TIMEOUT_MS + 15_000` while ringing, `120_000 ms` while active (renewed by `HeartbeatCall` every 30 s so crashed clients auto-release instead of wedging the Account).
        - DB-backed ring-timeout sweeper (`SELECT ... FROM calls.calls WHERE state = 'RINGING' AND expires_at <= now() FOR UPDATE SKIP LOCKED`) with configurable `CALL_RING_TIMEOUT_MS` (default `45000`) and `CALL_SWEEP_INTERVAL_MS` (default `2000`).
        - Room eviction: `CancelCall`, `DeclineCall`, `EndCall`, and ring-timeout sweeper invoke `RoomServiceClient.deleteRoom(roomName)` (best-effort) so ended/cancelled rooms cannot be rejoined.
      - `edge` REST (all JSON `POST` routes accept `{}` when bodyless):
        - `POST /v1/calls` (`{ conversationId, callType: 'audio' | 'video', mlsEpoch }`) → `{ callId, roomName, livekitUrl, livekitToken, expiresAtMs, state }` (`403 NOT_A_MEMBER`, `409 CALLEE_BUSY`, `409 CALLER_BUSY`)
        - `POST /v1/calls/:callId/ringing` (`{}`) → `204`
        - `POST /v1/calls/:callId/accept` (`{}`) → `{ callId, roomName, livekitUrl, livekitToken, mlsEpoch }`
        - `POST /v1/calls/:callId/decline` (`{}`) → `204`
        - `POST /v1/calls/:callId/cancel` (`{}`) → `204`
        - `POST /v1/calls/:callId/end` (`{}`, or `{ "cause": "e2ee_required" }` when hanging up on an E2EE violation; any other `cause` → `400 INVALID_REQUEST`) → `204`
        - `POST /v1/calls/:callId/heartbeat` (`{}`) → `204`
        - `GET /v1/calls/:callId` → `{ callId, conversationId, callType, state, endReason?, mlsEpoch, startedAtMs, answeredAtMs?, endedAtMs? }`
      - `realtime` WS frames (stateless Valkey `call:<deviceId>` → WS forwarding; zero extra gRPC client in `realtime`):
        - Server → Client: `call.invite`, `call.ringing`, `call.accepted`, `call.ended` (with `reason: 'completed' | 'declined' | 'cancelled' | 'missed'`, plus optional `cause: 'e2ee_required'` forwarded from `EndCall`)
      - `RealtimeClient` (`libs/client/realtime`): adds additive `addCallListener(fn): () => void` so `ChatEngine` and `CallEngine` share one authenticated WS connection without clobbering `setHandlers(...)`.
  - **Fact owners:** `svc-calls` (`calls.calls` + Valkey `call:busy:<accountId>`) is the sole server authority for call state, busy checks, and LiveKit room token minting.
  - **Inventory rows:** `messaging.proto`, `apps/svc-messaging`, `apps/realtime`, `libs/client/realtime`, `apps/edge`.
  - **Observable failure:** Non-member starting or ending a call, second call interrupting an active call, crashed client wedging an Account permanently busy, cancelled call continuing to ring or leaving a rejoinable LiveKit room, or 45-second unanswered call staying stuck in `RINGING`.
  - **Acceptance:**
    - Given Alice and Bob in a Conversation and Charlie outside it, When Charlie calls `POST /v1/calls` or `POST /v1/calls/:id/end`, Then `edge` returns `403 NOT_A_MEMBER` / `403 FORBIDDEN`; when Alice calls `POST /v1/calls`, Then Alice receives a minimal-grant LiveKit JWT, Bob receives `call.invite` on `realtime` WS and a captured VoIP `INVITE` push (token TTL `<= 60 s`), `MarkRinging` notifies Alice, and `AcceptCall` atomically transitions to `ACTIVE`, mints a fresh token, and notifies Alice via `call.accepted`.
    - Given an active or ringing call for Bob, When another call targets Bob, Then `svc-calls` returns `409 CALLEE_BUSY`; when the active lock TTL expires without heartbeat, the lock clears cleanly.
    - Given a ringing call with `CALL_RING_TIMEOUT_MS=1500`, When Alice cancels OR the DB sweeper runs after expiry, Then state becomes `ENDED` (`CANCELLED`/`MISSED`), LiveKit room deletion is requested, Bob receives `call.ended` over WS and VoIP `CANCEL` push, and `GetCall` reflects `ENDED`.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging svc-calls realtime client-realtime edge && pnpm license:check`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda, LiveKit (CI).

- **Slice S4: Client Call SDK (`libs/client/calls`) + `libs/client/api` Call/Push Clients + `libs/client/store` `StoredCallEvent`.** Blocked by: S1, S3.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `libs/client/api/src/{calls.ts,calls.spec.ts,push-tokens.ts,push-tokens.spec.ts,index.ts}`, `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts,message-store.native.spec.ts,message-store.web.spec.ts}`, `libs/client/calls/**` (new Nx lib `@wisetalk/client-calls`, tags `type:data,scope:client`: `call-engine.ts`, `call-engine.spec.ts`, `livekit-adapter.ts`, `livekit-adapter.web.ts`, `livekit-adapter.native.ts`, `livekit-adapter.spec.ts`, `voip-bridge.ts`, `voip-bridge.web.ts`, `voip-bridge.native.ts`, `voip-bridge.native.spec.ts`, `index.ts`), `tsconfig.base.json`, `package.json`, `pnpm-lock.yaml`.
  - **Interfaces:**
    - Consumes: `client-crypto` (`exportCallKey`), `client-api` (`CallsApi`, `PushTokensApi`), `client-realtime` (`call.*` frames), `livekit-client` (web), `@livekit/react-native` (native), `expo-callkit-telecom` + `expo-task-manager` (native).
    - Produces:
      - `StoredCallEvent` optional field on `StoredMessage` (`callId`, `callType: 'audio' | 'video'`, `outcome: 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy'`, `durationMs?`) + SQLCipher `call_event_json` migration + `callId`-keyed deduplication.
      - `CallsApi` (`startCall`, `markRinging`, `acceptCall`, `declineCall`, `cancelCall`, `endCall`, `heartbeatCall`, `getCall`) and `PushTokensApi` (`registerPushToken`, `unregisterPushToken`).
      - `CallEngine`: state machine (`idle | outgoing_ringing | incoming_ringing | connecting | active | ended`), actions (`startCall`, `acceptCall`, `declineCall`, `cancelCall`, `endCall`, `toggleMute`, `toggleSpeaker`, `toggleCamera`, `flipCamera`, `upgradeToVideo`), active-call `heartbeatCall` every 30 s, **MLS epoch check** (`localKey.epoch !== invite.mlsEpoch` → single `syncMailbox()` retry if behind, else fail fast with `EPOCH_MISMATCH`), strict E2EE gate (`E2EE_REQUIRED` on any unencrypted remote track), `stageCallKey` / `switchCallKey` seam (web `ExternalE2EEKeyProvider` subclass calling protected `onSetEncryptionKey(material, undefined, index)` + RN `frameCryptors` wrapper + RN late-join resubscribe/keyframe helper per M0 SB §4), and caller-authoritative `onCallEvent` callback for emitting E2EE `call_event` messages into `ChatEngine`.
      - `voip-bridge.native.ts`: module-load `expo-callkit-telecom` listener registration, `fulfillIncomingCallConnected(event.requestId)`, `registerGlobals({ autoConfigureAudioSession: false })` + `audioSessionDidActivate`, `expo-task-manager` headless task for Android FCM `callEnded` cancel matching `callId`, iOS `getCall` cancel check on background wake, iOS first-foreground network permission priming (M0 SC §5.11), and Android 13+ pre-call `POST_NOTIFICATIONS` + `RECORD_AUDIO` permission request (M0 SC §5.6).
  - **Fact owners:** `CallEngine` is the sole client owner of active call state (`phase`, `muted`, `cameraOff`, `speakerOn`, `facing`, `remoteParticipants`, `errorCode`).
  - **Inventory rows:** `libs/client/api/src/index.ts`, `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts}`.
  - **Observable failure:** Unencrypted LiveKit track silently rendered to user, decline misreported as hang-up on iOS, CallKit audio session failing to activate mic, or M4/M5 SQLCipher DB failing to migrate `call_event_json`.
  - **Acceptance:**
    - Given a remote LiveKit track with `publication.isEncrypted === false` (or participant without E2EE), When `LiveKitAdapter` receives `TrackSubscribed`, Then it rejects the track, disconnects with `E2EE_REQUIRED`, and never exposes the track to UI.
    - Given `CallEngine` receiving `call.invite` → `acceptCall` → `toggleMute` → `upgradeToVideo` → `endCall`, Then transitions follow the exact state machine and emit one `completed` `StoredCallEvent` with positive `durationMs`.
    - Given `voip-bridge.native.ts` receiving a queued `answered` event with `requestId` and an Android headless `callEnded` payload, Then `fulfillIncomingCallConnected(requestId)` is invoked with `requestId` (not `callId`) and `reportCallEnded` fires only when `callId` matches.
    - Given an existing M5 SQLCipher DB, When opened by `MessageStore`, Then `call_event_json` migrates cleanly and `StoredCallEvent` round-trips without affecting existing text/media messages.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api client-store client-calls && pnpm license:check`
  - **Device tier:** Node/jsdom unit + SQLCipher harness + mocked LiveKit/CallKit native bridges (CI).

- **Slice S5: Call UI (`libs/ui/components`, `libs/features/calls`, `libs/features/chat`, `apps/mobile`, i18n, Expo config).** Blocked by: S4.
  - **User stories:** #1, #2, #3, #4.
  - **Write set:** `libs/ui/components/src/{CallControls.tsx,CallControls.test.tsx,IncomingCallScreen.tsx,IncomingCallScreen.test.tsx,ParticipantTile.tsx,ParticipantTile.test.tsx}`, `apps/ui-kit/**` (stories + light/dark snapshots), `libs/features/calls/**` (new Nx lib `@wisetalk/features-calls`, tags `type:feature,scope:client`: `CallProvider`, `ActiveCallScreen`, `IncomingCallOverlay`, `CallEventBubble`, `i18n/{en,uk}.ts`, unit tests), `libs/features/chat/src/{engine.ts,engine.spec.ts,ui/ChatScreen.tsx,ui/ChatScreen.test.tsx,i18n/{en,uk}.ts}`, `apps/mobile/{package.json,app.json,project.json,scripts/copy-livekit-worker.mjs,src/config/chat.ts,src/config/calls.ts,src/app/(app)/_layout.tsx}`, `.gitignore` (Firebase `google-services.json` / `GoogleService-Info.plist`), `tsconfig.base.json`.
  - **Interfaces:**
    - Consumes: `CallEngine` (`@wisetalk/client-calls`), `ChatEngine` (`@wisetalk/features-chat`), shared `RealtimeClient` lifted in `apps/mobile/src/config/chat.ts`, `@wisetalk/ui-components`, `@wisetalk/ui-primitives`.
    - Produces:
      - Backwards-compatible extensions on `CallControls` (optional `speakerOn`/`onToggleSpeaker`, `onFlipCamera`, optional localized labels defaulting to existing English strings so M2 snapshots remain intact), `IncomingCallScreen` (optional `callTypeLabel`, optional localized labels), `ParticipantTile` (optional generic `videoSlot?: ReactNode` prop — zero direct `react-native` imports or raw style literals, honoring `eslint.config.mjs`).
      - `CallProvider` + `IncomingCallOverlay` + `ActiveCallScreen` mounted in `apps/mobile/src/app/(app)/_layout.tsx` (so incoming calls ring over any screen), sharing `ChatEngine`'s `RealtimeClient` via `addCallListener`.
      - Audio & video call action buttons in `ChatScreen` header (`testID="chat-call-audio"`, `testID="chat-call-video"`).
      - E2EE `call_event` MLS payload kind in `ChatEngine` (caller-emitted + `callId`-deduped) rendered as `CallEventBubble` in `ChatScreen` timeline.
      - Web E2EE worker copied from `node_modules/livekit-client/dist/livekit-client.e2ee.worker.mjs` by `apps/mobile/scripts/copy-livekit-worker.mjs` during web export (not hand-edited; gitignored/ESLint-ignored).
      - Native Expo plugins in `apps/mobile/app.json` (`@livekit/react-native-expo-plugin`, `@config-plugins/react-native-webrtc`, `expo-callkit-telecom`, `expo-notifications`, `expo-task-manager`) verified by `mobile:prebuild-check`.
      - Ukrainian + English i18n for all call states, buttons, errors (`busy`, `missed`, `declined`, `epoch_mismatch`, `e2ee_required`, `mic_permission`).
  - **Fact owners:** `CallProvider` reads solely from `CallEngine` snapshot; `ChatScreen` reads call-event timeline rows solely from `ChatEngine` / `MessageStore`.
  - **Inventory rows:** `libs/ui/components/src/{CallControls,IncomingCallScreen,ParticipantTile}.tsx`, `libs/features/chat/src/{engine.ts,ui/ChatScreen.tsx}`, `apps/mobile/{package.json,app.json,src/config/chat.ts,src/app/(app)/_layout.tsx}`.
  - **Observable failure:** Incoming call modal fails to appear when user is on Conversations list, `CallEngine` clobbers `ChatEngine`'s `RealtimeClient` handlers, duplicate `call_event` bubbles appear, hard-coded English strings appear in Ukrainian locale, or `mobile:prebuild-check` fails on native plugin config.
  - **Acceptance:**
    - Given a signed-in user on `ChatScreen`, When tapping audio or video call button, Then `ActiveCallScreen` opens in outgoing ringing state with localized Ukrainian/English labels and `CallControls`.
    - Given an incoming call event while on Conversations list or ChatScreen, Then `IncomingCallOverlay` renders over the active route with Accept and Decline buttons without disrupting `ChatEngine` WebSocket delivery.
    - Given a `call_event` MLS message (missed, declined, completed with duration), When received by `ChatEngine` (even if replayed/duplicated by `callId`), Then `ChatScreen` renders exactly one localized `CallEventBubble` row.
    - Given `ui-kit:snapshot` in light and dark mode and `mobile:prebuild-check`, Then all checks pass with zero token-lint errors.
  - **Verify:** `pnpm nx run-many -t lint test build -p ui-components features-calls features-chat mobile && pnpm nx run-many -t test coverage snapshot -p ui-kit && pnpm nx run mobile:prebuild-check`
  - **Device tier:** Jest/RNTL + Storybook Docker Playwright snapshots + Expo prebuild check (CI).

- **Slice S6: 2-User + Unauthorized 3rd-User Real-LiveKit E2EE Playwright Gate (`mobile:calls-e2e`) + CI Wiring + Security Review.** Blocked by: S1b, S5.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `apps/mobile/e2e/{calls-stack.ts,calls.config.ts,calls.global-setup.ts,calls.spec.ts}`, `apps/mobile/project.json` (adds `calls-e2e` target with `dependsOn` including `svc-calls:build` and `svc-notifications:build`), `.github/workflows/ci.yml` (adds `mobile:calls-e2e`, `.workspace/logs/calls-e2e/*.log` failure dump, and reviews `web-e2e` timeout/matrix), `specs/m6-calls/{task.md,plan.md,handoff.md}`, `AGENTS.md`.
  - **Interfaces:**
    - Consumes: built `apps/mobile` web export (with `livekit-client.e2ee.worker.mjs` served with `.mjs: 'application/javascript; charset=utf-8'` MIME type), all 9 services (`svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications` with `PUSH_PROVIDER=capture`, `realtime`, `edge`), 5 Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`, `livekit/livekit-server:v1.13.7` started with pinned matching host:container RTC TCP port + `--node-ip=127.0.0.1` + `rtc.use_external_ip=false`), Chromium fake media flags.
    - Produces: CI-gated `mobile:calls-e2e` target proving full call lifecycle, E2EE track enforcement, VoIP push capture + zero-plaintext verification, unauthorized 3rd-user `403` + wrong-key LiveKit isolation, and zero-leak sweep across DB + captured pushes + service logs.
  - **Fact owners:** Real end-to-end stack; zero mocked backend or mocked LiveKit server.
  - **Inventory rows:** `apps/mobile/project.json`, `.github/workflows/ci.yml`.
  - **Observable failure:** E2EE worker fails to load in Metro web export, LiveKit ICE fails in headless Chromium, unencrypted track accepted, or caller phone/name leaks into `calls.calls` / captured VoIP push / logs.
  - **Acceptance:**
    - Given Alice and Bob signed in across two Chromium contexts with fake media streams, When Alice starts a video call and Bob accepts, Then both reach `active` state with encrypted LiveKit tracks (`isEncrypted === true`), toggle mute/camera, hang up, and both see the E2EE `completed` call-event entry in their chat timeline.
    - Given Alice starts a call and cancels before Bob answers, Then Bob's incoming overlay dismisses and `svc-notifications` capture contains both `INVITE` and `CANCEL` pushes with zero plaintext name/phone.
    - Given Bob declines a call, Then Alice sees `declined`; given Bob is in an active call, Then a concurrent call attempt receives `409 CALLEE_BUSY`.
    - Given unauthorized Charlie, Then `POST /v1/calls` returns `403 NOT_A_MEMBER`, and a direct LiveKit client joining without the MLS key cannot decode encrypted media.
    - Given full regression suite (`mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, `mobile:calls-e2e`, `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, `security-review`), Then all pass with 0 open high findings.
  - **Verify:** `CI=true NX_DAEMON=false pnpm nx run mobile:calls-e2e --skip-nx-cache && pnpm license:check && cargo deny check licenses`
  - **Device tier:** Headless Chromium Playwright with fake media + real LiveKit Testcontainer (CI).

## Waves

- **Wave 1 (parallel, disjoint write sets):** `S1` (MLS call-key exporter Rust + WASM) + `S2` (`svc-notifications` + `edge` push tokens + APNs/FCM/Capture)
- **Wave 2 (parallel, disjoint write sets):** `S1b` (native uniffi call-key bindings) + `S3` (`svc-calls` + `svc-messaging.ListConversationMembers` + `realtime` + `edge` `/v1/calls/*`)
- **Wave 3:** `S4` (`libs/client/calls` + `libs/client/api` + `libs/client/store` `StoredCallEvent`)
- **Wave 4:** `S5` (`libs/ui/components` + `libs/features/calls` + `libs/features/chat` + `apps/mobile`)
- **Wave 5:** `S6` (`mobile:calls-e2e` real-LiveKit Playwright gate + CI wiring + regression + security review)

## Progress

| Slice | Status | Commit | Verified command |
|---|---|---|---|
| S1 | Done | `673db19` (merged `60284fc`) | `cargo test --manifest-path libs/client/crypto/core/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto && cargo deny check licenses` |
| S2 | Done | `d9f4df2` (merged `6fde27d`) | `pnpm nx run-many -t lint test build -p contracts-proto svc-notifications edge && pnpm license:check` |
| S1b | Done | `8eb081a` (merged `ef86314`) | `cargo test --manifest-path libs/client/crypto/module/rust/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto` |
| S3 | Done | `7d74508` (merged `47d2b6e`) | `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging svc-calls realtime client-realtime edge && pnpm license:check` |
| S4 | Done | `e7ec0f9` | `pnpm nx run-many -t lint test build -p client-api client-store client-calls && pnpm license:check` |
| S5 | Done | `47bd929` | `pnpm nx run-many -t lint test build -p ui-components features-calls features-chat mobile && pnpm nx run-many -t test coverage snapshot -p ui-kit && pnpm nx run mobile:prebuild-check && pnpm license:check` |
| S6 | Done | `a36d72c` | `CI=true NX_DAEMON=false pnpm nx run mobile:calls-e2e --skip-nx-cache && pnpm license:check && cargo deny check licenses` |
