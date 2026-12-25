# M7 — Groups

Status: draft (grill-deep, 2026-11-28). Parent: `specs/foundation/spec.md` (M7 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0003`, `0004`, `0008`, `0011`, `0013`.

## Goal

An end-to-end vertical slice for encrypted Group Conversations across iOS, Android, and web: a signed-in person creates an E2EE Group (MLS) with a title, optional description, and optional encrypted avatar; Admins add or remove members, promote or demote other Admins, edit E2EE Group Metadata, and create or revoke shareable Group Invite Links backed by MLS External Commits (RFC 9420 §12.4.3); members exchange E2EE text and M5 Media Blobs with per-sender attribution, timeline system events, and scale-bounded receipts/typing; any member can leave (with automatic longest-standing-member promotion if the last Admin leaves); and removing a member rotates MLS epoch keys and `groupMetaKey` so the removed member's Devices cannot decrypt any subsequent messages or metadata updates.

## Resolved decisions

| Area | Decision |
|---|---|
| Privacy & role authority (`svc-groups`) | Hybrid model (ADR 0013): `svc-groups` (gRPC `4209`) stores opaque `conversationId`, member `accountId`s, `role` (`ADMIN` \| `MEMBER`), revocable invite tokens, opaque AEAD `encryptedMetadata`, and latest `GroupInfo` per epoch. Only Admins can add/remove members, promote/demote Admins, edit Group Metadata, or create/revoke invite links. Any member can leave; if the last Admin leaves while members remain, the longest-standing remaining member is auto-promoted to Admin (if the last member leaves, the group is closed). |
| Join flows | Direct add by Admins (fetching target Devices' KeyPackages from `svc-keys` and committing MLS `Add` + `Welcome`) **plus** revocable **Group Invite Links** backed by **MLS External Commits** (RFC 9420 §12.4.3), allowing offline-capable self-join without an online Admin. |
| Service boundary (`svc-groups` ↔ `svc-messaging`) | Strict one-way dependency `svc-groups → svc-messaging` over internal authenticated gRPC (ADR 0013). All group lifecycle mutations go `edge → svc-groups`, which enforces authorization and calls `svc-messaging` (`CreateConversation` / `SubmitCommit`) under `svc-messaging`'s `FOR UPDATE` epoch lock. `svc-messaging` adds `kind` (`dm` \| `group`) and rejects direct `edge → svc-messaging` `SubmitCommit` calls on `kind = 'group'` (`403 USE_GROUPS_API`). Regular E2EE application Envelopes continue going directly `edge → svc-messaging`. `svc-media`, `svc-calls`, and `realtime` read `svc-messaging` unchanged. |
| E2EE Group Metadata & invite preview | Each Group holds a random 32-byte `groupMetaKey` that AEAD-encrypts `{ title, description, avatarBlobRef, avatarKey, version }` (AAD: `conversationId \|\| version`). `svc-groups` stores only opaque ciphertext + monotonic `metaVersion`. Members receive `groupMetaKey` in an E2EE MLS application message; invite links carry `groupMetaKey` in the URL `#fragment` (never transmitted to the server), enabling instant E2EE invite previews even when all existing members are offline. Removing a member or revoking an invite link rotates `groupMetaKey`, re-encrypts metadata, and broadcasts the new key over the post-removal MLS epoch. |
| Crypto core (`wt-crypto-core` + WASM + UniFFI) | Add full multi-member MLS lifecycle: `createGroup(memberKeyPackages[])`, `stageAddMembers`, `stageRemoveMembers`, `stageSelfUpdate`, `mergePendingCommit`, `clearPendingCommit`, `processCommit` (including self-removal detection), `exportGroupInfo`, `joinGroupByExternalCommit`, `listGroupMembers`, `groupEpoch`, and `encryptGroupMetadata` / `decryptGroupMetadata`. Commits are staged and merged **only after** `svc-groups → svc-messaging` accepts; `409 EPOCH_CONFLICT` clears the pending commit, drains missed Commits, and retries. |
| Epoch alignment & leaf binding | Fix the M4 creation epoch off-by-one by adding optional `initialEpoch` to `svc-messaging.CreateConversation` (default `0` for 1:1 compatibility; `1` when creating a Group with initial members). Map MLS leaf `BasicCredential` (32-byte Ed25519 pubkey) to `(accountId, deviceId)` using `svc-identity.devices.identity_public_key` surfaced through `svc-groups` member lists — zero breaking change to M4 credentials. |
| Group UX & scale caps | Group Chat shows per-message sender name/avatar, timeline system events (created, added, removed, left, promoted/demoted, metadata updated), text + M5 Media Blobs, and hides 1:1 call buttons until M8. Group Info screen supports member list + Admin badges, add/remove, promote/demote, edit title/description/avatar, create/copy/revoke invite link, and leave. **Receipts:** enabled for Groups ≤ 32 Accounts (aggregate ticks), suppressed above 32. **Typing:** enabled up to ≤ 64 Devices (matching `realtime`'s `MAX_TYPING_RECIPIENTS`), suppressed above 64. **Presence:** hidden in Group headers (header shows member count). **Payload cap:** raise Welcome / Commit / `GroupInfo` cap to **512 KiB** (and `realtime` WS frame cap to **1 MiB**); regular `application` Envelopes stay `64 KiB`. |
| Group size ceiling | Enforced at `svc-groups`: ≤ 256 Accounts per Group (foundation spec), ≤ 1,280 member Devices. |
| Verification, CI & i18n | Web Playwright 3+ user E2EE Group gate in CI (`mobile:groups-e2e`) plus backend/crypto integration tests; native iOS/Android proofs captured locally and read back (matching M3–M6 policy). Ukrainian and English for all group UI strings; zero hard-coded strings; all UI built on `libs/ui/*` and Design Tokens. |

## User stories

1. **Create an E2EE Group and exchange messages & media.**
   - *Given* Alice, Bob, and Charlie are signed-in Accounts,
   - *When* Alice creates a Group `"Weekend Trip"` with Bob and Charlie (optionally uploading an encrypted avatar via `svc-media`), and all three exchange text messages and an encrypted image,
   - *Then* all three decrypt every message and the avatar with accurate per-sender attribution, a DB dump of `svc-groups` and `svc-messaging` contains zero occurrences of `"Weekend Trip"` or any message sentinel string, and `svc-messaging` Mailbox holds zero rows after ack.
2. **Admin removes a member — post-removal undecryptability (Foundation DoD #3).**
   - *Given* Alice (Admin), Bob, and Charlie are in a Group,
   - *When* Alice removes Charlie and then sends a new message `"Secret after removal"` and updates the Group title to `"After Removal"`,
   - *Then* Bob decrypts both the new message and the updated title, Charlie's client detects self-removal (shows a read-only "You were removed" banner and disables the composer), `svc-messaging` delivers zero subsequent Envelopes to Charlie's Device, and even if Charlie is fed the raw post-removal MLS ciphertext or re-encrypted metadata blob directly in a crypto test, decryption fails.
3. **Join via revocable Group Invite Link (MLS External Commit).**
   - *Given* Alice (Admin) creates an invite link (`https://wisetalk.wiseland.dev/g/<token>#<metaKey>`) and goes offline,
   - *When* Dave opens the link, previews the decrypted Group title locally before tapping Join, and submits an External Commit,
   - *Then* Dave joins the Group as `MEMBER`, receives subsequent messages from Alice and Bob once they process Dave's External Commit, and if Alice later revokes the invite link, Eve attempting to redeem the revoked link receives `410 INVITE_REVOKED` (or `404`).
4. **Admin role management, bypass prevention & last-Admin leave.**
   - *Given* Alice (Admin) and Bob (Member) are in a Group,
   - *When* Bob attempts to add/remove a member, edit metadata, or call `POST /v1/conversations/:id/commits` directly on `svc-messaging`,
   - *Then* `svc-groups` returns `403 ADMIN_REQUIRED` and `svc-messaging` returns `403 USE_GROUPS_API`.
   - *When* Alice promotes Bob to Admin, or Alice leaves as the sole Admin while Bob and Charlie remain,
   - *Then* Bob becomes Admin (auto-promoted as longest-standing remaining member on last-Admin leave) and can manage the Group.
5. **Concurrent Commit conflict recovery.**
   - *Given* two Admins (Alice and Bob) simultaneously submit Commits against the same `expectedEpoch`,
   - *Then* `svc-messaging` accepts exactly one Commit and rejects the second with `409 EPOCH_CONFLICT`, the losing client clears its staged pending Commit, pulls and processes the winning Commit, and succeeds on retry without corrupting local MLS state.

## Definition of done

Each item is a falsifiable check that can fail.

1. **Crypto & External Commit gate (`libs/client/crypto`).** Rust unit tests + WASM/UniFFI parity tests prove: multi-member `createGroup`, staged `addMembers`/`removeMembers`/`selfUpdate` with `clearPendingCommit` rollback on conflict, `processCommit` self-removal detection, `exportGroupInfo` + `joinGroupByExternalCommit` (RFC 9420 §12.4.3) advancing epoch cleanly, post-removal message & rotated `groupMetaKey` undecryptability, and AEAD tamper rejection on `encryptedMetadata`.
2. **Backend service & authorization gate (`svc-groups`, `svc-messaging`, `edge`, `realtime`).** Integration tests against real Postgres + Valkey + Redpanda prove: `svc-groups` (gRPC `4209`) Admin-only enforcement (`403 ADMIN_REQUIRED`), `svc-messaging` direct-Commit bypass block on `kind = 'group'` (`403 USE_GROUPS_API`), atomic `EPOCH_CONFLICT` retry safety, last-Admin auto-promotion on leave, invite-link creation/redemption/expiry/max-uses/revocation, 256-Account cap enforcement, and 512 KiB Welcome/Commit/`GroupInfo` payload acceptance (with 64 KiB cap preserved on `application` Envelopes).
3. **Zero-plaintext server invariant.** A Postgres dump and service logs from the end-to-end Group test contain **zero** occurrences of the Group title sentinel, description sentinel, or message sentinel strings.
4. **Web E2EE Playwright CI gate (`mobile:groups-e2e`).** Multi-user Chromium Playwright suite proves end-to-end: (a) 3-user Group creation with title + encrypted avatar and bidirectional E2EE messaging + M5 media; (b) Admin removes a member and subsequent messages + rotated title are readable by remaining members and undecryptable / inaccessible to the removed member; (c) 4th user previews and joins via an invite link (External Commit) and exchanges E2EE messages; (d) Admin promotion and last-Admin leave succession; (e) group state persists across page reload in encrypted `MessageStore` with zero plaintext sentinel in IndexedDB.
5. **Local native verification.** iOS Simulator and Android Emulator runs of Group creation, messaging, and Group Info captured and read back locally (matching M3–M6 policy).
6. **Quality, boundaries, licenses, i18n, and security.** `pnpm nx affected -t lint test build` is green with explicit non-empty project list, `enforce-module-boundaries` has zero violations, `pnpm license:check` and `cargo deny check licenses` pass, UK/EN i18n parity test passes, `libs/ui/*` Storybook visual snapshots pass in light & dark, and `security-review` of M7 closes with no open high findings.

## Deliberately does NOT do

- No Group Calls or multi-participant LiveKit E2EE key rotation (M8; 1:1 call buttons are hidden in Group chats).
- No Linked Devices, QR pairing, or multi-device group history transfer (M9; `svc-groups` and `svc-messaging` operate per `deviceId` so M9 inherits multi-device fan-out cleanly).
- No externalized ratchet-tree storage in `svc-media` (embedded ratchet trees fit under the raised `512 KiB` Welcome/`GroupInfo` cap; **recorded exception**: revisit and externalize ratchet trees if real-world Welcome/`GroupInfo` payloads exceed `512 KiB` near the 1,280-device ceiling in M9/M10).
- No message editing, deletion-for-everyone, reactions, replies/threading, polls, `@mentions`, or pinned messages in M7.
- No server-side group search, public group directory, channels/broadcast, or Admin approval queue for invite links.
- No push notifications for group text messages (deferred to M10 hardening; online delivery uses `realtime` WS and offline uses Mailbox drain on reconnect).

## Alternatives considered

- **Plaintext group metadata in `svc-groups`:** simpler invite previews and server queries, but breaks WiseTalk's zero-plaintext privacy posture (ADR 0010–0012). Rejected (ADR 0013).
- **Zero-knowledge client-only role enforcement:** eliminates role state in `svc-groups`, but leaves `svc-messaging` open to unauthorized Commit spam and requires complex client-side fork rejection. Rejected (ADR 0013).
- **Admin approval queue for invite links (instead of External Commits):** smaller `wt-crypto-core` surface, but requires an online Admin to admit every joiner and adds a pending-request state machine. Rejected in favour of RFC 9420 External Commits (ADR 0013).
- **Fold `svc-groups` into `svc-messaging`:** avoids cross-service gRPC orchestration, but violates `specs/foundation/spec.md` service boundaries and mixes role/invite state into the opaque Delivery Service. Rejected (ADR 0013).

## Risks

- **OpenMLS External Commit (`MlsGroup::join_by_external_commit`) across `aarch64`, `arm64`, and `wasm32`:** verify OpenMLS 0.7 API ergonomics for `export_group_info` (with ratchet tree) and `join_by_external_commit`, plus staged commit rollback (`clear_pending_commit`), in Slice 1 before wiring `svc-groups`.
- **Cross-service failure between `svc-messaging.SubmitCommit` and `svc-groups` DB commit:** if `svc-messaging` commits an epoch increment and `svc-groups` crashes before committing its local transaction, membership/epoch could drift. Mitigate with `envelopeId`-keyed idempotency and a reconcile-on-read/retry guard against `svc-messaging.ListConversationMembers`.
- **`ClaimKeyPackage` rate limit on large initial Group creation:** `svc-keys` caps claims at 20/target-device/hour (per target device, not per caller), which is fine for distinct invitees, but `edge` rate limits on bulk `ClaimKeyPackage` calls must allow creating a group of up to 256 Accounts without self-throttling.
- **`GroupInfo` staleness under rapid concurrent Commits:** an External Commit joiner fetching `GroupInfo` at epoch `E` may hit `409 EPOCH_CONFLICT` if another Commit lands at `E+1`; client must handle `EPOCH_CONFLICT` by re-fetching `GroupInfo` and re-running `joinGroupByExternalCommit` (bounded retries, e.g. 3).

## Open questions

None blocking — privacy/role model, External Commit invite links, `svc-groups → svc-messaging` orchestration, opaque AEAD metadata + `#fragment` key, scale caps, and CI verification scope were resolved during `grill-deep` (2026-11-28).

## Next implementation step

Run `plan-build` on this spec to decompose M7 into vertical slices with disjoint write sets, starting with Wave 1: `libs/contracts/proto` (`groups.proto` + additive `messaging.proto` fields) and the OpenMLS multi-member + External Commit + metadata AEAD surface in `libs/client/crypto` (`wt-crypto-core` + WASM + UniFFI).
