# M7 — Groups: Task File

Spec: `specs/m7-groups/spec.md` | Plan: `specs/m7-groups/plan.md` | ADR: `docs/adr/0013-groups-hybrid-roles-e2ee-metadata-external-commits.md`
Branch: `m7/groups` (worktree `../wisetalk-wt/m7-groups`, diff base `origin/main`)

## Goal

Ship end-to-end encrypted Group Conversations across backend (`svc-groups`, `svc-messaging`, `realtime`, `edge`), shared crypto (`wt-crypto-core` WASM + native UniFFI: multi-member MLS, External Commits, Group Metadata AEAD), encrypted local storage (`StoredGroupState` + `StoredGroupSystemEvent`), client engine (`libs/features/groups`, `libs/client/api`), and UI (`libs/ui/components`, `libs/features/groups`, `libs/features/chat`, `apps/mobile`), verified by a 4-user Playwright E2EE gate (`mobile:groups-e2e`).

## Inventory (existing code modified)

| Existing file / surface | Preserved contract | Change in M7 |
|---|---|---|
| `libs/client/crypto/src/{crypto.ts,crypto-types.ts,crypto.web.ts,crypto.native.ts}` | All M3–M6 Device, KeyPackage, 1:1 MLS, OPRF, Media AEAD, and Call Key exports unchanged | Add multi-member `createGroup`, staged `stageAddMembers`/`stageRemoveMembers`/`stageSelfUpdate`, `mergePendingCommit`/`clearPendingCommit`, `processCommit`, `exportGroupInfo`, `joinGroupByExternalCommit`, `listGroupMembers`/`groupEpoch`/`ownLeafIndex`, and Group Metadata AEAD |
| `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` & `apps/svc-messaging` | All existing 1:1 `MessagingService` RPCs, defaults (`kind = 'dm'`, `epoch = 0`), and `64 KiB` application payload cap unchanged | Add `kind` + `initial_epoch` on `CreateConversation`, `512 KiB` cap on Welcome/Commit payloads, and `403 USE_GROUPS_API` guard blocking direct client `SubmitCommit` on `kind = 'group'` |
| `apps/realtime/src/ws/gateway.ts` | All M4/M6 WS frames and `MAX_TYPING_RECIPIENTS = 64` unchanged | Raise `MAX_FRAME_BYTES` from `128 KiB` to `1 MiB` for 512 KiB group Welcomes/Commits |
| `apps/edge/src/{cors.ts,edge.module.ts,echo.client.ts,main.ts}` | All M3–M6 routes unchanged | Allow `PATCH` in CORS `METHODS`; register `GroupsModule` (`/v1/groups/*`) targeting `svc-groups` (`4209`) |
| `libs/client/api/src/index.ts` | All M3–M6 API clients unchanged | Export `createGroupsApi` |
| `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts}` | All M4 text, M5 media, and M6 call-event persistence unchanged | Add `kind: 'dm' \| 'group'` + optional `group?: StoredGroupState` on `StoredConversation` and optional `systemEvent?: StoredGroupSystemEvent` on `StoredMessage` with additive SQLCipher + IndexedDB migrations |
| `libs/ui/components/src/index.ts` & `apps/ui-kit` | All existing M2/M6 components and snapshots preserved | Add `SystemEventRow` component + stories + light/dark visual snapshots |
| `libs/features/chat/src/{engine.ts,receipts.ts,ui/ConversationListScreen.tsx,ui/ChatScreen.tsx}` | All M4/M5/M6 1:1 chat, media, and call flows unchanged | Wire incoming `commit` envelopes, group Welcome handling (bypassing 1:1 tie-breaker), `group_meta_key`/`group_system` E2EE payloads, per-sender attribution, multi-sender typing (≤ 64 Devices), receipts cap (≤ 32 Accounts), hide 1:1 call buttons on groups, add "New Group" entry point & removed-state banner |
| `apps/mobile/src/app/(app)/_layout.tsx` & `apps/mobile/project.json` | All M3–M6 routes and e2e targets preserved | Add `/groups/new`, `/groups/[id]/info`, `/g/[token]` routes, wire `GroupsEngine`, and add `groups-e2e` target |
| `.github/workflows/ci.yml` | Existing `integration` and `web-e2e` gates preserved | Add `svc-groups` to `integration` and `mobile:groups-e2e` + log dump to `web-e2e` |

## Done criteria

