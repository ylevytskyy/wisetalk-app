---
status: done
type: build
blocked-by: [none]
size: "12–18 d (5 slices counted, owner calendar days including review; estimates, not measured)"
---

# M8 — Group Calls: build plan

Spec: `specs/m8-group-calls/spec.md`. Task file: `specs/m8-group-calls/task.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0004`, `0007`, `0012`, `0013`, `0014`. Diff base `origin/main`.

## Goal

End-to-end encrypted Group Voice and Video Calls across web, iOS, and Android: `svc-calls` multi-participant lifecycle (`≤ 32` participants, single active call per group, tiered `≤ 8` VoIP ring vs `> 8` alert push, abandoned-participant sweeper, `EvictParticipants` + LiveKit `removeParticipant`), `svc-groups` removal eviction hook, `libs/client/calls` MLS-epoch-driven key rotation (stage-then-switch on adds/updates; immediate switch on removal), multi-tile `ActiveCallScreen` (≤ 8 video tiles + roster sheet) and in-chat `GroupCallBanner`, verified by a 4-user real-LiveKit Playwright E2EE gate (`mobile:group-calls-e2e`).

### Global constraints (verbatim from the spec)

- Permissions & lifecycle: any current Group member can start or join (`<= 32` participants, at most 1 active call per Group → `409 GROUP_CALL_ALREADY_ACTIVE`, `409 CALL_FULL`); leaving disconnects only the caller; call ends (+ `deleteRoom`) only when 0 active participants remain or heartbeat sweeper (`> 120 s`) drains the room; no "End for all" in v1.
- Busy locks: per-Account `call:busy:<accountId>` stays 1 active call per Account, but busy peers never block starting a Group Call.
- Tiered notifications (zero-plaintext): `<= 8` Accounts → WS `call.invite` + VoIP `INVITE` push (`<= 60 s` ring token) + Join banner; `> 8` Accounts → WS `call.started` + `SendGroupCallAlertPush` (opaque IDs only) + Join banner.
- E2EE key rotation: `keyIndex = epoch % 256`; joiners use current MLS epoch; non-removal Commits use stage-then-switch (`1500 ms` grace window); removal Commits switch immediately; strict `E2EE_REQUIRED` track gate disconnects locally in groups without ending the call for others.
- Mid-call eviction: `svc-groups` best-effort calls `svc-calls.EvictParticipants` on `RemoveMember` and `LeaveGroup` → `LiveKitService.removeParticipant`.
- UI text Ukrainian & English; server errors are codes; no raw token literals; `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`); `pnpm license:check` and `cargo deny check licenses` pass; Metro `.web.ts`/`.native.ts` files use `import type` from base contract files only.

## Context digest

Inspected directly on `main` (`e351ecd`, 2026-11-30):
- `apps/svc-calls/src/calls.service.ts:204-209`: hard 1:1 guard `if (calleeAccountIds.length !== 1) throw new CallsError('INVALID_REQUEST')`; `calls.calls` has `callee_account_id NOT NULL` and scalar `accepted_device_id`, with no `call_participants` table and no `ACTIVE` call sweeper.
- `apps/svc-calls/src/livekit.service.ts:48-73`: has `mintToken` and `deleteRoom`, no `removeParticipant`.
- `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto:189-191`: `ListConversationMembersResponse` returns only `repeated ConversationMember members` (missing `kind` and `current_epoch`).
- `libs/contracts/proto/proto/wisetalk/notifications/v1/notifications.proto:37-42`: already defines `PUSH_TOKEN_KIND_APNS_ALERT = 2` and `PUSH_TOKEN_KIND_FCM = 3`, ready for `SendGroupCallAlertPush`.
- `apps/realtime/src/calls/call-signaling.ts:3` & `libs/client/realtime/src/protocol.ts:130-135`: strict 4-type allowlist (`call.invite`, `call.ringing`, `call.accepted`, `call.ended`) drops any new group call frames until extended.
- `libs/client/crypto/core/src/call.rs:97-103`: `export_call_key` exports current MLS epoch only (no past-epoch exporter).
- `libs/client/calls/src/livekit-adapter.web.ts:59-81`: `IndexedExternalE2EEKeyProvider` calls `onSetEncryptionKey(material, undefined, index)` in both `stageKeyAtIndex` and `switchToKeyIndex` — S3 must verify/separate staging from sender switching against `livekit-client` 2.22.3.
- `libs/features/chat/src/ui/ChatScreen.tsx:498`: explicitly hides call buttons when `isGroup === true`.

