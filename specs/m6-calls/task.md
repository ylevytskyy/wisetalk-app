# M6 — 1:1 Calls + VoIP Push: Task File

Spec: `specs/m6-calls/spec.md` | Plan: `specs/m6-calls/plan.md` | ADR: `docs/adr/0012-calls-livekit-e2ee-and-voip-push.md`
Branch: `m6/calls` (worktree `../wisetalk-wt/m6-calls`, diff base `origin/main`)

## Goal

Ship end-to-end encrypted 1:1 voice and video Calls with VoIP push signaling across backend (`svc-calls`, `svc-notifications`, `svc-messaging`, `realtime`, `edge`), shared crypto (`wt-crypto-core` WASM + native uniffi), encrypted local storage (`StoredCallEvent` on `StoredMessage`), client call SDK (`libs/client/calls`, `libs/client/api`, `libs/client/realtime`), and UI (`libs/ui/components`, `libs/features/calls`, `libs/features/chat`, `apps/mobile`), verified by a 2-user + unauthorized 3rd-user real-LiveKit E2EE Playwright gate (`mobile:calls-e2e`).

## Inventory (existing code modified)

| Existing file / surface | Preserved contract | Change in M6 |
|---|---|---|
| `libs/client/crypto/src/{crypto.ts,crypto-types.ts,crypto.web.ts,crypto.native.ts}` | All M3/M4/M5 Device, KeyPackage, MLS, OPRF, Media AEAD exports unchanged | Add `exportCallKey` and `deriveCallKeyFromSecret` exports |
| `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` & `apps/svc-messaging` | All 7 existing `MessagingService` RPCs unchanged | Add `ListConversationMembers(conversationId, requesterDeviceId)` RPC |
| `apps/realtime/src/{ws/,realtime.module.ts}` & `libs/client/realtime/src/{protocol.ts,client.ts}` | All M4 envelope, typing, presence WS frames unchanged | Add Valkey `call:<deviceId>` subscription, server→client `call.{invite,ringing,accepted,ended}` frames, and additive `addCallListener` on `RealtimeClient` |
| `apps/edge/src/{edge.module.ts,echo.client.ts,main.ts,cors.ts}` | All M3/M4/M5 routes unchanged | Allow `DELETE` in CORS `METHODS`; register `CallsModule` (`/v1/calls/*`) and `PushTokensModule` (`/v1/devices/me/push-tokens`) |
| `libs/client/api/src/index.ts` | All M3/M4/M5 API clients unchanged | Export `createCallsApi` and `createPushTokensApi` |
| `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts}` | All M4 text & M5 media persistence unchanged | Add optional `callEvent?: StoredCallEvent` field on `StoredMessage` + SQLCipher `call_event_json` migration + `callId` dedup |
| `libs/ui/components/src/{CallControls.tsx,IncomingCallScreen.tsx,ParticipantTile.tsx}` | Existing props, default English labels, testIDs, and light/dark snapshots preserved | Add backwards-compatible optional props (speaker toggle, camera flip, call type badge, generic `ReactNode` `videoSlot`) + updated stories/snapshots |
| `libs/features/chat/src/{engine.ts,ui/ChatScreen.tsx}` | All M4 text/receipts/typing/presence & M5 media flows unchanged | Add `call_event` MLS payload kind (caller-emitted + `callId`-deduped), audio/video call buttons in ChatScreen header, and `CallEventBubble` rows in timeline |
| `apps/mobile/{package.json,app.json,src/config/chat.ts,src/app/(app)/_layout.tsx}` | All M3/M4/M5 routes & web/native builds preserved | Share `RealtimeClient` across `ChatEngine` & `CallEngine`, wire `CallProvider`/`IncomingCallOverlay`/`ActiveCallScreen`, LiveKit/CallKit/TaskManager Expo plugins (`prebuild-check`), `.gitignore` Firebase files, and web E2EE worker copy |
| `.github/workflows/ci.yml` | Existing `integration` and `web-e2e` gates preserved | Add `svc-calls` and `svc-notifications` to `integration`, add `mobile:calls-e2e` + `.workspace/logs/calls-e2e/*.log` dump to `web-e2e` |

