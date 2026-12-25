---
status: done
type: build
blocked-by: [none]
size: "18–26 d (7 slices counted, owner calendar days including review; estimates, not measured)"
---

# M7 — Groups: build plan

Spec: `specs/m7-groups/spec.md`. Task file: `specs/m7-groups/task.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0003`, `0004`, `0008`, `0011`, `0013`. Diff base `origin/main`.

## Goal

End-to-end encrypted Group Conversations across iOS, Android, and web: multi-member MLS lifecycle + RFC 9420 §12.4.3 External Commits + Group Metadata AEAD in `wt-crypto-core` (WASM + native UniFFI), `svc-groups` (gRPC `4209`) orchestrating `svc-messaging` (`kind = 'group'` bypass guard + `initialEpoch` alignment + 512 KiB Welcome/Commit/`GroupInfo` cap), `libs/client/store` group persistence, `libs/features/groups` engine + UI (Create Group, Group Info, Invite Link E2EE preview & join), and `libs/features/chat` group chat rendering, verified by a 4-user Playwright E2EE gate (`mobile:groups-e2e`).

### Global constraints (verbatim from the spec)

- Privacy & role authority (`svc-groups`, gRPC `4209`, ADR 0013): stores only opaque `conversationId`, member `accountId`s, `role` (`ADMIN` | `MEMBER`), revocable invite tokens, opaque AEAD `encryptedMetadata`, and latest `GroupInfo` per epoch. Only Admins can add/remove members, promote/demote Admins, edit Group Metadata, or create/revoke invite links. Any member can leave; if the last Admin leaves while members remain, the longest-standing remaining member is auto-promoted to Admin.
- Join flows: Direct add by Admins (MLS `Add` + `Welcome`) plus revocable Group Invite Links backed by MLS External Commits (RFC 9420 §12.4.3).
- Service boundary: Strict one-way dependency `svc-groups → svc-messaging` over internal authenticated gRPC. `svc-messaging` adds `kind` (`dm` | `group`) and rejects direct `edge → svc-messaging` `SubmitCommit` calls on `kind = 'group'` (`403 USE_GROUPS_API`). Regular E2EE application messages continue flowing directly `edge → svc-messaging`.
- E2EE Group Metadata: 32-byte `groupMetaKey` AEAD-encrypts `{ title, description, avatarBlobRef, avatarKey, version }` (AAD: `wisetalk-group-meta-v1 || conversationId || metaVersion_u32_be`); invite links carry `groupMetaKey` in the URL `#fragment` (never sent to server); rotated on member removal or invite-link revocation.
- Scale & payload caps: ≤ 256 Accounts / ≤ 1,280 Devices per Group; receipts enabled ≤ 32 Accounts, typing enabled ≤ 64 Devices, presence hidden in Group headers; Welcome/Commit/`GroupInfo` cap raised to `512 KiB` (`realtime` WS frame cap `1 MiB`; regular `application` Envelopes remain `64 KiB`).
- UI text Ukrainian & English; server errors are codes; no raw token literals; `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`); `pnpm license:check` and `cargo deny check licenses` pass; Metro platform-file `.web.ts`/`.native.ts` files use `import type` from base contract files only.

## Context digest

