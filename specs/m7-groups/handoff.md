# M7 handoff (updated 2026-11-28, after Slice S6)

Read first: `plan.md`, `spec.md`, `task.md`, this file. User language: Ukrainian. Rules: global CLAUDE.md / `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- M7 slices S1–S6 implemented on `m7/groups` (S6 on `m7/s6`):
  - **S1 (`af1c93b` / merged `1357783`):** Multi-member MLS lifecycle (`createGroup`, `stageAddMembers`, `stageRemoveMembers`, `stageSelfUpdate`, `mergePendingCommit`, `clearPendingCommit`, `processCommit` with self-removal detection), RFC 9420 §12.4.3 External Commits (`exportGroupInfo`, `joinGroupByExternalCommit`), `listGroupMembers`/`groupEpoch`/`ownLeafIndex`, and Group Metadata AEAD (`generateGroupMetaKey`, `encryptGroupMetadata`, `decryptGroupMetadata`) in `wt-crypto-core` + web WASM (`libs/client/crypto`), locked by `group-meta-vectors.json`.
  - **S2 (`c298a5a` / merged `c25e95d`):** `wisetalk.groups.v1` proto (`groups.proto`), additive `messaging.proto` (`kind`, `initial_epoch`, `caller_service`), `svc-messaging` `kind = 'group'` bypass guard (`403 USE_GROUPS_API`) + `512 KiB` Welcome/Commit cap (preserving `64 KiB` on `application`), and `realtime` `1 MiB` WS frame cap.
  - **S1b (`3874a12` / merged `48b15e0`):** Native Expo UniFFI bindings and TypeScript adapter (`libs/client/crypto/src/crypto.native.ts`, `libs/client/crypto/module/rust`) matching web WASM byte-for-byte on `group-meta-vectors.json`.
  - **S3 (`df603ea` / merged `d346c90`):** `svc-groups` (gRPC `4209`, schema `groups` / role `svc_groups`, Admin-only `403 ADMIN_REQUIRED`, 256-Account / 1,280-Device caps, last-Admin auto-promotion on leave, SHA-256 invite tokens with `410 INVITE_REVOKED`/`INVITE_EXPIRED`, `commit_idempotency`), `edge` `/v1/groups/*` REST routes + CORS `PATCH`, and `svc-groups` added to CI `integration`.
  - **S4 (`98c329f` / merged `90e7552`):** `libs/client/api` (`GroupsApi`), `libs/client/store` (`StoredGroupState` + `StoredGroupSystemEvent` with additive SQLCipher and encrypted IndexedDB migrations), `@wisetalk/features-groups` (`GroupsEngine` + `#fragment`-only invite URLs + bounded `EPOCH_CONFLICT` retry loop), and `ChatEngine` group Commit/Welcome/`group_meta_key`/`group_system` + scale-capped receipts (≤ 32 Accounts) and typing (≤ 64 Devices).
  - **S5 (`c24c68a` / merged `1e6089a`):** `SystemEventRow` in `libs/ui/components` + light/dark Storybook visual snapshots, `CreateGroupScreen`, `GroupInfoScreen`, `JoinInviteScreen`, UK/EN i18n with parity tests, `ChatScreen` group header/sender attribution/removed banner/hidden 1:1 call buttons, `ConversationListScreen` New Group entry, and Expo routes `/groups/new`, `/groups/[id]/info`, `/g/[token]`.
  - **S6 (`m7/s6`):**
    - Full 10-service (`svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications`, `svc-groups`, `realtime`, `edge`) + 4-Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`) multi-user Chromium Playwright gate `mobile:groups-e2e` (`apps/mobile/e2e/{groups-stack.ts,groups.config.ts,groups.global-setup.ts,groups.spec.ts}`), wired into `apps/mobile/project.json` and `.github/workflows/ci.yml` (`web-e2e` job + `.workspace/logs/groups-e2e/*.log` failure dump).
    - Proves end-to-end: (a) 3-user `"Weekend Trip"` creation + bidirectional E2EE text & M5 image exchange with per-sender attribution surviving reload; (b) Alice removes Charlie → renames to `"After Removal"` & sends `"Secret after removal"` → Bob decrypts both, Charlie sees `chat-removed-banner` + 0 post-removal envelopes + `403 NOT_A_MEMBER` + real `wt_crypto` WASM AEAD rejection on rotated metadata; (c) Alice creates `/g/<token>#<metaKey>` → Dave locally decrypts `"After Removal"` preview with zero `#fragment` HTTP leak, joins via External Commit, exchanges E2EE messages with Alice & Bob, Alice revokes link → unauthorized Eve receives `410 INVITE_REVOKED`; (d) Non-Admin Bob gets `403 ADMIN_REQUIRED` on Admin endpoints & `403 USE_GROUPS_API` on direct `POST /v1/conversations/:id/commits`, Alice promotes/demotes Bob and leaves as sole Admin → Bob is auto-promoted to `ADMIN` and renames group to `"Bob Admin Group"`; (e) zero-plaintext sweep across Postgres (`groups.*`, `messaging.*`), raw sealed IndexedDB (`wisetalk-messages`, `wisetalk-media`), and all 10 service logs.
    - Real 10-service E2E uncovered and fixed two integration bugs in `libs/features/chat` + `apps/mobile`:
      1. `libs/features/chat/src/engine.ts`: `reloadConversation` re-entered `this.enqueue(...)`, so when `onGroupMetaKeyReceived` / `onGroupWelcomeReceived` / `onGroupCommitProcessed` wrote decrypted group metadata via `GroupsEngine.refreshGroup` during a multi-envelope `drainMailbox` batch, the subsequent `group_system`/`text` envelope in the same queue turn read stale in-memory `conv` (`title: ''`) and overwrote `messageStore`. Fixed via `reloadConversationInternal(conversationId)` called synchronously within the same `enqueue` turn immediately after each group hook.
      2. `libs/features/chat/src/engine.ts` + `apps/mobile/src/app/(app)/_layout.tsx` + `apps/mobile/src/config/chat.ts`: incoming `group_system` events (`metadata_updated`, `role_changed`, `member_left`, `member_joined_via_invite`) did not trigger `GroupsEngine.refreshGroup`, so peers never fetched rotated titles/roles after Admin updates. Added `onGroupSystemEventReceived` hook wired to `activeGroups.refreshGroup` + in-place reload, locked with a unit test in `libs/features/chat/src/engine.spec.ts`.

## Verified commands (EXEC on `m7/s6`)
- `CI=true NX_DAEMON=false pnpm nx run mobile:groups-e2e --skip-nx-cache` — pass (23 dependent tasks + 10-service/4-Testcontainer Chromium E2EE gate passed; raw log `.workspace/logs/m7-s6-e2e.log`).
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p features-chat --skip-nx-cache` — pass (including new locking unit test).
- `CI=true NX_DAEMON=false pnpm nx run mobile:lint --skip-nx-cache` — pass.
- `pnpm license:check` — pass.
- `(cd libs/client/crypto/core && cargo deny check licenses)` — pass.
- `git grep -n "new pg.Pool(" -- apps/ libs/ tools/plugin/` — 0 matches (`ClosingPool` / `E2eClosingPool` used everywhere).

## Open / unverified
- Local iOS Simulator + Android Emulator proof of Group creation, messaging, and Group Info (non-gating in CI per M3–M6 policy).
- Full M7 integration-branch regression pass (D6: `ui-kit:{test,coverage,snapshot}`, `mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, `mobile:calls-e2e`, `nx affected -t lint test build`, `security-review`) on `m7/groups` before merging to `main`.

## Gotchas
- `ChatEngine.enqueue` serializes all Mailbox/WS envelope processing: any DI hook (`onGroupWelcomeReceived`, `onGroupMetaKeyReceived`, `onGroupCommitProcessed`, `onGroupSystemEventReceived`) that mutates `MessageStore` externally (via `GroupsEngine.refreshGroup`) MUST be followed by an in-place `reloadConversationInternal(id)` inside the same `enqueue` turn — never rely solely on `onGroupChanged` → `chat.reloadConversation` (which queues behind subsequent envelopes in the same batch).
- `apps/svc-calls` requires `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` env vars at startup even when no LiveKit container is running (`LIVEKIT_URL` defaults to `ws://127.0.0.1:4105`).
- Playwright's CJS TS loader triggers Node's `require(esm)` cycle check when importing `libs/client/crypto/core/wasm/pkg/wt_crypto.js` directly; run direct WASM verification in a short `node --input-type=module` subprocess or in the browser context.
- Always use `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`).

## Next milestone
- Merge `m7/s6` into `m7/groups`, run D6 regression + `security-review` pass, then proceed to M8 (Group Calls).
