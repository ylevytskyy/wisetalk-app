# M9 — Multi-device + web + history transfer

Status: approved-decisions (2026-12-01). Parent: `specs/foundation/spec.md` (M9 line, DoD #4). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0003`, `0007`, `0008`, `0009`, `0011`, `0013`, `0015`.

## Goal

Full multi-device support across Primary phones, Linked tablets, and the web client from the same Expo app: a new Linked Device (web or tablet) displays a QR code (and pasteable link code fallback) that the Primary Device approves to allocate a Linked Device slot (`1..4`, max 4 Linked Devices per Account) and issue a device-bound session (`HttpOnly` refresh cookie on web); the Primary Device adds the Linked Device to all active 1:1 DM and Group MLS conversations and transfers the last 30 days of encrypted history via a short-lived (`15 min` TTL, deleted on ack) E2EE chunked S3 blob on `svc-media` with lazy-download media descriptors; live messages, outgoing echoes, receipts, and typing stay synchronized across own devices; wide viewports (`>= 768px`) render a responsive 2-column split-pane layout (`supportsTablet: true`); and unlinking a Linked Device revokes its session, immediately disconnects its WebSocket (`realtime`), purges its KeyPackages/mailbox/push tokens, commits MLS leaf removals across all conversations so new messages never reach it, and wipes its local encrypted storage.

## Resolved decisions

| Area | Decision |
|---|---|
| QR linking (`svc-identity`, `edge`, ADR 0015) | Linked Device displays QR (`wisetalk://link?s=<sessionId>&k=<linkSecret>&pk=<identityPublicKey>`) + copyable link-code fallback; `linkSecret` never leaves the two devices. Primary (`slot === 0`) scans/pastes and approves (`POST /v1/devices/link/sessions/:id/approve`), verifying `identityPublicKey`. `svc-identity` allocates lowest free slot `1..4` (`409 MAX_DEVICES_REACHED` if 4 Linked Devices exist) and issues session tokens (`HttpOnly` cookie on web). Sessions expire in `120 s` and are single-use. |
| Device management & authorization (`svc-identity`, `edge`) | `GET /v1/devices` lists all active devices (`deviceId`, `slot`, `role: PRIMARY \| LINKED`, `name`, `identityPublicKey`, `createdAt`, `isCurrent`). Only Primary (`slot === 0`) may approve links or revoke other devices; a Linked Device may only revoke itself (log out); revoking `slot === 0` is rejected (`403 CANNOT_REVOKE_PRIMARY`). |
| History transfer transport & media (`svc-media`, `libs/features/devices`, ADR 0015) | Primary exports last 30 days (`sentAt >= now - 30d`) of messages, conversation metadata, Group Metadata keys, and `media_json` descriptors; encrypts with 64 KiB chunked AES-256-GCM + SHA-256 (`encryptMediaBlob`); uploads via `svc-media` transfer endpoints (`15 min` TTL, scoped to `(accountId, ownerDeviceId, targetDeviceId)`, deleted immediately on `AckTransferBlob`). Manifest `{ blobId, blobKey, salt, sha256, chunkSize, ciphertextSizeBytes }` is AEAD-sealed with `linkSecret` via cross-platform `encryptMediaChunk`/`decryptMediaChunk` (never readable by servers, zero WebCrypto dependency on Hermes). Media attachments are lazy-downloaded from `svc-media` on demand after joining the conversation. Transfer is asynchronous (never blocks live messaging) with progress UI and retry. |
| Multi-device MLS & chat sync (`svc-groups`, `libs/features/chat`, `libs/features/groups`) | `ChatEngine` classifies DM vs Group by conversation `kind` / distinct `accountId`s (never `mlsMembers.length > 2`), resolves peer identity from `ListConversationMembers` (never `envelope.senderDeviceId`, skipping `reconcileConcurrentStart`) when receiving an own-Primary DM `Welcome`, adds all active peer + own devices on DM creation, marks own-account echoes `isOutgoing: true` without incrementing `unreadCount` or sending delivered receipts, syncs read state across own devices even if peer read receipts are off, and fans out DM typing to all peer devices. `svc-groups` adds `AddOwnDevice` / `RemoveOwnDevice` authorized for any active Group member (`ADMIN` or `MEMBER`) for their own Account's devices only (verifying `RemoveOwnDevice` against `svc-messaging.ListConversationMembers` so self-logged-out devices can still be removed), without emitting member-join/leave system events. |
| Revocation fan-out & wipe (`realtime`, `edge`, `svc-keys`, `svc-messaging`, `svc-notifications`, ADR 0008/0015) | `DeviceRevoked` and `AccountReregistered` write a Valkey `revoked:device:<deviceId>` marker (`16 min` TTL, checked by `edge` `AuthGuard` → `401 DEVICE_REVOKED` and `realtime` `WsAuthService` → `4401`) and are consumed by `realtime` (sends `auth.revoked` + closes WS `4401` immediately), `svc-keys` (deletes KeyPackages), `svc-messaging` (deletes Mailbox rows), and `svc-notifications` (deletes push tokens). Primary commits MLS `Remove` for the revoked device's leaf across all active DMs and Groups (both on Primary unlink and on `device.revoked` from self-logout). Revoked client suppresses WS reconnect, calls `AuthService.clearSession()`, wipes `SecretStore`, `MlsStateStore.clear()`, `MessageStore`, and `MediaCache`, and navigates to `(auth)/phone`. |
| Web & tablet UI (`libs/ui/components`, `libs/features/devices`, `apps/mobile`) | Enable `supportsTablet: true`. Wide viewports (`>= 768px`) render a 2-column split-pane (persistent conversation list rail + active detail pane); phone (`< 768px`) keeps single-column `<Stack>`. Add `QrCode` and `DeviceListItem` in `libs/ui/components` (+ Storybook light/dark snapshots), `LinkDeviceAuthScreen` (`(auth)/link`), and `LinkedDevicesScreen` (`(app)/devices`, linked from Settings). All strings in Ukrainian and English on Design Tokens. |
| Verification & CI | 3-context Chromium Playwright gate (`mobile:multi-device-e2e`: Alice Primary, Alice Linked Web at `1280x800`, Bob) against all 10 real services + 4 Testcontainers (Postgres, Valkey, Redpanda, SeaweedFS), plus service/client unit & integration tests and Storybook light/dark snapshots. Physical-device camera QR scanning remains local/non-gating in CI (pasteable link-code path is gated in CI). |

## User stories

1. **QR device linking & 30-day encrypted history transfer (Foundation DoD #4).**
   - *Given* Alice is signed in on her Primary Device with existing 1:1 DM and Group conversations containing text messages and media attachments from the last 30 days (and older messages `> 30 days` excluded),
   - *When* Alice opens the web client on `(auth)/link`, displays the QR / link code, and approves it from her Primary Device's Linked Devices screen,
   - *Then* the web client receives a Linked Device slot (`1..4`) and `HttpOnly` refresh cookie, publishes its KeyPackages, is added to Alice's active DM and Group MLS epochs, downloads and decrypts the 30-day history bundle (excluding messages `> 30 days`), deletes the S3 transfer blob on ack, renders the transferred conversations and lazy-loaded media in the 2-column split-pane layout, and persists state across page reload in encrypted IndexedDB — with zero plaintext in Postgres, S3, or service logs.
2. **Live multi-device messaging, echo, & read-state sync.**
   - *Given* Alice has both her Primary Device and a Linked Web client active in a DM with Bob and a Group with Bob,
   - *When* Bob sends a message, *Then* both of Alice's devices decrypt and display it (and a 3-leaf DM is still classified as a DM, not a Group);
   - *When* Alice sends a message from her Linked Web client, *Then* Bob receives it and Alice's Primary Device displays it as an outgoing message (`isOutgoing: true`) without incrementing `unreadCount` or sending a delivered receipt;
   - *When* Alice reads the conversation on one device, *Then* `unreadCount` clears on her other device.
3. **Device cap enforcement & authorization guards.**
   - *Given* Alice already has 4 active Linked Devices (slots `1..4`),
   - *When* she tries to approve a 5th Linked Device, *Then* `svc-identity` returns `409 MAX_DEVICES_REACHED`;
   - *When* a Linked Device attempts to approve a new link, revoke another device, or revoke the Primary Device (`slot = 0`), *Then* `svc-identity` rejects with `403` (`PRIMARY_DEVICE_REQUIRED` / `CANNOT_REVOKE_PRIMARY`).
4. **Unlinking & immediate revocation (Foundation DoD #4, ADR 0008).**
   - *Given* Alice's Linked Web client is connected to `realtime` and participating in a DM and Group with Bob,
   - *When* Alice unlinks the Linked Web client from her Primary Device (or the Linked Web client logs itself out),
   - *Then* `svc-identity` revokes the device and refresh tokens, `realtime` immediately sends `auth.revoked` and closes its WebSocket (`4401`), `svc-keys` deletes its KeyPackages, `svc-messaging` purges its Mailbox, `svc-notifications` deletes its push tokens, Primary commits MLS `Remove` for the revoked leaf across all DMs and Groups, the Linked Web client wipes its local encrypted stores and returns to `(auth)/`, and subsequent messages from Bob never reach and cannot be decrypted by the revoked device.
5. **Non-admin Group member linking & unlinking.**
   - *Given* Bob is a non-admin (`MEMBER`) of a Group created by Alice (`ADMIN`),
   - *When* Bob links a new Linked Device and later unlinks it,
   - *Then* Bob's Primary Device adds and removes Bob's own Linked Device in the Group via `AddOwnDevice` / `RemoveOwnDevice` without requiring `ADMIN` role and without emitting member-join/leave system events (while attempting to add/remove another Account's device is rejected with `403`).
6. **Responsive 2-column web/tablet layout.**
   - *Given* a user opens WiseTalk on a wide viewport (`>= 768px`, e.g., desktop web `1280x800` or tablet),
   - *When* they navigate conversations and settings/devices,
   - *Then* the conversation list remains visible in the left rail alongside the active chat/group/devices pane on the right, while narrow phone viewports (`< 768px`) preserve the single-column stack layout.

## Definition of done

See the falsifiable done criteria table (`D1`–`D6`) in `specs/m9-multi-device/task.md`.

## Deliberately does NOT do

- No server-side message history, cloud backup, or server-side search (ADR 0003 preserved).
- No linking a device *from* a Linked Device (Primary Device `slot === 0` is the sole linking authority).
- No transferring messages older than 30 days or inlining full media binaries in the history archive.
- No simultaneous multi-device call participation from two devices of the same Account (per-Account `call:busy:<accountId>` lock from M6/M8 stays 1 active call per Account).
- No desktop native shell (Electron/Tauri) — web covers desktop.
- No physical-device CI gate for native camera QR scanning (pasteable link-code + rendered QR SVG verification are gated in CI; native camera scan stays local/non-gating).

## Alternatives considered

- **WebRTC DataChannel P2P history transfer:** rejected (ADR 0015) due to mobile backgrounding/NAT reliability and lack of dedicated TURN infrastructure.
- **History transfer through `svc-messaging` Mailbox:** rejected (ADR 0015) due to Postgres bloat and 10k-row per-device Mailbox limits.
- **Primary phone displays QR:** rejected (ADR 0015) because desktop web clients often lack cameras.

## Risks

- **Concurrent MLS commits during own-device propagation:** if a peer commits while Primary is adding a Linked Device to a DM or Group, `SubmitCommit` returns `EPOCH_MISMATCH`; Primary must sync pending Mailbox commits and retry the `Add` (bounded retry loop) rather than silently skipping the conversation.
- **Large 30-day history import performance:** native SQLCipher `saveMessage` currently opens/closes the DB per call; S3 must add a single-transaction `importHistoryBatch` method on both native and web stores so importing hundreds/thousands of messages stays fast and atomic.
- **DM `peerDeviceId` assumption in existing code:** multiple call sites assume a DM has a single `peerDeviceId` (`StoredConversation`, `ChatEngine.startOrGetConversation`, `sendTyping`, `ContactsScreen`). S3 must audit every `peerDeviceId` reference (tracked via old-type search in `plan.md`) so multi-device DMs don't silently drop sibling devices or misclassify as Groups.
- **Revoked Linked Device race with in-flight HTTP refresh:** `realtime` WS close (`4401`) and `edge` `401 DEVICE_REVOKED` must both funnel through a single idempotent `handleDeviceRevoked()` wipe routine so double-triggers don't throw unhandled rejections.

## Open questions

None blocking — history transfer transport (short-lived E2EE chunked S3 blob + lazy media descriptors), QR direction (Linked Device shows QR, Primary scans + link-code fallback), and responsive `>= 768px` 2-column split-pane layout were confirmed on 2026-12-01.

## Next implementation step

Execute Slice S1 (`libs/contracts/proto`, `realtime`, `svc-keys`, `svc-messaging`, `svc-notifications`, `libs/client/realtime`) on a slice worktree branched off `m9/multi-device`.
