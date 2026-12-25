# M8 handoff (updated 2026-12-01, after Slice S5)

Read first: `plan.md`, `spec.md`, `task.md`, `docs/adr/0014-group-calls-livekit-sfu-key-rotation-and-eviction.md`, this file. Rules: `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- All M8 slices S1–S5 implemented and verified on `m8/group-calls` (worktree `../wisetalk-wt/m8-group-calls`):
  - **S1 (`8bf97d6`):** Additive `messaging.proto` (`kind`, `current_epoch` on `ListConversationMembersResponse`), `notifications.proto` (`SendGroupCallAlertPush`, zero-plaintext), `calls.proto` (`CallKind`, `CallParticipant`, `JoinCall`, `LeaveCall`, `GetActiveGroupCall`, `EvictParticipants`, `CALL_FULL`, `GROUP_CALL_ALREADY_ACTIVE`), plus `realtime` & `client-realtime` group call frames (`call.started`, `call.participant_joined`, `call.participant_left`, `callKind` on `call.invite`, `conversationId` on `call.ended`).
  - **S2 (`1118e9e`):** `svc-calls` migration `0002_group_calls.sql` (`call_participants` + partial unique active group call index), ≤ 32 participant cap, tiered fan-out (≤ 8 Accounts VoIP `INVITE` skipping busy peers vs > 8 Accounts `SendGroupCallAlertPush`), leave-keeps-call-alive + `> 120 s` stale-heartbeat sweeper + `deleteRoom`, `LiveKitService.removeParticipant`, `svc-groups` best-effort `EvictParticipants` hook on `RemoveMember`/`LeaveGroup`, and `edge` `/v1/calls/:callId/{join,leave}` + `ConversationCallsController` (`GET /v1/conversations/:id/active-call`).
  - **S3 (`e1617a2`):** `CallsApi` group methods, `IndexedExternalE2EEKeyProvider` (`keyringSize: 256`, true stage-then-switch via `KeyProviderEvent.SetKey` `updateCurrentKeyIndex = false` on stage), `ActiveSpeakersChanged`/mute/`onLocalTrack` events, `CallEngine` group lifecycle + `handleMlsEpochAdvanced` (stage-then-switch with rapid-commit superseding vs immediate switch on removal; 1:1 DMs kept at `keyIndex = 0` for M6 compatibility), hooked from both `GroupsEngine` (committer) and `ChatEngine` (peers).
  - **S4 (`dc22922`):** `GroupCallBanner` and `ParticipantGrid` (≤ 8 video tiles prioritized by active speakers + video-on, count pill) in `libs/ui/components` + light/dark Storybook snapshots (`ui-kit`), multi-tile `ActiveCallScreen` + participant roster `Sheet` (≤ 32) + UK/EN i18n parity, re-enabled Group call buttons & `GroupCallBanner` in `ChatScreen`, and `apps/mobile` wiring.
  - **S5:** Full 10-service + 5-Testcontainers (`livekit/livekit-server:v1.13.7`) 5-user Chromium Playwright gate `mobile:group-calls-e2e` (`apps/mobile/e2e/group-calls*.ts`), wired into `apps/mobile/project.json` and `.github/workflows/ci.yml`. Real-run E2E caught and fixed:
    1. `libs/features/chat/src/ui/ChatScreen.tsx`: `useEffect` calling `refreshActiveGroupCall` depended on the entire `callCtx` object (changing on every snapshot update); narrowed dependency to the stable `refreshActiveGroupCall` callback.
    2. `libs/client/calls/src/call-engine.ts`: preserved `keyIndex = 0` on 1:1 DM calls (while Group Calls use `epoch % 256`) so M6 `mobile:calls-e2e` passes without regression.

## Verified commands (EXEC on `m8/group-calls`)
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p contracts-proto svc-messaging svc-notifications realtime client-realtime --skip-nx-cache` — pass (19/19 tasks, `.workspace/logs/m8-s1-verify.log`).
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p svc-calls svc-groups edge --skip-nx-cache` — pass (12/12 tasks, `.workspace/logs/m8-s2-verify.log`).
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p client-api client-calls features-groups features-chat --skip-nx-cache` — pass (13/13 tasks, `.workspace/logs/m8-s3-verify.log`).
- `ui-components`, `features-calls`, `features-chat` lint/test/build + `ui-kit` lint/test/coverage/snapshot + `mobile:lint` — pass (`.workspace/logs/m8-s4-verify.log`).
- `CI=true NX_DAEMON=false pnpm nx run mobile:group-calls-e2e` — pass (19.5s test, 10 services + 5 Testcontainers incl. LiveKit, `.workspace/logs/m8-s5-e2e.log`).
- `mobile:calls-e2e` + `mobile:groups-e2e` + `mobile:group-calls-e2e` + `pnpm license:check` + `cargo deny check licenses` + `ClosingPool` grep + `mobile:lint` — pass (`.workspace/logs/m8-d6-regression.log`).
- `ws-security-check --base origin/main` — PASS (`secrets PASS`, `permissions PASS`).

## Open / non-CI items
- Local physical-device verification of `@livekit/react-native` `frameCryptors` mid-call key rotation on iOS & Android (non-gating in CI per M6/M7 policy).

## Next milestone
- Open PR for `m8/group-calls` → `main`, then proceed to **M9 — Multi-device + web + history transfer**.
