---
status: done
type: build
blocked-by: [none]
size: "14–20 d (5 slices counted, owner calendar days including review; estimates, not measured)"
---

# M9 — Multi-device + web + history transfer: build plan

Spec: `specs/m9-multi-device/spec.md`. Task file: `specs/m9-multi-device/task.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0003`, `0007`, `0008`, `0009`, `0011`, `0013`, `0015`. Diff base `origin/main`.

## Goal

Ship multi-device linking (QR + link-code fallback, max 4 Linked Devices per Account), immediate revocation fan-out (`realtime`, `svc-keys`, `svc-messaging`, `svc-notifications`) + MLS leaf removal, 30-day encrypted history transfer via short-lived S3 blobs on `svc-media` with lazy-download media descriptors, multi-device DM/Group synchronization, and a responsive `>= 768px` 2-column web/tablet UI, verified by a 3-context Chromium Playwright E2E gate (`mobile:multi-device-e2e`).

### Global constraints (verbatim from the spec)

- QR linking: Linked Device displays QR (`wisetalk://link?s=<sessionId>&k=<linkSecret>&pk=<identityPublicKey>`) + copyable link-code fallback; `linkSecret` never leaves the two devices; Primary (`slot === 0`) approves and verifies `pk`; slots `1..4` (`409 MAX_DEVICES_REACHED` if full); `120 s` TTL, single-use; `HttpOnly` refresh cookie on web.
- Device revocation: Primary (`slot === 0`) can revoke any Linked Device; Linked Device can only revoke itself; revoking `slot === 0` returns `403 CANNOT_REVOKE_PRIMARY`. `DeviceRevoked` & `AccountReregistered` immediately close WS (`4401`), delete KeyPackages, purge Mailbox rows, and delete push tokens; Primary commits MLS `Remove` across all DMs and Groups; revoked client wipes local stores and returns to `(auth)/`.
- History transfer: last 30 days (`sentAt >= now - 30d`), 64 KiB chunked AES-256-GCM + SHA-256 (`encryptMediaBlob`), short-lived S3 blob on `svc-media` (`15 min` TTL, deleted on `AckTransferBlob`), AEAD-sealed manifest using `linkSecret`, lazy-download media descriptors, async with progress + retry (never blocks live messaging).
- Multi-device MLS & chat: never classify DM vs Group by `mlsMembers.length > 2`; own-account echoes are `isOutgoing: true` with no unread increment and no delivered receipt; read state syncs across own devices; non-admin Group members can add/remove only their own Account's devices (`AddOwnDevice`/`RemoveOwnDevice`).
- UI & engineering invariants: responsive 2-column split-pane on `>= 768px` (`supportsTablet: true`), phone `< 768px` unchanged; Ukrainian & English UI strings; server errors are codes; no raw token literals; `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`); `pnpm license:check` and `cargo deny check licenses` pass; Metro `.web.ts`/`.native.ts` files use `import type` from base contract files only.

## Context digest