## Testing seam & tiers

- **Primary acceptance seam:** 4-browser-context (+ 5th late-joiner) Playwright e2e (`apps/mobile/e2e/group-calls.spec.ts`, target `mobile:group-calls-e2e`) driving the built web export against all 10 real services + 5 Testcontainers (Postgres, Valkey, Redpanda, SeaweedFS, `livekit/livekit-server:v1.13.7`).
- **Service integration seam:** Testcontainers Postgres + Valkey + Redpanda specs for `svc-calls`, `svc-groups`, `svc-messaging`, `svc-notifications`, `realtime`, and `edge`.
- **Client engine seam:** Vitest/Jest tests in `libs/client/calls`, `libs/client/api`, `libs/features/calls`, `libs/features/chat`, plus `ui-kit` Storybook visual snapshots.
- **Device tiers (`AGENTS.md`):** Web real-LiveKit Playwright + backend/client integration gate in CI; native physical-device LiveKit RN rotation stays local/non-gating per M6/M7 policy.

## Slices

Branches: `../wisetalk-wt/m8-<slice>` on `m8/<slice>` off integration branch `m8/group-calls`.

Waves:
`S1 → S2 → S3 → S4 → S5`

---

- **Slice S1: Contracts (`calls.proto`, `messaging.proto`, `notifications.proto`) + `svc-messaging`, `svc-notifications`, & `realtime` group-call readiness.** Blocked by: None.
  - **User stories:** #1, #2, #3, #4, #5, #6.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/{messaging,notifications,calls}/v1/*.proto`, `libs/contracts/proto/src/**`, `apps/svc-messaging/src/{conversations/conversations.service.ts,messaging.grpc.ts,messaging.service.spec.ts,messaging.grpc.spec.ts}`, `apps/svc-notifications/src/**`, `apps/realtime/src/calls/{call-signaling.ts,call-signaling.spec.ts}`, `libs/client/realtime/src/{protocol.ts,protocol.spec.ts}`.
  - **Interfaces:**
    - Produces:
      - `messaging.proto`: `ListConversationMembersResponse` adds `ConversationKind kind = 2; uint32 current_epoch = 3;`.
      - `notifications.proto`: `SendGroupCallAlertPush(device_id, call_id, conversation_id, call_type, started_at_ms)` with zero-plaintext validation and capture-mode recording.
      - `calls.proto`: `CallKind`, `CallParticipant`, `GroupCallSummary`, RPCs `JoinCall`, `LeaveCall`, `GetActiveGroupCall`, `EvictParticipants`, errors `CALL_FULL`, `GROUP_CALL_ALREADY_ACTIVE`.
      - `realtime` + `client-realtime`: allowlist & typed parsers for `call.started`, `call.participant_joined`, `call.participant_left`; add optional `callKind?: 'dm' | 'group'` to `call.invite` and optional `conversationId?: string` to `call.ended` (preserving M6 1:1 backwards compatibility).
  - **Fact owners:** `contracts-proto` owns all gRPC/event schemas; `svc-messaging` owns conversation `kind` and `current_epoch`; `svc-notifications` owns push delivery and zero-plaintext validation.
  - **Inventory rows:** `messaging.proto`, `notifications.proto`, `calls.proto`, `svc-messaging`, `svc-notifications`, `realtime`, `client-realtime`.
  - **Observable failure:** `svc-calls` cannot distinguish DM vs Group conversations, large-group alert pushes leak plaintext or fail to capture, or `realtime` silently drops `call.started`/`call.participant_joined`/`call.participant_left`.
  - **Acceptance:**
    - Given a `kind = 'group'` conversation at epoch `3`, When `svc-messaging.ListConversationMembers` is called by a member device, Then the response includes `kind = GROUP` and `current_epoch = 3` (while a 1:1 DM returns `kind = DM`).
    - Given a device with `APNS_ALERT` / `FCM` tokens in `capture` mode, When `svc-notifications.SendGroupCallAlertPush` is called, Then the captured payload contains only opaque IDs and rejects any unexpected plaintext field (`PLAINTEXT_FIELD_REJECTED`).
    - Given a WS client subscribed to `call:<deviceId>`, When `call.started`, `call.participant_joined`, and `call.participant_left` frames are published on Valkey, Then `realtime` forwards them and `client-realtime` parses them without dropping, while unknown frame types remain dropped.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging svc-notifications realtime client-realtime`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda (CI).

- **Slice S2: `svc-calls` Group Calls lifecycle, `svc-groups` eviction hook, & `edge` Group Call routes.** Blocked by: S1.
  - **User stories:** #1, #2, #3, #4, #6.
  - **Write set:** `apps/svc-calls/migrations/0002_group_calls.sql`, `apps/svc-calls/src/{schema.ts,calls.errors.ts,calls.service.ts,calls.grpc.ts,livekit.service.ts,notifications.client.ts,messaging.client.ts,ring-timeout-sweeper.ts,calls.service.spec.ts,calls.grpc.spec.ts}`, `apps/svc-groups/src/{calls.client.ts,groups.service.ts,groups.database.ts,app.module.ts,main.ts,groups.service.spec.ts}`, `apps/edge/src/calls/{calls.client.ts,calls.controller.ts,conversation-calls.controller.ts,calls.controller.spec.ts}`, `apps/edge/src/edge.module.ts`.
  - **Interfaces:**
    - Consumes: `svc-messaging.ListConversationMembers` (`kind`, `current_epoch`), `svc-notifications.{SendVoipPush,SendGroupCallAlertPush}`, `LiveKitService.{mintToken,deleteRoom,removeParticipant}`, Valkey `call:busy:<accountId>` & `call:<deviceId>`.
    - Produces:
      - `calls.calls` additive schema (`kind`, nullable `callee_account_id`, `'{}'` default for `callee_device_ids` on group rows, partial unique active group call index) + `calls.call_participants`.
      - `CallsService.{StartCall (group branch), JoinCall, LeaveCall, GetActiveGroupCall, EvictParticipants, HeartbeatCall (per-participant renewal)}`; `GetCall` authorizes `kind = 'group'` via `ListConversationMembers`; `MarkRinging`/`AcceptCall`/`DeclineCall`/`CancelCall`/`EndCall` reject `kind = 'group'` with `INVALID_STATE` so a stale 1:1 client cannot terminate a group call for others.
      - Group teardown (`LeaveCall` reaching 0 participants or abandoned-participant sweeper `> 120 s` stale heartbeat) deletes the LiveKit room and fans out `call.ended` (including `conversationId`) to all current conversation member devices so non-participating members clear `GroupCallBanner`.
      - `svc-groups` optional `CALLS_GRPC_ADDRESS` config + best-effort `calls.evictParticipants` on `RemoveMember` and `LeaveGroup` (including solo-member `hasOthers === false` leave).
      - `edge` REST: `POST /v1/calls/:callId/join`, `POST /v1/calls/:callId/leave` on `CallsController`, `GET /v1/conversations/:id/active-call` on `ConversationCallsController` (`@Controller('v1/conversations')`), `CALL_FULL` & `GROUP_CALL_ALREADY_ACTIVE` mapped in `calls.errors.ts`, `calls.grpc.ts`, and `CALLS_REFUSALS` (`409`), plus additive `kind` & `participants` on `POST /v1/calls` and `GET /v1/calls/:callId`.
  - **Fact owners:** `svc-calls` is the sole authority for active call state, participant roster, busy locks, and LiveKit token/eviction operations.
  - **Inventory rows:** `apps/svc-calls`, `apps/svc-groups`, `apps/edge/src/calls`.
  - **Observable failure:** Two members start duplicate calls in one group, a busy peer blocks a group call from starting, a 33rd participant joins, starter leaving kills the call for everyone, a removed member stays in the LiveKit room, or > 8 Account group blasts VoIP pushes.
  - **Acceptance:**
    - Given a 4-Account Group where Bob is busy on another call, When Alice starts a Group Call, Then it succeeds immediately (`state = ACTIVE`), skips VoIP push for busy Bob, sends VoIP `INVITE` + WS `call.invite` to non-busy Charlie/Dave, and a concurrent `StartCall` by Charlie returns `409 GROUP_CALL_ALREADY_ACTIVE`.
    - Given a 9-Account Group (> 8 Accounts), When Alice starts a Group Call, Then `svc-calls` sends `0` VoIP pushes and dispatches WS `call.started` + `SendGroupCallAlertPush` to peers.
    - Given Alice and Bob in an active Group Call, When Alice calls `LeaveCall`, Then Alice's busy lock is released and the call stays `ACTIVE` for Bob; when Bob then leaves (or his heartbeat goes stale `> 120 s`), the call transitions to `ENDED` and `LiveKitService.deleteRoom` is called.
    - Given Charlie is in an active Group Call, When Alice removes Charlie via `svc-groups.RemoveMember`, Then `svc-calls.EvictParticipants` marks Charlie evicted, releases his busy lock, calls `LiveKitService.removeParticipant`, broadcasts `call.participant_left`, and a subsequent `JoinCall` by Charlie returns `403 NOT_A_MEMBER`.
    - Given 32 active participants in a Group Call, When a 33rd member calls `JoinCall`, Then `svc-calls` returns `409 CALL_FULL`.
  - **Verify:** `pnpm nx run-many -t lint test build -p svc-calls svc-groups edge`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda (CI).

- **Slice S3: Client Group Calls & MLS Epoch Key Rotation Engine (`libs/client/api`, `libs/client/calls`, `libs/features/groups`, `libs/features/chat` hooks).** Blocked by: S2.
  - **User stories:** #1, #3, #4, #5.
  - **Write set:** `libs/client/api/src/{calls.ts,calls.spec.ts}`, `libs/client/calls/src/{livekit-adapter.ts,livekit-adapter.web.ts,livekit-adapter.native.ts,livekit-adapter.spec.ts,call-engine.ts,call-engine.spec.ts,index.ts}`, `libs/features/groups/src/{engine.ts,engine.spec.ts}`, `libs/features/chat/src/{engine.ts,engine.spec.ts}`.
  - **Interfaces:**
    - Consumes: `CallsApi.{joinCall,leaveCall,getActiveGroupCall}`, `client-crypto.exportCallKey`, `RealtimeClient` group call frames, `GroupsEngine` & `ChatEngine` Commit lifecycle.
    - Produces:
      - True stage-then-switch separation in `livekit-adapter.web.ts` (`keyringSize: 256`; `stageKeyAtIndex` emits `KeyProviderEvent.SetKey` with `updateCurrentKeyIndex = false` and overrides `getKeys()`/`getLatestManuallySetKeyIndex()` so reconnect doesn't activate an unswitched staged key; `switchToKeyIndex` activates with `true`) and `livekit-adapter.native.ts` (`keyringSize: 256`), plus `ActiveSpeakersChanged`, remote `TrackMuted`/`TrackUnmuted`, and `onLocalTrack` adapter events.
      - `CallEngine`: `startGroupCall` (immediate `active` + heartbeat + `leaveCall` rollback on connect failure), `joinGroupCall` (at current MLS epoch), `leaveGroupCall` (suppresses per-leave `call_event` bubble while call remains active), `refreshActiveGroupCall(conversationId)`, `handleMlsEpochAdvanced({ conversationId, newEpoch, isRemoval })`, `activeGroupCalls` in snapshot, `participants: CallParticipantState[]`; for incoming `call.invite` with `callKind === 'group'`, skips `markRinging`, routes Accept → `joinGroupCall`, and makes Decline local-only (never calls `declineCall`).
      - `GroupsEngine`: `onMlsEpochAdvanced` hook invoked after `mergePendingCommit` (`addMembers` → `isRemoval: false`, `removeMember` → `isRemoval: true`) so the **committer** rotates its LiveKit key (since `svc-messaging` skips `senderDeviceId` on Commit fan-out).
      - `ChatEngine`: `onMlsEpochAdvanced` hook invoked after `processCommitEnvelope` (`isRemoval: result.removedLeafIndices.length > 0`) for peers, plus local group-call disconnect on `removedSelf`.
  - **Fact owners:** `CallEngine` is the sole client owner of active call state, participant media state, active-group-call banners, and LiveKit E2EE key rotation; `ChatEngine` owns MLS epoch advancement notifications.
  - **Inventory rows:** `libs/client/api/src/calls.ts`, `libs/client/calls/src/*`, `libs/features/chat/src/engine.ts`.
  - **Observable failure:** Staging a new key prematurely switches the local sender and blacks out peers, a late-joiner fails with `EPOCH_MISMATCH` against stale `StartCall` epoch, back-to-back Commits revert `keyIndex` backwards, or `E2EE_REQUIRED` in a group call ends the call for all participants.
  - **Acceptance:**
    - Given Alice is in an active Group Call at MLS epoch `4` (`keyIndex = 4`), When a non-removal Commit advances epoch to `5`, Then `CallEngine` calls `stageCallKey(5, key5)` immediately and only calls `switchCallKey(5)` after the stage grace window (and if epoch `6` arrives during the window, epoch `5`'s timer is superseded by `6`).
    - Given the same active Group Call, When a Removal Commit advances epoch to `6`, Then `CallEngine` calls `stageCallKey(6, key6)` and `switchCallKey(6)` immediately with zero grace delay.
    - Given Eve joins a Group Call after the MLS epoch has advanced past `StartCall.mlsEpoch`, When `joinGroupCall` runs, Then `CallEngine` derives the key from Eve's current MLS epoch and connects at `currentEpoch % 256` without `EPOCH_MISMATCH`.
    - Given an `E2EE_REQUIRED` violation occurs during a Group Call, Then `CallEngine` disconnects locally and invokes `callsApi.leaveCall` (never `callsApi.endCall`).
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api client-calls features-groups features-chat`
  - **Device tier:** Node / Jest / Vitest (CI).

- **Slice S4: Group Calls UI, ≤ 8 Video Tile Grid, In-Chat Join Banner, & App Wiring (`libs/ui/components`, `apps/ui-kit`, `libs/features/calls`, `libs/features/chat`, `apps/mobile`).** Blocked by: S3.
  - **User stories:** #1, #2, #3, #6.
  - **Write set:** `libs/ui/components/src/{GroupCallBanner.tsx,ParticipantGrid.tsx,index.ts}`, `apps/ui-kit/src/stories/{GroupCallBanner.stories.tsx,ParticipantGrid.stories.tsx}`, `apps/ui-kit/__snapshots__/**`, `libs/features/calls/src/{context.tsx,i18n.ts,i18n.spec.ts,ui/ActiveCallScreen.tsx,ui/IncomingCallOverlay.tsx,ui/CallEventBubble.tsx,ui/ParticipantRosterSheet.tsx}`, `libs/features/chat/src/ui/{ChatScreen.tsx,ConversationListScreen.tsx}`, `apps/mobile/src/{app/(app)/_layout.tsx,config/chat.ts,config/groups.ts,config/calls.ts}`.
  - **Interfaces:**
    - Consumes: `CallProvider` (`startGroupCall`, `joinGroupCall`, `leaveGroupCall`, `activeGroupCalls`, `participants`, `resolveParticipantName`, `resolveConversationTitle`), `ui/tokens`, `ui/primitives`, `ParticipantTile`, `CallControls`.
    - Produces:
      - `GroupCallBanner` & `ParticipantGrid` (renders up to 8 tiles prioritized by active speakers + video-on, plus "+N" participant count pill) in `libs/ui/components` with light & dark Storybook snapshots.
      - Multi-participant `ActiveCallScreen` with `ParticipantGrid`, local self-view, `ParticipantRosterSheet` (up to 32), and "Leave" action for groups.
      - Re-enabled Group audio/video call buttons in `ChatScreen` (disabled when `isGroupRemoved`) + `GroupCallBanner` + ongoing-call indicator in `ConversationListScreen`.
      - `apps/mobile` wiring connecting both `GroupsEngine.onMlsEpochAdvanced` (committer) and `ChatEngine.onMlsEpochAdvanced` (peers) → `CallEngine.handleMlsEpochAdvanced`, `ChatScreen` calling `startGroupCall` on groups, and hydrating `activeGroupCalls` on conversation open / WS reconnect.
  - **Fact owners:** `CallProvider` / `CallEngine` is the single owner of active-group-call banner state and participant roster; `ChatScreen` reads it without duplicating state.
  - **Inventory rows:** `libs/ui/components`, `apps/ui-kit`, `libs/features/calls`, `libs/features/chat/src/ui/{ChatScreen,ConversationListScreen}.tsx`, `apps/mobile`.
  - **Observable failure:** Group chat still hides call buttons, 9+ participants overflow the 8-tile video cap, remote video tracks beyond the first are dropped, or UK/EN i18n keys drift.
  - **Acceptance:**
    - Given `ParticipantGrid` receives 12 participants (10 with video, 2 speaking), Then it renders at most 8 tiles prioritizing active speakers and video-on participants, plus a count pill showing `12`.
    - Given a Group Conversation with an active Group Call while the user is not in it, When `ChatScreen` renders, Then `GroupCallBanner` is visible with participant count and tapping Join invokes `joinGroupCall`; if `isGroupRemoved` is true, call buttons and Join are disabled.
    - Given `apps/ui-kit`, When `pnpm nx run-many -t test snapshot -p ui-kit` runs, Then `GroupCallBanner` and `ParticipantGrid` pass in light and dark themes.
    - Given `libs/features/calls`, When UK/EN i18n parity test runs, Then every key exists in both locales with zero raw literals.
  - **Verify:** `pnpm nx run-many -t lint test build -p ui-components features-calls features-chat && pnpm nx run-many -t test snapshot -p ui-kit && pnpm nx run mobile:lint`
  - **Device tier:** Web / Storybook + Jest (CI).

- **Slice S5: 4-User Real-LiveKit E2EE Group Calls Playwright Gate (`mobile:group-calls-e2e`), CI Wiring, & Full M8 Regression/Security Gate.** Blocked by: S4.
  - **User stories:** #1, #2, #3, #4, #5, #6.
  - **Write set:** `apps/mobile/e2e/{group-calls-stack.ts,group-calls.config.ts,group-calls.global-setup.ts,group-calls.spec.ts}`, `apps/mobile/project.json`, `.github/workflows/ci.yml`, `specs/m8-group-calls/{handoff.md,task.md,plan.md}`, `AGENTS.md`.
  - **Interfaces:**
    - Consumes: all 10 built services (`svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications`, `svc-groups` with `CALLS_GRPC_ADDRESS`, `realtime`, `edge`), 5 Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`, `livekit/livekit-server:v1.13.7`), and built Expo web export.
    - Produces: `mobile:group-calls-e2e` Nx target and CI `web-e2e` step + failure log dump.
  - **Fact owners:** `group-calls.spec.ts` is the end-to-end acceptance gate for M8.
  - **Inventory rows:** `apps/mobile/project.json`, `.github/workflows/ci.yml`, `AGENTS.md`.
  - **Observable failure:** Real LiveKit E2EE key rotation fails to decode frames after External Commit join or member removal, evicted member remains in LiveKit room, starter leaving drops peers, or plaintext PII leaks into Postgres/pushes/logs.
  - **Acceptance:**
    - Given 4 Chromium contexts (Alice, Bob, Charlie, Dave) in a Group, When Alice starts a Group Video Call and all 3 join, Then all 4 observe live encrypted remote `<video>` tracks (`isEncrypted === true`, 3 remote video tiles each) and real LiveKit mute/camera toggles propagate.
    - Given Alice leaves the call, Then Bob, Charlie, and Dave remain connected with live media and Alice rejoins via the in-chat Join banner.
    - Given Alice (Admin) removes Charlie mid-call, Then Charlie is evicted from LiveKit and receives `403 NOT_A_MEMBER` on rejoin, remaining peers immediately rotate to the new epoch key and continue encrypted media, and an attacker/Charlie connecting with the old epoch key decodes `0` frames (`EncryptionError`).
    - Given 5th user Eve joins the Group via Invite Link (External Commit) mid-call, Then existing peers stage-then-switch to the new epoch key and Eve joins the call exchanging encrypted media.
    - Given the last participant leaves, Then `RoomServiceClient.listRooms()` returns `0` rooms, and a zero-leak sweep across Postgres `calls.*`/`notifications.*`, captured pushes, and all 10 service logs finds `0` occurrences of group title, names, or phone numbers.
  - **Verify:** `CI=true NX_DAEMON=false pnpm nx run mobile:group-calls-e2e --skip-nx-cache && pnpm license:check && (cd libs/client/crypto/core && cargo deny check licenses)`
  - **Device tier:** Chromium + 10 real services + 5 Testcontainers incl. real LiveKit (CI).

## Progress

- [x] S1 — Proto contracts + `svc-messaging` / `svc-notifications` / `realtime` readiness
- [x] S2 — `svc-calls` Group Calls + `svc-groups` eviction hook + `edge` routes
- [x] S3 — `libs/client/api` + `libs/client/calls` key rotation + `ChatEngine` hook
- [x] S4 — `ui-components` (`GroupCallBanner`, `ParticipantGrid`) + `features-calls` + `features-chat` + `apps/mobile`
- [x] S5 — `mobile:group-calls-e2e` 4-user real-LiveKit E2EE gate + CI + D6 regression & security review