Inspected directly on `main` (`8cbc461`, 2026-11-28):
- Ports: `edge` HTTP `3105`, `svc-identity` gRPC `4201`, `svc-keys` `4202`, `svc-contacts` `4203`, `svc-messaging` `4204`, `realtime` WS/HTTP `4205`, `svc-media` `4206`, `svc-calls` `4207`, `svc-notifications` `4208`. New `svc-groups` takes gRPC **`4209`** (outside Compose `4100–4119`).
- `apps/svc-messaging/src/conversations/conversations.service.ts`: `createConversation` hardcodes `epoch = 0` while OpenMLS `create_conversation` + `add_members` lands at `epoch = 1`; `submitCommit` holds `SELECT epoch ... FOR UPDATE` and fans out `kind='commit'` to pre-commit members and `kind='welcome'` to added members, but currently allows any member device to submit arbitrary `addMembers`/`removeDeviceIds`.
- `apps/svc-identity/src/schema.ts:79`: `identity.devices.identity_public_key` already stores each Device's raw 32-byte Ed25519 public key (matching OpenMLS `BasicCredential::new(keys.public_key)`), enabling leaf ↔ `(accountId, deviceId)` mapping without changing M4 credentials.
- `apps/svc-messaging/src/messaging.errors.ts:19` & `apps/edge/src/messaging/messaging.controller.ts:13`: `MAX_PAYLOAD_BYTES = 64 * 1024`; `apps/realtime/src/ws/gateway.ts:15,18`: `MAX_FRAME_BYTES = 128 * 1024`, `MAX_TYPING_RECIPIENTS = 64`.
- `libs/features/chat/src/engine.ts:815-817`: incoming `envelope.kind === 'commit'` is a stubbed no-op; `processWelcome` (`:820-876`) currently assumes every Welcome is a 1:1 DM and runs `reconcileConcurrentStart`.
- `apps/svc-calls/src/calls.service.ts:204-214`: enforces 1:1 (`calleeAccountIds.length === 1`), so `ChatScreen` must hide 1:1 call buttons on group conversations until M8.

## Testing seam & tiers

- **Primary acceptance seam:** 4-browser-context Playwright e2e (`apps/mobile/e2e/groups.spec.ts`, target `mobile:groups-e2e`) driving the built web export against all 10 real services (`svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications`, `svc-groups`, `realtime`, `edge`) + Testcontainers Postgres, Valkey, Redpanda, and SeaweedFS.
- **Service integration seam:** Testcontainers Postgres + Valkey + Redpanda specs for `svc-groups`, `svc-messaging`, `realtime`, and `edge`, gated in CI `integration`.
- **Crypto seam:** Rust `cargo test` + web WASM + native UniFFI parity tests locked by `group-meta-vectors.json`.
- **Device tiers (`AGENTS.md`):** Web Playwright + backend/crypto integration gate in CI; native iOS Simulator / Android Emulator group creation, messaging, and Group Info proof captured locally (non-gating in CI, matching M3–M6 policy).

## Slices

Branches: `../wisetalk-wt/m7-<slice>` on `m7/<slice>` off integration branch `m7/groups`.

Waves (disjoint write sets per wave):
`(S1, S2) → (S1b, S3) → S4 → S5 → S6`

---