Inspected directly on `main` (`0341d6d`, 2026-12-01):
- `apps/svc-identity/src/schema.ts:69-89`: `identity.devices` already models `slot BETWEEN 0 AND 4` (`MAX_DEVICES = 5`) with partial unique index `devices_account_slot_uq` on `(account_id, slot) WHERE revoked_at IS NULL`.
- `apps/svc-identity/src/identity.grpc.ts:93-101`: `RevokeDevice` currently accepts only `device_id` with **no caller authorization** and no Primary-revocation guard.
- `apps/realtime/src/realtime.module.ts:26-45`: has **no Kafka consumer**; `DeviceRevoked` currently has **zero consumers** across the entire repo (violating ADR 0008). `svc-keys` consumes only `AccountReregistered`, not `DeviceRevoked`.
- `apps/svc-groups/src/groups.service.ts:474,792-836`: `AddMembers` requires `ADMIN`; `SubmitGroupCommit` hardcodes `addMembers: [], removeDeviceIds: [], welcomes: []`. Non-admin members cannot add or remove their own Linked Devices.
- `apps/svc-media/src/media.service.ts:22-99`: `InitUpload` and `GetDownloadUrl` authorize strictly via `svc-messaging.CheckMembership(conversationId, deviceId)`.
- `libs/client/store/src/{secret-store,message-store,media-cache}.web.ts`: encrypted WebCrypto AES-GCM-256 IndexedDB persistence already works across page reloads; `message-store.native.ts:232-345` opens/closes SQLCipher DB per `saveMessage` call (needs single-transaction `importHistoryBatch`).
- `libs/features/chat/src/engine.ts:966-969`: `processWelcome` classifies `mlsMembers.length > 2` as `isGroup = true` (breaks multi-device DMs); `engine.ts:1192-1277` hardcodes `isOutgoing: false`, increments `unreadCount`, and sends `delivered` receipt even when `senderAccountId === this.accountId`; `engine.ts:757-759` skips read sync when `readReceipts === false`.
- `libs/features/groups/src/engine.ts:268-274`: `createGroup` skips `member.accountId === this.accountId` (excludes creator's own Linked Devices).
- `apps/mobile/app.json:11`: `supportsTablet: false`; `apps/mobile/src/app/(app)/_layout.tsx` uses single-column `<Stack>`; no `libs/features/devices` package, no QR library installed.

## Testing seam & tiers

- **Primary acceptance seam:** 3-browser-context Playwright E2E (`apps/mobile/e2e/multi-device.spec.ts`, target `mobile:multi-device-e2e`) driving the built web export (Alice Primary, Alice Linked Web at `1280x800`, Bob) against all 10 real services + 4 Testcontainers (Postgres, Valkey, Redpanda, SeaweedFS).
- **Service integration seam:** Testcontainers Postgres + Valkey + Redpanda + SeaweedFS specs for `svc-identity`, `svc-groups`, `svc-media`, `svc-keys`, `svc-messaging`, `svc-notifications`, `realtime`, and `edge`.
- **Client engine seam:** Vitest/Jest tests in `libs/client/api`, `libs/client/store`, `libs/features/chat`, `libs/features/groups`, `libs/features/devices`, plus `ui-kit` Storybook visual snapshots.
- **Device tiers (`AGENTS.md`):** Web Playwright + backend/client integration gate in CI; native physical-device camera QR scanning stays local/non-gating in CI.

## Slices

Branches: `../wisetalk-wt/m9-<slice>` on `m9/<slice>` off integration branch `m9/multi-device`.

Waves:
`S1 → S2 → S3 → S4 → S5`

---

- **Slice S1: Contracts (`identity.proto`, `groups.proto`, `media.proto`) + Revocation Event Fan-out (`realtime`, `svc-keys`, `svc-messaging`, `svc-notifications`, `client-realtime`).** Blocked by: None.
  - **User stories:** #1, #3, #4, #5.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/{identity,groups,media}/v1/*.proto`, `libs/contracts/proto/src/**`, `apps/realtime/src/{realtime.module.ts,ws/auth.ts,ws/gateway.ts,revocation/revocation.consumer.ts,revocation/revocation.consumer.spec.ts,devices/device-events.ts}`, `libs/client/realtime/src/{protocol.ts,protocol.spec.ts,client.ts,client.spec.ts}`, `apps/svc-keys/src/consumers/{account-reregistered.ts,account-reregistered.spec.ts}`, `apps/svc-messaging/src/{messaging.messaging.ts,consumers/device-revoked.consumer.ts,consumers/device-revoked.consumer.spec.ts}`, `apps/svc-notifications/src/{notifications.messaging.ts,consumers/device-revoked.consumer.ts,consumers/device-revoked.consumer.spec.ts}`.
  - **Interfaces:**
    - Produces:
      - `identity.proto`: `DeviceRole` (`PRIMARY=1`, `LINKED=2`), `DeviceInfo` (including `bytes identity_public_key`), `ListMyDevices`, `CreateLinkSession`, `ApproveLinkSession`, `CompleteLinkSession` (returns `status: PENDING | APPROVED`), `PublishHistoryReady`, `GetHistoryReady`, caller-authorized `RevokeDeviceRequest` (`caller_account_id`, `caller_device_id`, `target_device_id`), error codes `MAX_DEVICES_REACHED`, `LINK_SESSION_EXPIRED`, `LINK_SESSION_NOT_FOUND`, `LINK_KEY_MISMATCH`, `PRIMARY_DEVICE_REQUIRED`, `CANNOT_REVOKE_PRIMARY`.
      - `groups.proto`: `AddOwnDevice`, `RemoveOwnDevice` RPCs (taking `conversation_id`, `actor_account_id`, `actor_device_id`, `target_device_id`, `expected_epoch`, `commit_payload`, `welcome_payload` / `group_info`, `envelope_id`).
      - `media.proto`: `InitTransferUpload`, `GetTransferDownloadUrl`, `AckTransferBlob` RPCs (scoped by `account_id`, `owner_device_id`, `target_device_id`, `transfer_id`).
      - `realtime` + `client-realtime`: Kafka consumer for `DeviceRevoked` & `AccountReregistered` writes Valkey `revoked:device:<deviceId>` (`16 min` TTL) and publishes `revoked:<deviceId>` → `WsGateway` sends `{ type: 'auth.revoked', reason }` and closes socket with code `4401`; `WsAuthService` checks `revoked:device:<deviceId>` on handshake (rejecting reconnect with `4401`); allowlist & typed parsers for `auth.revoked`, `device.linked`, `device.history_ready`, `device.revoked` on `device:<deviceId>`; `RealtimeClient` suppresses reconnect on `auth.revoked` and exposes `addDeviceListener` + `onAuthRevoked`.
      - `svc-keys`, `svc-messaging`, `svc-notifications`: Kafka consumers for `DeviceRevoked` (& `AccountReregistered`) deleting KeyPackages, Mailbox rows, and push tokens for each revoked `device_id`.
  - **Fact owners:** `contracts-proto` owns all gRPC/event schemas; `realtime` owns active WS disconnection and handshake revocation check; `svc-keys`/`svc-messaging`/`svc-notifications` each own cleanup of their own tables on revocation.
  - **Inventory rows:** `identity.proto`, `groups.proto`, `media.proto`, `realtime`, `client-realtime`, `svc-keys`, `svc-messaging`, `svc-notifications`.
  - **Observable failure:** A revoked device stays connected to `realtime` or reconnects with its unexpired JWT for up to 15 minutes, enters a `4401` reconnect loop in `RealtimeClient`, its unclaimed KeyPackages remain claimable by peers, its Mailbox rows linger until 30-day TTL, or `realtime` silently drops `auth.revoked`/`device.linked`/`device.history_ready` frames.
  - **Acceptance:**
    - Given a WebSocket client authenticated as `deviceB`, When `wisetalk.identity.v1.DeviceRevoked(deviceB)` is published to Redpanda, Then `realtime` delivers `{ type: 'auth.revoked' }` and closes `deviceB`'s socket with code `4401` within 2 s, a reconnect attempt with `deviceB`'s unexpired JWT is rejected with `4401`, `RealtimeClient` does not schedule a reconnect, and `deviceA`'s socket stays open.
    - Given `deviceB` has published KeyPackages in `svc-keys`, undelivered Mailbox rows in `svc-messaging`, and push tokens in `svc-notifications`, When `DeviceRevoked(deviceB)` is published, Then all three services delete `deviceB`'s rows while leaving `deviceA`'s rows untouched.
    - Given a WS client subscribed to `device:<deviceId>`, When `device.linked`, `device.history_ready`, and `device.revoked` frames are published on Valkey, Then `realtime` forwards them and `client-realtime` delivers them to `addDeviceListener` without dropping.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto realtime client-realtime svc-keys svc-messaging svc-notifications`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda (CI).

- **Slice S2: Backend Linking, Authorized Device Management, Own-Device Group Sync, & Transfer Blobs (`svc-identity`, `svc-groups`, `svc-media`, `edge`).** Blocked by: S1.
  - **User stories:** #1, #3, #4, #5.
  - **Write set:** `apps/svc-identity/src/{linking/linking.service.ts,linking/linking.service.spec.ts,session/session.service.ts,accounts/accounts.service.ts,identity.grpc.ts,identity.grpc.spec.ts,identity.module.ts}`, `apps/svc-groups/src/{groups.service.ts,groups.grpc.ts,groups.service.spec.ts}`, `apps/svc-media/migrations/0002_transfer_blobs.sql`, `apps/svc-media/src/{schema.ts,transfer.service.ts,transfer.service.spec.ts,media.grpc.ts,ttl-sweeper.ts,media.module.ts}`, `apps/edge/src/{auth/auth.guard.ts,auth/auth.guard.spec.ts,identity/identity.client.ts,devices/devices.controller.ts,devices/devices.controller.spec.ts,groups/groups.client.ts,groups/groups.controller.ts,media/media.client.ts,media/transfers.controller.ts,media/transfers.controller.spec.ts,edge.module.ts}`.
  - **Interfaces:**
    - Consumes: S1 proto contracts, Valkey (`link:session:<id>`, `revoked:device:<deviceId>`, `device:<deviceId>`), SeaweedFS S3, `svc-messaging.SubmitCommit` & `ListConversationMembers`.
    - Produces:
      - `svc-identity`: `CreateLinkSession` (`120 s` TTL in Valkey, returns `sessionId` + `pollSecret`), `ApproveLinkSession` (verifies approver `slot === 0`, `identityPublicKey` match, `< 5` active devices, allocates lowest free slot `1..4`, inserts `identity.devices`, publishes `device.linked` to Primary), `CompleteLinkSession` (constant-time `timingSafeEqual` on `pollSecret`; returns `PENDING` without deleting while awaiting approval; atomically consumes via Valkey Lua/GETDEL once `APPROVED` and issues JWT + refresh token), `PublishHistoryReady` / `GetHistoryReady` (opaque sealed manifest in Valkey `15 min` TTL + `device.history_ready` WS push), `ListMyDevices` (including `identity_public_key`), and authorized `RevokeDevice` (Primary revokes any Linked Device; Linked Device revokes self only; revoking `slot === 0` throws `CANNOT_REVOKE_PRIMARY`; writes Valkey `revoked:device:<deviceId>` `16 min` TTL and publishes `device.revoked` to Primary).
      - `svc-groups`: `AddOwnDevice` (verifies `actorAccountId` is active member and `targetDeviceId` belongs to `actorAccountId` via `svc-identity.ListAccountDevices`) & `RemoveOwnDevice` (verifies `actorAccountId` is active member and `targetDeviceId` belongs to `actorAccountId` via `svc-messaging.ListConversationMembers` so already-revoked devices can still be removed after self-logout), forwards MLS Commit + `Welcome` / `removeDeviceIds` to `svc-messaging.SubmitCommit`, updates `GroupInfo`.
      - `svc-media`: `media.transfer_blobs` table (`15 min` TTL, sweeper deletes expired S3 objects), `InitTransferUpload` (owner = Primary), `GetTransferDownloadUrl` (target = Linked Device only, `403` for any other device), `AckTransferBlob` (target = Linked Device, immediately deletes S3 object + row).
      - `edge`: `AuthGuard` checks Valkey `revoked:device:<deviceId>` and returns `401 DEVICE_REVOKED` for revoked devices even before JWT expiry; `DevicesController` (`/v1/devices`, `/v1/devices/:id`, `/v1/devices/link/sessions*` — setting `HttpOnly` refresh cookie on `CompleteLinkSession` when `X-Client-Type: web`, IP rate-limiting `POST /v1/devices/link/sessions`, using explicit domain refusal map rather than `upstreamFailure`), `POST /v1/groups/:id/devices/{add,remove}` (explicit domain refusal map), and `TransfersController` (`/v1/transfers/init`, `/v1/transfers/:id/download-url`, `/v1/transfers/:id/ack`).
  - **Fact owners:** `svc-identity` owns device slots, linking sessions, revocation markers, and revocation authority; `svc-groups` owns Group own-device membership sync; `svc-media` owns short-lived transfer blob storage and deletion.
  - **Inventory rows:** `apps/svc-identity`, `apps/svc-groups`, `apps/svc-media`, `apps/edge`.
  - **Observable failure:** A Linked Device links a 5th device or revokes the Primary Device, a revoked device keeps calling `edge` for 15 minutes with its unexpired JWT, a MITM substitutes `identityPublicKey` during QR approval, polling `CompleteLinkSession` before approval deletes the session, a non-admin cannot add/remove their own tablet in a Group (or Primary cannot remove a self-logged-out device), another device downloads someone else's history transfer blob, or S3 transfer blobs linger after ack.
  - **Acceptance:**
    - Given a pending link session created by Linked Web (`X-Client-Type: web`), When Linked Web polls `CompleteLinkSession` before approval, Then it returns `{ status: 'pending' }` without consuming the session; when Primary (`slot = 0`) approves with matching `identityPublicKey` and Linked Web completes with `pollSecret`, Then Linked Web gets `slot = 1`, access JWT, and `Set-Cookie: wt_refresh=...; HttpOnly`, while a second `CompleteLinkSession` returns `404 LINK_SESSION_NOT_FOUND` and a mismatched `identityPublicKey` returns `409 LINK_KEY_MISMATCH`.
    - Given an Account with 4 Linked Devices (`slots 1..4`), When Primary tries to approve a 5th, Then `edge` returns `409 MAX_DEVICES_REACHED`; when a Linked Device tries to approve a link or revoke `slot = 0` or revoke another Linked Device, Then `edge` returns `403` (never `502`).
    - Given a revoked device with a still-unexpired access JWT, When it calls `GET /v1/devices`, Then `edge` `AuthGuard` returns `401 DEVICE_REVOKED`.
    - Given Bob is a non-admin (`MEMBER`) of a Group, When Bob calls `POST /v1/groups/:id/devices/add` for Bob's Linked Device and later `POST /v1/groups/:id/devices/remove` after that Linked Device is revoked, Then both succeed and update `GroupInfo`; when Bob tries to add/remove Alice's device, Then `edge` returns `403`.
    - Given Primary uploads an encrypted transfer blob for `deviceB`, When `deviceC` calls `GetTransferDownloadUrl`, Then `svc-media` returns `403`; when `deviceB` downloads and calls `AckTransferBlob`, Then the S3 object and `transfer_blobs` row are immediately deleted (`HeadObject` fails).
  - **Verify:** `pnpm nx run-many -t lint test build -p svc-identity svc-groups svc-media edge`
  - **Device tier:** Node + Testcontainers Postgres, Valkey, Redpanda, SeaweedFS (CI).

- **Slice S3: Client Multi-Device Engine, 30-Day History Transfer, & Batch Store (`libs/client/api`, `libs/client/store`, `libs/features/auth`, `libs/features/chat`, `libs/features/groups`, `libs/features/devices`).** Blocked by: S2.
  - **User stories:** #1, #2, #4, #5.
  - **Write set:** `libs/client/api/src/{devices.ts,devices.spec.ts,transfers.ts,transfers.spec.ts,groups.ts,index.ts}`, `libs/client/store/src/{secret-store.ts,secret-store.native.ts,secret-store.web.ts,message-store.ts,message-store.native.ts,message-store.web.ts,message-store.spec.ts}`, `libs/features/auth/src/{auth-service.ts,auth-service.spec.ts}`, `libs/features/chat/src/{engine.ts,engine.spec.ts,payload.ts,ui/ContactsScreen.tsx}`, `libs/features/groups/src/{engine.ts,engine.spec.ts}`, `libs/features/devices/{project.json,tsconfig*.json,package.json,src/index.ts,src/link-uri.ts,src/history-archive.ts,src/devices-engine.ts,src/devices-engine.spec.ts}` (new Nx lib tagged `type:feature`, `scope:client`, zero imports from other `features/*`), `tsconfig.base.json`.
  - **Old types (audit required):** Search `peerDeviceId` and `mlsMembers.length > 2` across `libs/client/store`, `libs/features/chat`, `libs/features/groups`, and `apps/mobile` (including `apps/mobile/src/app/(app)/groups/new.tsx` and `apps/mobile/src/app/(app)/groups/[id]/info.tsx` in S4) — every hit must support multi-device DMs (`peerDeviceIds` array + `kind` classification) so a 3+ leaf DM is never misclassified as a Group, own-Primary DM Welcomes never collapse into one thread, and sibling devices are never dropped on DM/Group creation or typing.
  - **Interfaces:**
    - Consumes: `DevicesApi`, `TransfersApi`, `GroupsApi.{addOwnDevice,removeOwnDevice}`, `client-crypto.{generateDevice,encryptMediaBlob,decryptMediaBlob,encryptMediaChunk,decryptMediaChunk}`, `MessageStore.{exportHistoryWindow,importHistoryBatch}`, `SecretStore`, `MlsStateStore.{save,load,clear}`, `MediaCache`, `RealtimeClient`, and an injected `ConversationSyncDelegate` (wired in `apps/mobile` to `AuthService`, `ChatEngine`, `GroupsEngine` — preserving zero feature-to-feature imports per `specs/foundation/spec.md:77`).
    - Produces:
      - `MlsStateStore.clear()` on both native SQLCipher and web IndexedDB; `MessageStore.exportHistoryWindow(sinceMs: number)` (returns conversations + messages with `sentAt >= sinceMs`, excluding `> 30d`), `MessageStore.importHistoryBatch(conversations, messages)` (single atomic transaction on SQLCipher & IndexedDB, idempotent by `messageId`), `StoredConversation.peerDeviceIds?: string[]`.
      - `AuthService`: `adoptLinkedSession({ accountId, deviceId, slot, accessToken, refreshToken, keys })` (transitions `status` to `'signedIn'` and persists `'device'` key) and `clearSession()` (clears in-memory access token, `DEVICE_KEY`, transitions `status` to `'signedOut'`).
      - `ChatEngine`: fixes DM vs Group classification (by `kind`/distinct `accountId`s); fixes own-Primary DM `Welcome` (`senderAccountId === this.accountId` skips `reconcileConcurrentStart` and resolves `peerAccountId`/`peerDeviceIds` via `ListConversationMembers`, never `envelope.senderDeviceId`); fixes own-account echo (`senderAccountId === this.accountId` → `isOutgoing: true`, no unread bump, no delivered receipt); adds `self_read_sync` payload clearing `unreadCount` on own sibling devices regardless of peer `readReceipts` privacy setting; adds `addOwnDeviceToDms(deviceId)` & `removeOwnDeviceFromDms(deviceId, identityPublicKey)` (mapping `identityPublicKey → leafIndex` with `EPOCH_MISMATCH` sync-and-retry); fans out DM typing & creation to all peer + own devices.
      - `GroupsEngine`: includes own sibling devices in `createGroup`; adds `addOwnDeviceToGroup(conversationId, deviceId)` & `removeOwnDeviceFromGroup(conversationId, deviceId, identityPublicKey)` (with `EPOCH_MISMATCH` retry).
      - `DevicesEngine`: `listDevices()`, `startLinking(deviceName)` (creates session, builds `wisetalk://link?...` URI, polls `CompleteLinkSession` until `APPROVED`, calls `adoptLinkedSession`, publishes KeyPackages, receives & unseals manifest `{ blobId, blobKey, salt, sha256, chunkSize, ciphertextSizeBytes }` via `decryptMediaChunk`, downloads & decrypts 30-day archive via `decryptMediaBlob`, calls `importHistoryBatch` + `AckTransferBlob`), `approveLinkUri(uri)` (Primary approves, waits for Linked Device KeyPackages, invokes `ConversationSyncDelegate.addOwnDevice`, exports & encrypts 30-day archive via `encryptMediaBlob`, uploads transfer blob, seals manifest with `linkSecret` via `encryptMediaChunk` + deterministic salt, publishes manifest), `unlinkDevice(deviceId)` (commits MLS `Remove` via `ConversationSyncDelegate.removeOwnDevice` + calls `DevicesApi.revokeDevice`), Primary `device.revoked` listener (commits MLS `Remove` when a Linked Device self-logs-out), `retryHistorySync(deviceId)`, and idempotent `handleDeviceRevoked()` (calls `clearSession()`, `MlsStateStore.clear()`, `MessageStore.clear()`, `MediaCache.clear()`).
  - **Fact owners:** `DevicesEngine` owns linked device roster, linking/history-transfer state machine, and revocation wipe; `AuthService` owns session status & access token; `MessageStore` owns local conversation/message persistence; `ChatEngine` & `GroupsEngine` own MLS conversation epoch transitions.
  - **Inventory rows:** `libs/client/api`, `libs/client/store`, `libs/features/auth`, `libs/features/chat`, `libs/features/groups`, `libs/features/devices`.
  - **Observable failure:** A 3-leaf DM renders as a Group, multiple own-Primary DM Welcomes collapse into one conversation, an own-device reply increments unread count and triggers a delivered receipt, `> 30 day` messages leak into the transfer archive, manifest decryption fails due to missing `salt` or Hermes lacking WebCrypto, bulk import clobbers live messages arrived during transfer, or a revoked Linked Device stays `'signedIn'` or retains decrypted messages in IndexedDB.
  - **Acceptance:**
    - Given a DM with 3 MLS leaves (Alice Primary, Alice Linked, Bob) and a second DM with Carol, When Alice Linked processes both own-Primary `Welcome`s and Bob sends a text, Then `ChatEngine` keeps Bob and Carol as two separate `kind: 'dm'` conversations with correct `peerAccountId`s; when Alice Linked replies, Alice Primary stores it with `isOutgoing: true`, `unreadCount: 0`, and sends `0` delivered receipts.
    - Given Primary has messages from 5 days ago and 45 days ago, When `exportHistoryWindow(now - 30d)` runs and `DevicesEngine` encrypts (`encryptMediaBlob`), seals the manifest (`encryptMediaChunk` with `blobKey`, `salt`, `sha256`, `chunkSize`), uploads, downloads, unseals, and calls `importHistoryBatch`, Then only messages `<= 30 days` are imported, existing live messages are preserved, and `AckTransferBlob` is called.
    - Given Alice Primary unlinks `deviceB` (or `deviceB` self-logs-out and Primary receives `device.revoked`), Then Primary commits MLS `Remove` across active DMs and Groups using `deviceB`'s `identityPublicKey`; when `deviceB` receives `auth.revoked`, `handleDeviceRevoked()` transitions `AuthService` to `'signedOut'` and clears `SecretStore`, `MlsStateStore`, `MessageStore`, and `MediaCache` idempotently.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api client-store features-auth features-chat features-groups features-devices`
  - **Device tier:** Node / Vitest / Jest (CI).

- **Slice S4: UI Components (`QrCode`, `DeviceListItem`), Linking & Devices Screens, & Responsive Web/Tablet Split-Pane (`libs/ui/components`, `apps/ui-kit`, `libs/features/devices`, `apps/mobile`).** Blocked by: S3.
  - **User stories:** #1, #3, #4, #6.
  - **Write set:** `package.json`, `pnpm-lock.yaml` (add `qrcode` + `@types/qrcode`, MIT), `libs/ui/components/src/{QrCode.tsx,DeviceListItem.tsx,index.ts}`, `apps/ui-kit/src/stories/{QrCode.stories.tsx,DeviceListItem.stories.tsx}`, `apps/ui-kit/__snapshots__/**`, `libs/features/devices/src/{context.tsx,i18n.ts,i18n.spec.ts,ui/LinkDeviceAuthScreen.tsx,ui/LinkedDevicesScreen.tsx}`, `libs/features/chat/src/ui/PrivacySettingsScreen.tsx` (add "Linked Devices" navigation row), `apps/mobile/{app.json,src/app/(auth)/phone.tsx,src/app/(auth)/link.tsx,src/app/(app)/_layout.tsx,src/app/(app)/home.tsx,src/app/(app)/devices.tsx,src/app/(app)/settings.tsx,src/app/(app)/groups/new.tsx,src/app/(app)/groups/[id]/info.tsx,src/config/devices.ts}`.
  - **Interfaces:**
    - Consumes: `DevicesProvider`, `ui/tokens`, `ui/primitives`, `ConversationListScreen`, `ChatScreen`.
    - Produces:
      - `QrCode` (pure SVG via `qrcode` matrix + `react-native-svg` on native/web, tokenized foreground/background, accessible label) and `DeviceListItem` (name, Primary/Linked badge, created date, "Current" tag, Unlink action) + Storybook light/dark visual snapshots.
      - `LinkDeviceAuthScreen` (`(auth)/link`): renders `QrCode`, copyable link-code box (`testID="link-code-value"`), expiry countdown + auto-refresh, and live linking / history-sync progress banner; reachable via "Link a device" button on `(auth)/phone`.
      - `LinkedDevicesScreen` (`(app)/devices`): lists active devices, Primary-only "Link a device" flow (pasteable link-code input on web/dev + native QR scanner hook, `409 MAX_DEVICES_REACHED` localized error), and "Unlink" / "Log out" confirmation sheet.
      - Responsive 2-column split-pane in `apps/mobile/src/app/(app)/_layout.tsx`: when `width >= 768px`, renders persistent `ConversationListScreen` rail on the left (`320px`) and `<Slot />` detail pane on the right, while `(app)/home.tsx` renders an empty-state placeholder ("Select a conversation") on `>= 768px` (avoiding duplicate `ConversationListScreen`); when `width < 768px`, preserves existing single-column `<Stack>` and `<ConversationListScreen />`. `supportsTablet: true` in `apps/mobile/app.json`.
      - `groups/new.tsx` & `groups/[id]/info.tsx` pass `conv.peerDeviceIds ?? [conv.peerDeviceId]` so peers' Linked Devices are included when creating Groups or adding members from DMs.
      - `DevicesProvider` wired in `(app)/_layout.tsx` (injecting `ConversationSyncDelegate` bound to `AuthService`, `ChatEngine`, `GroupsEngine`) listening to `realtime` `auth.revoked` and `edge` `401 DEVICE_REVOKED` → `handleDeviceRevoked()` → redirect to `(auth)/phone`.
      - Full Ukrainian & English i18n parity (`i18n.spec.ts`).
  - **Fact owners:** `DevicesProvider` owns UI device-list and linking/sync state; `(app)/_layout.tsx` owns responsive viewport breakpoint (`>= 768px`).
  - **Inventory rows:** `libs/ui/components`, `apps/ui-kit`, `libs/features/devices`, `apps/mobile`.
  - **Observable failure:** QR code fails to render on web or dark mode, wide desktop browser renders two side-by-side `ConversationListScreen`s on `/home` or a stretched single column, phone layout regresses, or UK/EN keys drift.
  - **Acceptance:**
    - Given `ui-kit` Storybook runs light and dark visual snapshots for `QrCode` and `DeviceListItem`, Then all snapshots pass with zero raw token lint violations.
    - Given a viewport of `1280x800` (`>= 768px`), When `(app)/home` is open, Then the left rail shows `ConversationListScreen` once and the right pane shows the empty-state prompt; when `(app)/chat/[id]` is open, both the conversation list rail and active chat pane render simultaneously; at `390x844`, only the active stack screen renders.
    - Given `libs/features/devices/src/i18n.ts`, Then Ukrainian (`uk`) and English (`en`) dictionaries have 100% key parity.
  - **Verify:** `pnpm nx run-many -t lint test build -p ui-components features-devices && pnpm nx run-many -t lint test coverage snapshot -p ui-kit && pnpm nx run mobile:lint`
  - **Device tier:** Node / Storybook / Metro web lint (CI).

- **Slice S5: 3-Context Multi-Device Playwright E2E Gate (`mobile:multi-device-e2e`), CI Wiring, & Full M2–M8 Regression.** Blocked by: S4.
  - **User stories:** #1, #2, #3, #4, #5, #6 (all M9 DoD criteria `D1`–`D6` + Foundation DoD #4).
  - **Write set:** `apps/mobile/e2e/{multi-device.config.ts,multi-device.spec.ts}`, `apps/mobile/project.json`, `.github/workflows/ci.yml`, `specs/m9-multi-device/{task.md,plan.md,handoff.md}`, `AGENTS.md`.
  - **Interfaces:**
    - Consumes: built web export (`dist/apps/mobile`), all 10 real services (`edge`, `realtime`, `svc-identity`, `svc-keys`, `svc-messaging`, `svc-groups`, `svc-media`, `svc-calls`, `svc-notifications`, `svc-contacts`), 4 Testcontainers (Postgres, Valkey, Redpanda, SeaweedFS).
    - Produces: `mobile:multi-device-e2e` Nx target and CI job.
  - **Fact owners:** `apps/mobile/e2e/multi-device.spec.ts` is the end-to-end acceptance oracle for M9.
  - **Inventory rows:** `apps/mobile/project.json`, `.github/workflows/ci.yml`, `AGENTS.md`, `specs/m9-multi-device/task.md`.
  - **Observable failure:** Linked Web fails to persist session across reload, transferred history or lazy-loaded media fails to decrypt, S3 transfer blob is not deleted after ack, own-device echo bumps unread count, unlinking fails to disconnect Linked Web immediately or allows Bob's post-unlink message to reach the revoked device, or plaintext leaks into Postgres/S3/logs.
  - **Acceptance:**
    - Given Alice Primary and Bob exchange text + image media in a 1:1 DM and a Group, When Alice Linked Web (`1280x800`) links via `(auth)/link` and Primary approves, Then Linked Web renders the 2-column split-pane with both conversations, transferred messages, and lazy-loaded image; S3 transfer blob is deleted after ack; and reloading Linked Web retains session and history.
    - Given both Alice devices are live, When Bob sends a message, Then both Alice devices display it; when Linked Web replies, Primary shows it as outgoing (`unreadCount === 0`) and Bob receives it.
    - Given Alice Primary unlinks Linked Web, Then Linked Web disconnects immediately and returns to `(auth)/`, refresh fails (`401`), KeyPackages count for the revoked device is `0`, and a new message from Bob never reaches Linked Web; grep across Postgres dumps, S3 objects, and all 10 service logs finds zero plaintext sentinels.
    - Given full M2–M8 regression suite (`ui-kit`, `signup-e2e`, `chat-e2e`, `media-e2e`, `calls-e2e`, `groups-e2e`, `group-calls-e2e`), `pnpm license:check`, `cargo deny check licenses`, and `ws-security-check --base origin/main` run, Then all exit 0 with 0 open high findings.
  - **Verify:** `CI=true NX_DAEMON=false pnpm nx run mobile:multi-device-e2e`
  - **Device tier:** Headless Chromium Playwright + 10 real services + 4 Testcontainers (CI).

## Progress

- [x] **S1** — Contracts (`identity`, `groups`, `media`) + `DeviceRevoked`/`AccountReregistered` fan-out (`realtime`, `svc-keys`, `svc-messaging`, `svc-notifications`, `client-realtime`)
- [x] **S2** — Backend linking, authorized device management, own-device group sync, & transfer blobs (`svc-identity`, `svc-groups`, `svc-media`, `edge`)
- [x] **S3** — Client multi-device engine, 30-day history transfer, & batch store (`client-api`, `client-store`, `features-chat`, `features-groups`, `features-devices`)
- [x] **S4** — UI components (`QrCode`, `DeviceListItem`), linking & devices screens, & responsive `>= 768px` split-pane (`ui-components`, `ui-kit`, `features-devices`, `mobile`)
- [x] **S5** — 3-context Playwright E2E gate (`mobile:multi-device-e2e`), CI wiring, & full M2–M8 regression + security review
