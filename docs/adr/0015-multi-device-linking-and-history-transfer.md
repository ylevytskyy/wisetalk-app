# ADR 0015 — Multi-device QR linking, own-device MLS sync, revocation fan-out, and 30-day history transfer

- **Status:** Accepted (2026-12-01, owner approved M9 plan)
- **Deciders:** WiseTalk owner
- **Related:** ADR 0001 (MLS), ADR 0003 (Store-and-forward history), ADR 0008 (Device-bound JWT & refresh sessions), ADR 0009 (Re-registration revokes all devices), ADR 0011 (Chunked AEAD media blobs), ADR 0013 (Groups), `specs/m9-multi-device/spec.md`

## Context

M3–M8 built single-primary-device Accounts with MLS 1:1 messaging, media blobs, 1:1 and group calls, and encrypted groups. `identity.devices` already models up to 5 active devices per Account (`slot = 0` Primary, `slots = 1..4` Linked), and the web client already uses `HttpOnly` refresh cookies and WebCrypto-encrypted IndexedDB (`wisetalk-secure`, `wisetalk-messages`, `wisetalk-media`) with OpenMLS WASM.

To deliver M9 (Multi-device + web + history transfer) and Foundation DoD #4 without compromising E2EE or ADR 0003 (no server-side history), five architectural decisions must be settled:
1. How a new Linked Device (web or tablet) authenticates and receives its device slot without an SMS OTP round-trip.
2. How the last 30 days of encrypted history move from the Primary Device to the Linked Device without bloating Postgres or breaking on mobile NAT/backgrounding.
3. How a non-admin Account adds or removes its own Linked Devices in existing DMs and Groups.
4. How `DeviceRevoked` and `AccountReregistered` enforce immediate server-side teardown (closing the ADR 0008 gap) alongside cryptographic MLS leaf removal.
5. How the single Expo app renders on desktop web and tablets (`>= 768px`) alongside phones.

## Decisions

### 1. QR linking: Linked Device displays QR, Primary scans (with pasteable link-code fallback)
- The new Linked Device generates its Ed25519 identity key pair locally and a 32-byte random `linkSecret` (never sent to the server), then calls `POST /v1/devices/link/sessions` (unauthenticated, IP rate-limited) with `{ deviceName, identityPublicKey }`.
- `svc-identity` creates a short-lived linking session in Valkey (`TTL = 120 s`) with an opaque `sessionId` and single-use `pollSecret` (returned only to the Linked Device).
- The Linked Device displays a QR code (and copyable fallback URI for dev/web E2E) encoding `wisetalk://link?s=<sessionId>&k=<base64url(linkSecret)>&pk=<base64url(identityPublicKey)>`.
- The **Primary Device (`slot === 0` only)** scans the QR (or pastes the URI), verifies `pk` matches the session's `identityPublicKey` on approval (preventing server-side key substitution), and calls `POST /v1/devices/link/sessions/:sessionId/approve`.
- `svc-identity` enforces `slot === 0` on the approver and `< 5` active devices (returning `409 MAX_DEVICES_REACHED` if slots `1..4` are full), allocates the lowest free slot `1..4`, inserts `identity.devices`, and marks the session approved.
- The Linked Device calls `POST /v1/devices/link/sessions/:sessionId/complete` with `pollSecret` (compared in constant time via `timingSafeEqual`): while awaiting approval it returns `PENDING` without deleting the session; once `APPROVED`, it atomically consumes the session (Valkey Lua/GETDEL) and returns `accountId`, `deviceId`, `slot`, access JWT, and refresh token (set as `HttpOnly; SameSite=Lax` cookie by `edge` when `X-Client-Type: web`).
- **Tradeoff:** We accept that desktop web cannot link another device (Primary phone must be present to approve) in exchange for a single root of trust (`slot = 0`) and camera-free web login.

### 2. History transfer: short-lived E2EE chunked S3 blob via `svc-media` + lazy-download media descriptors
- Immediately after approving the link and observing the Linked Device's KeyPackages published, the Primary Device exports the last 30 days (`sentAt >= now - 30d`) of messages and conversation metadata (including Group Metadata decryption keys) into a JSON archive, encrypts it using the existing 64 KiB chunked AES-256-GCM + SHA-256 pipeline (`encryptMediaBlob`), producing `{ ciphertext, blobKey, salt, sha256, chunkSize }`.
- Primary uploads the ciphertext via a dedicated transfer endpoint on `svc-media` (`InitTransferUpload` / `GetTransferDownloadUrl` / `AckTransferBlob`), scoped to `(account_id, owner_device_id, target_device_id)` rather than `conversation_id`, with a **15-minute TTL** (enforced by sweeper) and **immediate S3 + metadata deletion on `AckTransferBlob`**.
- Primary seals the transfer manifest `{ blobId, blobKey, salt, sha256, chunkSize, ciphertextSizeBytes, conversationCount, messageCount }` using `linkSecret` via the existing cross-platform Rust/WASM `encryptMediaChunk` / `decryptMediaChunk` primitive (HKDF-SHA256 + AES-256-GCM with deterministic 16-byte salt `sha256("wisetalk-link-manifest-v1:" + sessionId).slice(0, 16)`, zero WebCrypto dependency on Hermes) and delivers the opaque ciphertext to the Linked Device via `svc-identity` / `realtime` (`device.history_ready`). Zero plaintext history, keys, or filenames ever reach any server or S3.
- Media attachments in transferred messages carry only their existing `media_json` descriptors (`blobId`, AEAD key, `sha256`, mime, dimensions, thumbnail); the Linked Device lazy-downloads media blobs from `svc-media` on demand after joining the conversation.
- Linking succeeds immediately and live messaging works even if history transfer fails or times out; history import runs asynchronously into a single batch transaction (`MessageStore.importHistoryBatch`, idempotent by `messageId`) with progress UI and retry.
- **Tradeoff:** We accept temporary encrypted staging in SeaweedFS/R2 (≤ 15 min, deleted on ack) in exchange for reliable mobile-to-web transfer across NATs and backgrounding without Postgres/Mailbox bloat or extra WebRTC TURN infrastructure.