| # | Criterion | Status | Evidence (EXEC / CODE / INFER) |
|---|---|---|---|
| D1 | Multi-member MLS lifecycle, staged Commit + `clearPendingCommit` conflict rollback, `processCommit` self-removal detection, RFC 9420 §12.4.3 External Commit (`exportGroupInfo` + `joinGroupByExternalCommit`), and Group Metadata AEAD match `group-meta-vectors.json` across Rust, web WASM, and native UniFFI; removed member fails to decrypt post-removal ciphertext and rotated metadata | Done | EXEC: S1 (`af1c93b` / merged `1357783`) & S1b (`3874a12` / merged `48b15e0`) Rust + WASM + UniFFI tests and `group-meta-vectors.json` parity; post-removal rotated metadata AEAD rejection re-verified via real `wt_crypto` WASM in `mobile:groups-e2e` |
| D2 | `svc-messaging` (`kind = 'group'`, `initialEpoch`, `512 KiB` Welcome/Commit cap, `403 USE_GROUPS_API` bypass guard) + `realtime` (`1 MiB` WS frame cap) integration tests pass against Postgres + Valkey + Redpanda with zero M4 1:1 regressions | Done | EXEC: S2 (`c298a5a` / merged `c25e95d`) `contracts-proto`, `svc-messaging`, `realtime` lint/test/build; `403 USE_GROUPS_API` bypass block re-verified end-to-end in `mobile:groups-e2e` |
| D3 | `svc-groups` (gRPC `4209`) + `edge` `/v1/groups/*` integration tests against Postgres + Valkey + Redpanda prove Admin-only enforcement (`403 ADMIN_REQUIRED`), 256-Account cap, last-Admin auto-promotion on leave, invite-link preview/External-Commit join/revocation (`410 INVITE_REVOKED`), and `409 EPOCH_CONFLICT` safety without split-brain | Done | EXEC: S3 (`df603ea` / merged `d346c90`) `svc-groups` + `edge` integration specs; `403 ADMIN_REQUIRED`, External Commit join, `410 INVITE_REVOKED`, and last-Admin auto-promotion re-verified live in `mobile:groups-e2e` |
| D4 | `libs/client/api` + `libs/client/store` + `libs/features/groups` + `libs/features/chat` tests prove `#fragment`-only `groupMetaKey` (never sent over HTTP), `EPOCH_CONFLICT` retry loop, group Welcome isolation from 1:1 reconciliation, scale caps (receipts ≤ 32 Accounts, typing ≤ 64 Devices), and additive SQLCipher + IndexedDB migrations | Done | EXEC: S4 (`98c329f` / merged `90e7552`) & S5 (`c24c68a` / merged `1e6089a`) + S6 locking unit test in `libs/features/chat/src/engine.spec.ts` (`features-chat` lint/test/build pass) |
| D5 | 4-user Playwright E2EE gate (`mobile:groups-e2e`) proves: 3-user group creation (title + encrypted avatar) + text/media messaging + reload persistence, Admin member removal + post-removal undecryptability, 4th-user External Commit invite-link preview & join + revocation, Admin promote/demote + bypass block + last-Admin leave succession, and zero plaintext sentinel leak across Postgres, IndexedDB, and all 10 service logs | Done | EXEC: `CI=true NX_DAEMON=false pnpm nx run mobile:groups-e2e --skip-nx-cache` pass (10 real services + 4 Testcontainers + Chromium, log `.workspace/logs/m7-s6-e2e.log`) |
| D6 | M2–M6 regression gates (`ui-kit:{test,coverage,snapshot}`, `mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, `mobile:calls-e2e`), `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, UK/EN i18n parity, and `security-review` pass with 0 open high findings | Done | EXEC: All 6 review findings (2 HIGH, 3 MEDIUM, 1 LOW) fixed with locking tests; `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p svc-groups svc-messaging edge features-groups --skip-nx-cache` and `CI=true NX_DAEMON=false pnpm nx run mobile:groups-e2e --skip-nx-cache` both pass (exit 0, log `.workspace/logs/m7-review-fixes.log`) |

## Open items / follow-ups

- Local iOS Simulator + Android Emulator proof of Group creation, messaging, and Group Info (non-gating in CI, matching M3–M6 policy).
- Revisit externalizing ratchet trees to `svc-media` if real-world Welcome/`GroupInfo` payloads approach `512 KiB` near the 1,280-device ceiling in M9/M10 (recorded exception in `specs/m7-groups/spec.md`).