- **Slice S1: Multi-member MLS lifecycle, External Commits, & Group Metadata AEAD in `wt-crypto-core` + web WASM (`libs/client/crypto`).** Blocked by: None.
  - **User stories:** #1, #2, #3, #5.
  - **Write set:** `libs/client/crypto/core/src/{lib.rs,mls_group.rs,group_meta.rs}`, `libs/client/crypto/core/wasm/src/lib.rs`, `libs/client/crypto/src/{crypto-types.ts,crypto.ts,crypto.web.ts,group.spec.ts}`, `libs/client/crypto/fixtures/group-meta-vectors.json`.
  - **Interfaces:**
    - Consumes: OpenMLS `MlsGroup` (`add_members`, `remove_members`, `self_update`, `merge_pending_commit`, `clear_pending_commit`, `process_message`, `export_group_info`, `join_by_external_commit`, `members`), existing AEAD primitive in `wt-crypto-core`, `zeroize`.
    - Produces:
      - `createGroup(memberKeyPackages: Uint8Array[]): Promise<{ groupId: Uint8Array; epoch: number; welcome?: Uint8Array; groupInfo: Uint8Array }>` (0 initial peers → epoch `0`; ≥ 1 peers → epoch `1` with Welcome + GroupInfo)
      - `stageAddMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Promise<{ commit: Uint8Array; welcome: Uint8Array; groupInfo: Uint8Array; newEpoch: number }>` (stages without merging)
      - `stageRemoveMembers(groupId: Uint8Array, leafIndices: number[]): Promise<{ commit: Uint8Array; groupInfo: Uint8Array; newEpoch: number }>` (stages without merging)
      - `stageSelfUpdate(groupId: Uint8Array): Promise<{ commit: Uint8Array; groupInfo: Uint8Array; newEpoch: number }>` (stages without merging)
      - `mergePendingCommit(groupId: Uint8Array): Promise<{ epoch: number; groupInfo: Uint8Array }>`
      - `clearPendingCommit(groupId: Uint8Array): Promise<void>`
      - `processCommit(groupId: Uint8Array, commitBytes: Uint8Array): Promise<{ epoch: number; removedSelf: boolean; addedLeafIndices: number[]; removedLeafIndices: number[] }>`
      - `exportGroupInfo(groupId: Uint8Array): Promise<Uint8Array>`
      - `joinGroupByExternalCommit(groupInfoBytes: Uint8Array): Promise<{ groupId: Uint8Array; commit: Uint8Array; epoch: number; groupInfo: Uint8Array }>` (stages External Commit; merged on `mergePendingCommit`)
      - `listGroupMembers(groupId: Uint8Array): Promise<Array<{ leafIndex: number; identityPublicKey: Uint8Array }>>`, `groupEpoch(groupId: Uint8Array): Promise<number>`, `ownLeafIndex(groupId: Uint8Array): Promise<number>`
      - `generateGroupMetaKey(): Promise<Uint8Array>`, `encryptGroupMetadata(key, conversationId, metaVersion, plaintext): Promise<Uint8Array>`, `decryptGroupMetadata(key, conversationId, metaVersion, ciphertext): Promise<Uint8Array>` (locked by `group-meta-vectors.json`).
  - **Fact owners:** `wt-crypto-core` is the sole owner of MLS group state transitions, External Commits, and Group Metadata AEAD; zero JS re-implementation.
  - **Inventory rows:** `libs/client/crypto/src/{crypto.ts,crypto-types.ts,crypto.web.ts}` (all M3–M6 exports preserved).
  - **Observable failure:** Local MLS epoch diverges after a rejected `409 EPOCH_CONFLICT` commit, removed member can decrypt post-removal ciphertext or rotated metadata, or External Commit joiner cannot exchange messages with existing members.
  - **Acceptance:**
    - Given Alice, Bob, and Charlie in a group created via `createGroup`, When Alice calls `stageRemoveMembers` for Charlie's leaf, merges, rotates `groupMetaKey`, and encrypts a post-removal message and metadata blob, Then Bob processes the Commit and decrypts both, Charlie detects `removedSelf: true`, and Charlie's direct decrypt attempts on both post-removal ciphertexts fail.
    - Given Alice stages an `addMembers` Commit and calls `clearPendingCommit` (simulating `409 EPOCH_CONFLICT`), When Alice processes Bob's competing Commit and retries, Then Alice's epoch and ratchet tree converge cleanly with Bob.
    - Given `exportGroupInfo` from Alice's group, When Dave calls `joinGroupByExternalCommit`, merges, and Alice/Bob process Dave's External Commit, Then all three exchange E2EE messages on the new epoch.
    - Given `group-meta-vectors.json`, When `encryptGroupMetadata` / `decryptGroupMetadata` runs in Rust and WASM, Then outputs match byte-for-byte and tampering with ciphertext, `conversationId`, or `metaVersion` fails authentication.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/core/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto && cargo deny check licenses`
  - **Device tier:** Rust unit + web WASM (CI).

- **Slice S2: Proto contracts (`groups.proto` + additive `messaging.proto`) & `svc-messaging` / `realtime` group-readiness.** Blocked by: None.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/groups/v1/groups.proto`, `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto`, `libs/contracts/proto/src/**`, `apps/svc-messaging/migrations/**`, `apps/svc-messaging/src/{schema.ts,messaging.errors.ts,conversations/conversations.service.ts,messaging.grpc.ts,messaging.service.spec.ts,messaging.grpc.spec.ts}`, `apps/realtime/src/{ws/gateway.ts,realtime.integration.spec.ts}`.
  - **Interfaces:**
    - Consumes: existing `server-grpc`, `server-kernel` (`ClosingPool`), Drizzle migrations.
    - Produces:
      - `GroupsService` proto (`wisetalk.groups.v1`): `CreateGroup`, `GetGroup`, `ListMyGroups`, `AddMembers`, `RemoveMember`, `LeaveGroup`, `UpdateMemberRole`, `UpdateGroupMetadata`, `SubmitGroupCommit`, `CreateInviteLink`, `RevokeInviteLink`, `PreviewInviteLink`, `JoinByInviteLink`.
      - Additive `messaging.proto` fields: `CreateConversationRequest.{kind, initial_epoch}`, `SubmitCommitRequest.{caller_service}` (or gRPC internal metadata header), plus `USE_GROUPS_API` error code.
      - `messaging.conversations.kind` column (`text not null default 'dm'`, check `in ('dm', 'group')`) and `initial_epoch` honored on `CreateConversation`.
      - Payload limits: `MAX_COMMIT_WELCOME_BYTES = 512 * 1024` for `commitPayload` and `welcomes[].payload` (`MAX_APPLICATION_PAYLOAD_BYTES = 64 * 1024` unchanged); `realtime` `MAX_FRAME_BYTES = 1024 * 1024` (`1 MiB`).
      - Bypass guard: `svc-messaging.SubmitCommit` rejects non-`svc-groups` callers on `kind = 'group'` with `PERMISSION_DENIED` (`USE_GROUPS_API`).
  - **Fact owners:** `svc-messaging` remains the sole owner of per-Conversation epoch locking and Mailbox fan-out; `contracts-proto` is the single source of truth for gRPC schemas.
  - **Inventory rows:** `messaging.proto`, `apps/svc-messaging`, `apps/realtime/src/ws/gateway.ts`.
  - **Observable failure:** Direct `edge → svc-messaging` Commit bypasses Admin checks on a group, first group Commit fails with epoch off-by-one (`0` vs `1`), or >64 KiB group Welcome/Commit fails ingest or WS delivery.
  - **Acceptance:**
    - Given a `kind = 'group'` conversation created with `initialEpoch = 1`, When `SubmitCommit` is called by `svc-groups` with `expectedEpoch = 1` and a 256 KiB Welcome payload, Then it succeeds and advances epoch to `2` and delivers over `realtime` WS.
    - Given the same `kind = 'group'` conversation, When `SubmitCommit` is called without `svc-groups` caller authority (simulating direct `edge` client call), Then `svc-messaging` rejects with `PERMISSION_DENIED` (`USE_GROUPS_API`).
    - Given an `application` Envelope > 64 KiB, When `SendEnvelope` is called, Then it is still rejected with `PAYLOAD_TOO_LARGE`.
    - Given an existing M4 1:1 `CreateConversation` call omitting `kind` and `initialEpoch`, Then it defaults to `kind = 'dm'`, `epoch = 0` with zero regression.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging realtime`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda (CI).

- **Slice S1b: Native UniFFI bindings for Group MLS & Metadata AEAD (`libs/client/crypto`).** Blocked by: S1.
  - **User stories:** #1, #2, #3, #5.
  - **Write set:** `libs/client/crypto/module/rust/src/{lib.rs,surface.rs}`, `libs/client/crypto/src/{crypto.native.ts,crypto.native.spec.ts}`.
  - **Interfaces:**
    - Consumes: `wt-crypto-core` group MLS + External Commit + metadata AEAD functions from S1.
    - Produces: native `crypto.native.ts` parity implementation matching `crypto.ts` and `group-meta-vectors.json`.
  - **Fact owners:** Same single `wt-crypto-core` implementation.
  - **Inventory rows:** `libs/client/crypto/src/crypto.native.ts`.
  - **Observable failure:** Native iOS/Android client fails to serialize/deserialize `GroupInfo`, staged Commits, or `Uint8Array` leaf public keys across the UniFFI `strictByteArrays = true` boundary.
  - **Acceptance:**
    - Given `group-meta-vectors.json` and a 3-device group + External Commit lifecycle run through the UniFFI Rust surface and `crypto.native.spec.ts`, Then all outputs match web WASM byte-for-byte.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/module/rust/Cargo.toml && pnpm nx run-many -t lint test -p client-crypto`
  - **Device tier:** Native Rust UniFFI surface + Jest (CI).

