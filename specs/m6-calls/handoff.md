# M6 handoff (updated 2026-11-28, after Slice S6)

Read first: `plan.md` (progress ledger at the bottom), `spec.md`, `task.md`, this file. User language: Ukrainian. Rules: global CLAUDE.md / `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- M6 slices S1–S6 implemented on `m6/calls` (S6 on `m6/s6`):
  - **S1 (`673db19` / merged `60284fc`):** Rust `wt-crypto-core` + web WASM MLS call-key exporter (`export_secret("wisetalk-call", &[], 32)` → HKDF-SHA256 `"wisetalk-call-v1" || epoch_u32_be` → 64-char lowercase hex) and deterministic test vectors (`libs/client/crypto/fixtures/call-key-vectors.json`).
  - **S1b (`8eb081a` / merged `ef86314`):** Native Expo module uniffi bindings for call-key derivation (`libs/client/crypto/src/crypto.native.ts`, `libs/client/crypto/module/rust`).
  - **S2 (`d9f4df2` / merged `6fde27d`):** `svc-notifications` (gRPC `4208`, schema `notifications` / role `svc_notifications`, APNs PushKit HTTP/2 `.p8` ES256 JWT + FCM HTTP v1 data push + `capture` provider + stale token pruning + zero-plaintext VoIP push schema), `edge` `/v1/devices/me/push-tokens` (`PUT`/`DELETE`), and CORS `DELETE` support.
  - **S3 (`7d74508` / merged `47d2b6e`):** `svc-messaging` `ListConversationMembers`, `svc-calls` (gRPC `4207`, schema `calls` / role `svc_calls`, minimal-grant LiveKit tokens, per-Account Valkey busy locks with heartbeat renewal, DB-backed 45 s ring-timeout sweeper, best-effort `RoomServiceClient.deleteRoom`), `realtime` stateless Valkey `call:<deviceId>` → WS forwarding (`call.{invite,ringing,accepted,ended}`), `RealtimeClient.addCallListener`, and `edge` `/v1/calls/*`.
  - **S4 (`e7ec0f9`):** `libs/client/api` (`CallsApi`, `PushTokensApi`), `libs/client/store` (`StoredCallEvent` + SQLCipher `call_event_json` migration + `callId` dedup), and `libs/client/calls` (`CallEngine`, `LiveKitAdapter` web/native with strict E2EE gate `E2EE_REQUIRED` & stage-then-switch key rotation, `voip-bridge.native.ts` for `expo-callkit-telecom` + `expo-task-manager`).
  - **S5 (`47bd929`):** Backwards-compatible extensions on `CallControls`, `IncomingCallScreen`, and `ParticipantTile` (`videoSlot`), `libs/features/calls` (`CallProvider`, `ActiveCallScreen`, `IncomingCallOverlay`, `CallEventBubble`, uk/en i18n), `ChatScreen` call buttons & E2EE `call_event` timeline rows, `apps/mobile` shared `RealtimeClient` wiring, Expo native plugin config (`prebuild-check`), and `copy-livekit-worker.mjs`.
  - **S6 (`m6/s6`):**
    - Full 9-service + 5-Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`, `livekit/livekit-server:v1.13.7` with pinned matching host:container RTC TCP port + `--node-ip=127.0.0.1` + `rtc.use_external_ip=false` + `rtc.force_tcp=true`) 2-user + unauthorized 3rd-user Chromium Playwright gate `mobile:calls-e2e` (`apps/mobile/e2e/{calls-stack.ts,calls.config.ts,calls.global-setup.ts,calls.spec.ts}`), wired into `apps/mobile/project.json` and `.github/workflows/ci.yml` (`web-e2e` job, timeout raised to 60 min, failure log dump extended with `.workspace/logs/calls-e2e/*.log`).
    - Proves end-to-end against real LiveKit: video call connect with E2EE (`isEncrypted === true`, live remote `<video>` MediaStream tracks on both peers), real LiveKit mute/unmute & camera toggle controls, hang-up + E2EE `completed` call-event timeline entry on both peers; cancel-while-ringing + overlay dismissal + real gRPC `NotificationsService.ListCapturedPushes` (`callInvite` + `callEnded` with zero plaintext PII) + `RoomServiceClient.deleteRoom` room eviction (`listRooms === 0`); decline + busy guard (`409 CALLEE_BUSY`); unauthorized 3rd user Charlie (`403 NOT_A_MEMBER`) + real LiveKit E2EE isolation (wrong-key participant gets `EncryptionError` and `framesDecoded === 0`; unencrypted participant publishing a track triggers `E2EE_REQUIRED` disconnect on both Alice and Bob); and zero-leak sweep across Postgres `calls`/`notifications` schemas, captured VoIP pushes, and all 9 service logs.
    - Real-LiveKit E2EE uncovered and fixed two integration bugs in `libs/client/calls`:
      1. `livekit-adapter.{web,native}.ts`: `livekit-client`'s `Participant.isEncrypted` getter returns `false` whenever `trackPublications.size === 0` (i.e. on `RoomEvent.ParticipantConnected` before the remote peer publishes its first track), causing false `E2EE_REQUIRED` disconnects when Bob joined Alice's room. Fixed `handleParticipantConnected` to only treat `isEncrypted === false` as a violation when `trackPublications` is non-empty (or unmodeled), while keeping strict `TrackPublished`/`TrackSubscribed` checks; locked with unit tests in `libs/client/calls/src/livekit-adapter.spec.ts`.
      2. `livekit-adapter.web.ts`: `stageKeyAtIndex` / `switchToKeyIndex` were called before `new Room({ e2ee: ... })` and `setE2EEEnabled(true)` attached `E2EEManager`'s listener to `IndexedExternalE2EEKeyProvider`. Reordered to stage/switch the initial call key after `setE2EEEnabled(true)` and before `room.connect(...)`.

## Verified commands (EXEC on `m6/s6`)
- `CI=true NX_DAEMON=false pnpm nx run mobile:calls-e2e --skip-nx-cache` — pass (21 dependent builds + 9-service/5-Testcontainer Chromium real-LiveKit e2e passed).
- `CI=true NX_DAEMON=false pnpm nx run mobile:lint --skip-nx-cache` — pass.
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p client-calls --skip-nx-cache` — pass (18/18 tests including 2 new locking tests).
- `pnpm license:check` — pass.
- `(cd libs/client/crypto/core && cargo deny check licenses)` — pass.
- `git grep -n "new pg.Pool(" -- apps/ libs/ tools/plugin/` — 0 matches (`ClosingPool` / `E2eClosingPool` used everywhere).

## Open / unverified
- Physical iOS and Android killed-state CallKit/Core-Telecom verification (local device pass, non-gating in CI per M3–M5 policy and M0 carry-overs).
- Full M6 integration-branch regression pass (`mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, `nx affected -t lint test build`, `security-review`) on `m6/calls` before merging to `main`.

## Gotchas
- `livekit-client` 2.22.3 `Participant.isEncrypted` is `false` when `trackPublications.size === 0`; never reject a participant on `ParticipantConnected` solely because `isEncrypted === false` before they have published any track.
- Static web servers serving Expo web exports for LiveKit E2EE must map `.mjs` to `application/javascript; charset=utf-8` so `/livekit-client.e2ee.worker.mjs` loads as an ES module worker.
- LiveKit Testcontainer (`livekit/livekit-server:v1.13.7`) needs a pinned matching host:container RTC TCP port (`rtc.tcp_port` + `rtc.force_tcp: true` + `rtc.use_external_ip: false`) and `--node-ip 127.0.0.1` so headless Chromium ICE connects deterministically in Docker.
- Playwright's TS loader under `apps/mobile` does not resolve `tsconfig.base.json` workspace aliases (`@wisetalk/*`); `calls.spec.ts` calls `NotificationsService/ListCapturedPushes` over `@grpc/grpc-js` `Client.makeUnaryRequest` directly and loads `livekit-client.umd.js` via `page.addScriptTag`.
- Always use `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`).

## Next milestone
- Merge `m6/s6` into `m6/calls`, run D6 regression + `security-review` pass, then proceed to M7.