### 3. Multi-device MLS membership: own-device DM & Group sync
- **DMs:** `ChatEngine` stops classifying `mlsMembers.length > 2` as a Group (classifies by conversation `kind` / distinct `accountId`s), includes all active peer devices and own sibling devices on new DM creation, treats incoming application envelopes with `senderAccountId === selfAccountId` as outgoing (`isOutgoing: true`, no unread increment, no delivered receipt), and syncs read state across own sibling devices even when peer read receipts are disabled.
- **Groups:** `svc-groups` adds `AddOwnDevice` and `RemoveOwnDevice` RPCs (and `edge` routes `POST /v1/groups/:id/devices/{add,remove}`) authorized for **any active Group member** (`ADMIN` or `MEMBER`). The server verifies the target `deviceId` belongs to `actorAccountId`, forwards the MLS Commit + `Welcome` / `removeDeviceIds` to `svc-messaging.SubmitCommit`, and updates `GroupInfo` without emitting member-join/leave system events.
- **Own-device propagation on link:** Once the Linked Device publishes its initial KeyPackage pool, Primary commits an MLS `Add` for the Linked Device across all active DMs and Groups and delivers the `Welcome` envelopes via existing Mailbox/realtime routing.

### 4. Immediate revocation fan-out (closing ADR 0008) + MLS leaf removal
- `svc-identity.RevokeDevice` enforces authorization: only the Account's Primary Device (`slot === 0`) can revoke another device, a Linked Device may only revoke itself (log out), and revoking `slot === 0` is rejected (`CANNOT_REVOKE_PRIMARY`). `DeviceInfo` includes `identity_public_key` so Primary can map any `deviceId` to its MLS `leafIndex` for DM/Group leaf removal.
- On `DeviceRevoked` and `AccountReregistered`, `svc-identity` (and/or the `realtime` consumer) writes a short-lived Valkey revocation marker `revoked:device:<deviceId>` (`TTL = 16 min`, exceeding the 15-min access JWT TTL):
  - `edge` `AuthGuard` checks `revoked:device:<deviceId>` and immediately rejects still-unexpired access JWTs with `401 DEVICE_REVOKED`.
  - `realtime` `WsAuthService` checks `revoked:device:<deviceId>` on handshake (blocking reconnects with `4401`), and `realtime`'s Kafka consumer sends `{ type: 'auth.revoked', reason }` and closes active sockets for `device_id` immediately (`4401`).
  - `svc-keys` deletes all unclaimed KeyPackages for `device_id`.
  - `svc-messaging` deletes undelivered `messaging.mailbox` rows for `device_id`.
  - `svc-notifications` deletes registered push tokens for `device_id`.
- Primary commits an MLS `Remove` for the revoked device's leaf across all active DMs and Groups (both when Primary initiates unlink and upon receiving `device.revoked` after a Linked Device self-logs-out; `svc-groups.RemoveOwnDevice` verifies ownership via `svc-messaging.ListConversationMembers` so already-revoked devices can still be cleanly removed from MLS).
- On receiving `auth.revoked` (suppressing WS reconnect) or `401 DEVICE_REVOKED`, the Linked Device calls `AuthService.clearSession()` and wipes `SecretStore`, `MlsStateStore.clear()`, `MessageStore`, and `MediaCache`, then navigates to `(auth)/phone`.
- A device revoked while the app was closed learns it from a refused session at the next start. The refusal looks the same for every reason (ADR 0009), so a Linked Device wipes the same stores on any refused session: it cannot sign in again without being linked again. A Primary Device wipes when it could read its final Notices, which only a re-registration allows; otherwise its history stays, because it may be the only copy, and is wiped before another Account signs in on that install.

### 5. Responsive Web & Tablet layout (`>= 768px`)
- Enable `supportsTablet: true` in `apps/mobile/app.json`.
- At viewport widths `>= 768px`, `(app)/` renders a 2-column split-pane layout (persistent conversation list rail on the left, active chat/group/devices/settings pane on the right). Phone widths (`< 768px`) preserve the existing single-column `<Stack>` unchanged.

## Alternatives considered

- **Direct WebRTC DataChannel P2P history transfer:** rejected because it fails when the Primary phone backgrounds briefly and would require STUN/TURN infrastructure outside LiveKit.
- **Chunking history through `svc-messaging` Mailbox:** rejected because it bloats Postgres, risks hitting the 10,000-row per-device Mailbox cap, and mixes transient onboarding state with live delivery.
- **Inlining full media binaries in the history archive:** rejected because 30 days of photos/videos would inflate transfer blobs to hundreds of MB and delay onboarding.
- **Primary phone displays QR, Linked Device scans:** rejected because desktop web browsers frequently lack cameras.
- **Admin-only device adds in Groups:** rejected because non-admin Group members must be able to link a web/tablet device and read their own Groups.