- **Slice S3: `svc-groups` (gRPC `4209`) + `edge` `/v1/groups/*` REST routes + CI `integration` wiring.** Blocked by: S2.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `apps/svc-groups/**` (generated via `@wisetalk/tools:service svc-groups --grpcPort 4209`; includes `src/provision.ts`, Drizzle `migrations/`, schema `groups` / role `svc_groups`, `build-app.mjs ... --copy migrations`), `apps/edge/src/groups/{groups.client.ts,groups.controller.ts,groups.controller.spec.ts}`, `apps/edge/src/{edge.module.ts,echo.client.ts,main.ts}`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: `svc-messaging` (`CreateConversation`, `SubmitCommit`, `ListConversationMembers`), `svc-identity` (`ListAccountDevices` returning active `deviceId` + 32-byte `identityPublicKey`), `server-grpc`, `server-kernel` (`ClosingPool`, OTel), `edge` `AuthGuard`.
    - Produces:
      - `groups` Postgres schema: `groups`, `members`, `invites`, `commit_idempotency` (idempotent on `envelopeId` to prevent split-brain if `svc-messaging` committed prior to a crash/retry).
      - `GroupsService` gRPC on `127.0.0.1:4209` enforcing:
        - Admin-only mutations (`403 ADMIN_REQUIRED`)
        - Size caps: ≤ 256 Accounts / ≤ 1,280 Devices (`400 GROUP_SIZE_LIMIT`)
        - Last-Admin leave rule: auto-promotes longest-standing remaining `MEMBER` to `ADMIN` (closes group if 0 members remain)
        - Invite token lifecycle: SHA-256 `token_hash` only in DB, optional `expiresAt` and `maxUses`, atomic `use_count` increment, `410 INVITE_REVOKED` / `INVITE_EXPIRED`
        - Opaque `encryptedMetadata` (≤ 64 KiB) + monotonic `metaVersion` + `groupInfo` (≤ 512 KiB) per epoch
      - `edge` REST `/v1/groups/*`:
        - `POST /v1/groups`, `GET /v1/groups`, `GET /v1/groups/:id`
        - `POST /v1/groups/:id/members`, `DELETE /v1/groups/:id/members/:accountId`, `POST /v1/groups/:id/leave`
        - `PATCH /v1/groups/:id/members/:accountId/role` (`{ role: 'ADMIN' | 'MEMBER' }`)
        - `PUT /v1/groups/:id/metadata` (`{ expectedMetaVersion, encryptedMetadata }`)
        - `POST /v1/groups/:id/commits` (self-update / key rotation + updated `groupInfo`)
        - `POST /v1/groups/:id/invites`, `DELETE /v1/groups/:id/invites/:inviteId`
        - `GET /v1/groups/invites/:token` (preview: returns opaque `encryptedMetadata`, `metaVersion`, `memberCount`, `groupInfo`, `currentEpoch`)
        - `POST /v1/groups/invites/:token/join` (External Commit join)
        - Note: `edge` CORS adds `PATCH` (`GET, POST, PUT, PATCH, DELETE, OPTIONS`).
  - **Fact owners:** `svc-groups` is the sole authority for Group roles, invite tokens, `encryptedMetadata`, and `GroupInfo`.
  - **Inventory rows:** `apps/edge/src/{cors.ts,edge.module.ts,echo.client.ts,main.ts}`, `.github/workflows/ci.yml`.
  - **Observable failure:** Non-Admin removes a member or edits metadata, revoked invite link still admits a joiner, last Admin leaves an Admin-less group, or `edge` CORS blocks `PATCH` on role updates.
  - **Acceptance:**
    - Given Alice (Admin) and Bob (Member) in a group, When Bob calls `AddMembers`, `RemoveMember`, `UpdateMemberRole`, `UpdateGroupMetadata`, or `CreateInviteLink`, Then `edge` returns `403 ADMIN_REQUIRED`.
    - Given Alice creates an invite link, Dave previews and joins via `POST /v1/groups/invites/:token/join` (External Commit forwarded to `svc-messaging`), Then Dave is persisted as `MEMBER` and `svc-messaging` advances epoch; when Alice revokes the invite, Eve gets `410 INVITE_REVOKED`.
    - Given Alice is the sole Admin with Bob (joined first) and Charlie (joined second), When Alice calls `POST /v1/groups/:id/leave`, Then Bob is atomically promoted to `ADMIN` and Alice is removed from both `svc-groups` and `svc-messaging`.
    - Given two concurrent `AddMembers` calls at the same `expectedEpoch`, Then exactly one succeeds and the second returns `409 EPOCH_CONFLICT` without mutating `groups.members`.
  - **Verify:** `pnpm nx run-many -t lint test build -p svc-groups edge`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda (CI).