## Done criteria

| # | Criterion | Status | Evidence (EXEC / CODE / INFER) |
|---|---|---|---|
| D1 | MLS call-key derivation (`export_secret("wisetalk-call", &[], 32)` → HKDF `"wisetalk-call-v1" \|\| epoch_u32_be` → 64-char hex) matches `call-key-vectors.json` across Rust, web WASM, and native uniffi; different epochs/groups yield distinct keys | Done | `EXEC` (`673db19` + `8eb081a`, `.workspace/logs/wave2-verify.log`) |
| D2 | `svc-notifications` (gRPC `4208`) + `edge` `/v1/devices/me/push-tokens` integration tests against Postgres + Redpanda prove token upsert/unregister, APNs HTTP/2 JWT & FCM HTTP v1 payload construction (mock HTTP servers), invalid-token pruning (`410`/`UNREGISTERED`), `capture` provider delivery, and zero plaintext name/phone in push payloads | Done | `EXEC` (`d9f4df2`, `.workspace/logs/wave1-verify.log`) |
| D3 | `svc-calls` (gRPC `4207`) + `svc-messaging.ListConversationMembers` + `edge` `/v1/calls/*` + `realtime` integration tests against Postgres + Valkey + LiveKit prove: `StartCall` membership auth (`403 NOT_A_MEMBER`), LiveKit token minting, busy guard (`409 CALLEE_BUSY` / `CALLER_BUSY`), `Accept`/`Decline`/`Cancel`/`End`/`GetCall` state machine, 45 s ring timeout → `MISSED` + VoIP `CANCEL`, and `realtime` WS delivery | Done | `EXEC` (`7d74508` + `a36d72c`, `.workspace/logs/wave2-verify.log` + `.workspace/logs/m6-d6-e2e-sec.log`) |
| D4 | `libs/client/calls` + `libs/client/store` tests prove: `CallEngine` state transitions (ring/accept/decline/cancel/busy/timeout/hangup/upgrade), strict rejection of unencrypted LiveKit tracks (`isEncrypted === false` → `E2EE_REQUIRED`), stage-then-switch key rotation seam, native `expo-callkit-telecom` + `expo-task-manager` cancel bridge (unit/harness), and `StoredCallEvent` SQLCipher migration + round-trip | Done | `EXEC` (`e7ec0f9` + `a36d72c`, `.workspace/logs/wave3-verify.log` + `.workspace/logs/m6-d6-e2e-sec.log`) |
| D5 | 2-user + unauthorized 3rd-user real-LiveKit E2EE Playwright gate (`mobile:calls-e2e`) proves: audio/video call connect with `isEncrypted === true`, mute/camera toggle/upgrade, hang-up + E2EE call-event in chat timeline, cancel-while-ringing + captured VoIP `CANCEL` push, decline + busy rejection, Charlie `403 NOT_A_MEMBER`, 3rd LiveKit participant without MLS key fails E2EE, and zero plaintext sentinel/name/phone leak across DB, captured pushes, and all service logs | Done | `EXEC` (`a36d72c`, `.workspace/logs/m6-d6-e2e-sec.log`) |
| D6 | M2/M3/M4/M5 regression gates (`ui-kit:{test,coverage,snapshot}`, `mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`), `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, and `security-review` pass with 0 open high findings | Done | `EXEC` (`.workspace/logs/m6-d6-verify.log`, `.workspace/logs/m6-d6-e2e-sec.log`, `ws-security-check` verified) |

## Open items / follow-ups

- Physical iOS + Android killed-state CallKit/Core-Telecom verification (local device pass, non-gating in CI per M3–M5 policy and M0 carry-overs).