- **Slice S4: Client Groups Data Layer (`libs/client/api`, `libs/client/store`, `libs/features/groups` engine, `libs/features/chat` group-commit & payload integration).** Blocked by: S1, S3.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `libs/client/api/src/{groups.ts,groups.spec.ts,index.ts}`, `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts,message-store.native.spec.ts,message-store.web.spec.ts}`, `libs/features/groups/**` (new Nx lib `@wisetalk/features-groups`, tags `type:feature,scope:client`: `src/{engine.ts,engine.spec.ts,invite-url.ts,invite-url.spec.ts,index.ts}`), `libs/features/chat/src/{engine.ts,engine.spec.ts,receipts.ts,receipts.spec.ts}`, `tsconfig.base.json`.
  - **Interfaces:**
    - Consumes: `client-crypto` (S1), `client-api` (`GroupsApi`, `KeysApi`, `MediaApi`), `client-store` (`MessageStore`), `client-realtime` (`RealtimeClient`).
    - Produces:
      - `GroupsApi` in `libs/client/api` covering all `/v1/groups/*` endpoints (including `#fragment` never sent over HTTP).
      - `StoredConversation` additive fields (`kind: 'dm' | 'group'`, `group?: StoredGroupState`) and `StoredMessage.systemEvent?: StoredGroupSystemEvent`, with additive SQLCipher and encrypted IndexedDB migrations preserving M4/M5/M6 data.
      - `GroupsEngine` (`@wisetalk/features-groups`): `createGroup`, `addMembers`, `removeMember` (maps `accountId` → `identityPublicKey` → MLS `leafIndex`, rotates `groupMetaKey`, re-encrypts metadata, broadcasts rotated key), `leaveGroup`, `setMemberRole`, `updateMetadata` (with M5 encrypted avatar upload), `createInviteLink` (appends `#<base64url(groupMetaKey)>`), `revokeInviteLink` (revokes + rotates `groupMetaKey`), `previewInviteLink`, `joinByInviteLink`, and bounded `EPOCH_CONFLICT` retry loop (clear pending commit → drain Mailbox commits → retry up to 3×).
      - `ChatEngine` updates: processes incoming `envelope.kind === 'commit'` (calling `wt-crypto-core.processCommit`, detecting `removedSelf`, refreshing group state from `svc-groups`), distinguishes group Welcomes from 1:1 Welcomes (never runs 1:1 `reconcileConcurrentStart` on groups), handles `group_meta_key` and `group_system` E2EE payloads, tracks per-sender `typingByConversation: Record<string, Record<string, number>>`, suppresses receipts for Groups > 32 Accounts and typing for Groups > 64 Devices.
  - **Fact owners:** `GroupsEngine` is the sole client owner of group lifecycle mutations and invite-link `#fragment` handling; `ChatEngine` remains the sole owner of Mailbox drain and message timeline state.
  - **Inventory rows:** `libs/client/api/src/index.ts`, `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts}`, `libs/features/chat/src/{engine.ts,receipts.ts}`.
  - **Observable failure:** Group Welcome triggers 1:1 tie-breaker reconciliation, `inviteUrl` leaks `#metaKey` in HTTP request path/query, `EPOCH_CONFLICT` corrupts local MLS epoch, or >32-account group spams read receipts.
  - **Acceptance:**
    - Given `createInviteLink` / `previewInviteLink`, Then `#metaKey` appears only in the URL fragment, never in any `fetch` URL/header/body, and `previewInviteLink` decrypts title + avatar locally before join.
    - Given `removeMember` returning `409 EPOCH_CONFLICT` on first attempt, When `GroupsEngine` drains the competing Commit and retries, Then `clearPendingCommit` runs, the retry succeeds, `groupMetaKey` rotates, and the new key is broadcast on the new epoch.
    - Given an incoming `commit` Envelope removing the local Device, When `ChatEngine` processes it, Then `StoredConversation.group.removed` becomes `true` and further sends are blocked locally.
    - Given an existing M6 SQLCipher DB and IndexedDB store, When migrated by `MessageStore`, Then all 1:1 messages/media/call-events remain intact alongside new group conversations and system events.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api client-store features-groups features-chat`
  - **Device tier:** Node/jsdom unit + SQLCipher harness + web WASM crypto (CI).

- **Slice S5: Group UI (`libs/ui/components`, `libs/features/groups/src/ui`, `libs/features/chat/src/ui`, `apps/mobile`, i18n, Storybook snapshots).** Blocked by: S4.
  - **User stories:** #1, #2, #3, #4.
  - **Write set:** `libs/ui/components/src/{SystemEventRow.tsx,SystemEventRow.test.tsx,index.ts}`, `apps/ui-kit/**` (stories + light/dark visual snapshots), `libs/features/groups/src/{ui/CreateGroupScreen.tsx,ui/GroupInfoScreen.tsx,ui/JoinInviteScreen.tsx,ui/*.test.tsx,i18n/{en,uk}.ts,i18n/i18n.spec.ts}`, `libs/features/chat/src/{ui/ConversationListScreen.tsx,ui/ChatScreen.tsx,ui/*.test.tsx,i18n/{en,uk}.ts}`, `apps/mobile/src/{config/groups.ts,app/(app)/groups/new.tsx,app/(app)/groups/[id]/info.tsx,app/(app)/g/[token].tsx,app/(app)/_layout.tsx}`.
  - **Interfaces:**
    - Consumes: `GroupsEngine`, `ChatEngine`, `@wisetalk/ui-components`, `@wisetalk/ui-primitives`.
    - Produces:
      - `SystemEventRow` in `libs/ui/components` (tokens-only, light/dark Storybook snapshots).
      - `CreateGroupScreen` (`testID="create-group-*"`: contact picker, title, description, optional avatar), `GroupInfoScreen` (`testID="group-info-*"`: members + Admin badges, add/remove, promote/demote, edit metadata, invite link create/copy/revoke, leave), `JoinInviteScreen` (`testID="join-invite-*"`: E2EE preview + Join button + revoked/expired state).
      - `ConversationListScreen`: `"New Group"` button (`testID="new-group-button"`), group title + member-count subtitle.
      - `ChatScreen`: Group header (title + `"N members"`, tap navigates to `GroupInfoScreen`, hides 1:1 audio/video call buttons on groups), per-message sender name/avatar resolved from `msg.senderAccountId`, `SystemEventRow` timeline entries, multi-sender typing indicator (`"Alice is typing…"` / `"Alice, Bob are typing…"`), and read-only removed/left banner hiding composer when `removed === true`.
      - Full Ukrainian + English i18n with parity test; zero raw style literals or hard-coded strings.
  - **Fact owners:** UI screens read solely from `GroupsEngine` and `ChatEngine` snapshots.
  - **Inventory rows:** `libs/ui/components/src/index.ts`, `libs/features/chat/src/ui/{ConversationListScreen,ChatScreen}.tsx`, `apps/mobile/src/app/(app)/_layout.tsx`.
  - **Observable failure:** 1:1 call button visible on a group chat (causing `400 INVALID_REQUEST`), all incoming group bubbles show the wrong sender name, removed user can still type in composer, or Ukrainian locale shows missing/English keys.
  - **Acceptance:**
    - Given a group conversation in `ChatScreen`, Then 1:1 call buttons are hidden, header displays group title and member count, each incoming bubble displays its sender's name, and tapping the header opens `GroupInfoScreen`.
    - Given an Admin on `GroupInfoScreen`, Then Add Member, Remove Member, Promote/Demote, Edit Metadata, and Create/Revoke Invite Link controls are visible; given a non-Admin `MEMBER`, Then Admin-only controls are hidden and Leave Group remains available.
    - Given a removed user viewing the group in `ChatScreen`, Then the composer is replaced by the localized read-only removed banner.
    - Given `ui-kit:snapshot` (light & dark) and UK/EN i18n parity tests, Then all pass with zero token-lint violations.
  - **Verify:** `pnpm nx run-many -t lint test build -p ui-components features-groups features-chat mobile && pnpm nx run-many -t test coverage snapshot -p ui-kit`
  - **Device tier:** Jest/RNTL + Storybook Docker Playwright snapshots (CI).

- **Slice S6: 4-User Web E2EE Group Playwright Gate (`mobile:groups-e2e`) + CI Wiring + Security Review + Handoff.** Blocked by: S1b, S5.
  - **User stories:** #1, #2, #3, #4, #5.
  - **Write set:** `apps/mobile/e2e/{groups-stack.ts,groups.config.ts,groups.global-setup.ts,groups.spec.ts}`, `apps/mobile/project.json` (adds `groups-e2e` target with `dependsOn` including `svc-groups:build`), `.github/workflows/ci.yml` (adds `mobile:groups-e2e` + `.workspace/logs/groups-e2e/*.log` failure dump), `specs/m7-groups/{task.md,plan.md,handoff.md}`, `AGENTS.md`.
  - **Interfaces:**
    - Consumes: built `apps/mobile` web export, all 10 services (`svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`, `svc-calls`, `svc-notifications`, `svc-groups`, `realtime`, `edge`), 4 Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`).
    - Produces: CI-gated `mobile:groups-e2e` proving end-to-end group lifecycle, post-removal undecryptability, External Commit invite-link preview & join, link revocation, Admin role enforcement & last-Admin leave succession, persistence across reload, and zero-plaintext sweep across Postgres + IndexedDB + logs.
  - **Fact owners:** Real 10-service stack; zero mocked backend or crypto.
  - **Inventory rows:** `apps/mobile/project.json`, `.github/workflows/ci.yml`, `AGENTS.md`.
  - **Observable failure:** Removed member receives or decrypts post-removal message/title, External Commit joiner cannot decrypt subsequent messages, non-Admin bypasses `svc-groups`, or group title/message sentinel leaks into Postgres, IndexedDB, or service logs.
  - **Acceptance:**
    - Given Alice, Bob, and Charlie signed in across 3 Chromium contexts, When Alice creates `"Weekend Trip"` with encrypted avatar and all three exchange text + M5 image, Then all three decrypt with accurate sender attribution and state survives page reload.
    - Given Alice removes Charlie and sends `"Secret after removal"` + renames group to `"After Removal"`, Then Bob decrypts both, Charlie sees the removed banner and zero new messages, and a direct crypto check confirms Charlie cannot decrypt the post-removal ciphertext or rotated metadata blob.
    - Given Alice creates an invite link, Dave opens `/g/<token>#<metaKey>`, sees `"After Removal"` before joining, joins via External Commit, and exchanges messages with Alice and Bob; when Alice revokes the link, Eve receives `410 INVITE_REVOKED`.
    - Given Bob (Member) attempts Admin actions and direct `POST /v1/conversations/:id/commits`, Then `edge` returns `403 ADMIN_REQUIRED` and `403 USE_GROUPS_API`; when Alice leaves as sole Admin, Bob is promoted to Admin and can edit the group.
    - Given a DB dump of `groups.*` + `messaging.*`, IndexedDB inspection, and all 10 service logs, Then grep for group title, description, and message sentinels returns **zero** matches.
  - **Verify:** `pnpm nx run mobile:groups-e2e && pnpm nx run-many -t lint test build && pnpm license:check && cargo deny check licenses`
  - **Device tier:** Headless Chromium Playwright + 10 real services + Testcontainers (CI).
