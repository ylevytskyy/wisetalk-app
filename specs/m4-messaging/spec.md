# M4 — 1:1 messaging (E2EE) + Receipts + presence

Status: draft (grill-deep, 2026-11-22). Parent: `specs/foundation/spec.md` (M4 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0003`, `0004`, `0008`, `0010`.

## Goal

An end-to-end vertical slice for 1:1 messaging: a signed-in person discovers another Account via privacy-preserving Contact Discovery (`svc-contacts`), starts an end-to-end encrypted 1:1 Conversation (MLS), exchanges text messages across iOS, Android, and web with store-and-forward offline delivery (`svc-messaging` + `realtime`), sees delivered/read Receipts, ephemeral typing indicators, and online/last-seen presence, and keeps message history in an encrypted on-device store.

## Resolved decisions

| Area | Decision |
|---|---|
| Scope | Backend (`svc-contacts`, `svc-messaging`, `realtime`, `edge` routes), Rust/WASM/uniffi MLS + OPRF crypto extensions (`libs/client/crypto`), encrypted local message store (`libs/client/store`), realtime client (`libs/client/realtime`), and chat UI (`libs/features/chat` on `libs/ui/*`) end to end |
| Contact Discovery (`svc-contacts`) | Included in M4. Full batch address-book discovery on iOS/Android and single-number entry on web, using **OPRF (RFC 9497, Ristretto255)** in `wt-crypto-core` (ADR 0010). Batch size ≤ 500 numbers, strict per-Account daily quota (e.g. 2,000/day in Valkey) to bound enumeration |
| 1:1 Conversation uniqueness | `svc-messaging` stays **blind to Account pairs** and tracks only opaque `conversationId`s and member `deviceId`s. If Alice and Bob start a 1:1 Conversation concurrently, clients reconcile dual MLS groups locally via a deterministic tie-breaker (lower `accountId` wins; losing client switches to the winning MLS group and re-sends any pending message) |
| MLS Delivery Service (`svc-messaging`) | Serializes Commits per `conversationId` using optimistic concurrency on `(conversationId, expectedEpoch)` in Postgres (`SELECT ... FOR UPDATE`); stale Commits return `EPOCH_CONFLICT` so the client pulls missed Commits and retries. Group config carries the ratchet-tree extension so one Welcome suffices; receivers buffer application messages arriving before their Welcome (`specs/m0-spikes/carry-overs.md`) |
| Store-and-forward Mailbox | Per-Device Mailbox in Postgres (`svc-messaging`). Envelopes are hard-deleted immediately on Device ack; undelivered Envelopes expire after 30 days (TTL cleanup). Per-Device Mailbox cap (10,000 Envelopes) prevents unbounded queue growth. Envelope replay protection (`envelopeId` idempotency / MLS generation tracking, M3 R-16 carry-over) enforced on both server ingest and client decrypt |
| Online delivery (`realtime`) | NestJS WebSocket gateway authenticated with the Device access JWT. `svc-messaging` persists to the Mailbox and publishes a notification to Valkey pub/sub keyed by `deviceId`; `realtime` pushes the Envelope over the active WebSocket. Client acks over WS/REST trigger Mailbox deletion. Reconnect drains pending Mailbox items |
| Receipts | Delivered and Read Receipts travel as **E2EE MLS application messages** inside normal Envelopes (persisted in Mailbox when offline). Read Receipts have a per-Account privacy toggle (default on); Delivered Receipts are always sent |
| Typing indicators | **Ephemeral** (never persisted in Mailbox, dropped if peer is offline), sent as **E2EE MLS application messages** over `realtime` WebSocket with a ~5 s client display TTL |
| Presence (online / last seen) | **Ephemeral** in Valkey tracked by `realtime` per Account (`online` while a Device WS is connected; coarse `lastSeen` timestamp on disconnect). Visible only to peers sharing a Conversation or mutual contact, with a per-Account privacy toggle (`Contacts` default / `Nobody`) |
| Local encrypted message store | Shared `MessageStore` TypeScript interface in `libs/client/store`. Native (iOS/Android): encrypted SQLite (SQLCipher, same pattern as M3 `SecretStore`). Web: IndexedDB encrypted at the application layer with the existing non-extractable WebCrypto AES-GCM key (`secret-store.web.ts`) |
| Platforms & CI gates | iOS, Android, web. Web (Playwright 2-user E2EE chat) and all backend integration tests gate in CI; native iOS/Android proofs are captured locally and read back (same policy as M3) |
| i18n & Design Tokens | Ukrainian and English for all chat/contacts/settings strings; no hard-coded UI strings; components strictly use `libs/ui/*` and Design Tokens |

## Definition of done

Each item is a check that can fail.

1. **Privacy-preserving Contact Discovery.** Given two registered Accounts (Alice, Bob), When Alice runs Contact Discovery with Bob's number + a non-registered number, Then Bob's Account and active `deviceId`s are returned, the non-registered number is not, and `svc-contacts` logs and DB dump contain zero plaintext phone numbers (grep for sentinel number returns nothing). Exceeding the daily OPRF quota returns `429 RATE_LIMITED`.
2. **1:1 E2EE messaging & store-and-forward.** Given Alice and Bob on two separate browser sessions (CI Playwright gate) and verified locally on simulator/emulator: Alice sends a text message while Bob is online (delivered over `realtime` WS) and a second message while Bob is offline (queued in Mailbox, delivered on reconnect). Both decrypt to the exact plaintext; after Bob acks, the `svc-messaging` Mailbox table holds **zero rows** for those Envelopes; a DB dump and service logs contain **zero** occurrences of the message sentinel string.
3. **Concurrent 1:1 start reconciliation.** Given Alice and Bob start a 1:1 Conversation with each other simultaneously before receiving each other's Welcome, When both sync, Then both converge on the same single MLS group (lower `accountId` wins) with zero lost messages and a single conversation thread in the UI.
4. **Commit ordering & pre-Welcome buffering.** Integration tests prove: two concurrent Commits for the same `(conversationId, epoch)` result in exactly one accepted and one `EPOCH_CONFLICT`; an application message arriving at a client before its Welcome is buffered and decrypted once the Welcome arrives.
5. **Receipts, Typing, and Presence.** Online Bob shows `online`, typing shows `TypingIndicator` and clears after ~5 s without writing to Mailbox, delivered/read ticks advance on Alice's bubble; toggling Read Receipts off suppresses outgoing read receipts; setting Presence to `Nobody` hides `online` and `lastSeen` from Alice.
6. **Local encrypted persistence.** Reloading the web app (and restarting native app locally) restores the decrypted Conversation list and message history from `MessageStore`, while raw IndexedDB/SQLite storage contains no plaintext sentinel string.
7. **Quality & security.** `nx affected -t lint test build` is green, `enforce-module-boundaries` has zero violations, `pnpm license:check` and `cargo deny check licenses` pass, i18n test passes, and `security-review` of M4 code closes with no open high findings.

## Deliberately does NOT do

- No Media Blobs, images, video, or voice notes (M5).
- No 1:1 or Group Calls, LiveKit tokens, or APNs/FCM/VoIP push notifications (M6).
- No Group Conversations (> 2 Accounts), Admins, or group membership management (M7).
- No Linked Devices, QR pairing, or multi-device history transfer (M9); 1:1 assumes Primary Devices only, though `svc-messaging` fans out per `deviceId` so M9 plugs in cleanly.
- No server-side message history, search, or cloud backup (ADR 0003).
- No message editing, deletion-for-everyone, reactions, or reply-threading in M4.
- No OPRF server key rotation automation (deferred to M10 hardening).

## Alternatives considered

- **Defer `svc-contacts` to a later milestone (single-number lookup on `svc-identity`):** faster M4, but leaves real onboarding/contact-matching unproven until late in v1. Rejected by owner.
- **Truncated SHA-256 contact lookup:** simpler, zero new Rust crypto deps, but `+380` phone space is small enough to brute-force on server compromise. Rejected in favour of OPRF (ADR 0010).
- **Server-enforced canonical 1:1 `(accountA, accountB)` unique table:** simpler conflict resolution, but leaks the social graph (who chats with whom) directly into `svc-messaging` storage. Rejected in favour of opaque `conversationId`s + client-side deterministic reconciliation.
- **SQLite WASM + OPFS on web:** unified Drizzle SQL schema across all platforms, but requires COOP/COEP headers, adds bundle weight, and carries Safari OPFS risks. Rejected in favour of WebCrypto-encrypted IndexedDB behind a shared `MessageStore` interface.

## Risks

- **OPRF crate + uniffi + WASM build surface:** adding an RFC 9497 Ristretto255 crate to `wt-crypto-core` must compile cleanly for iOS `aarch64`, Android `arm64`, and `wasm32` (with `getrandom` `js` feature) and pass `cargo deny check licenses`.
- **Dual-start 1:1 MLS reconciliation edge cases:** race conditions between two Welcomes, pending unsent messages, and offline devices require thorough deterministic unit + integration tests.
- **WebSocket auth & token refresh:** access JWT expires every ~15 minutes (ADR 0008); `realtime` must handle clean in-band re-authentication or seamless reconnect on token rotation without dropping Envelopes.
- **Presence authorization vs. metadata minimization:** verifying "shares a Conversation or mutual contact" for presence without storing a plaintext social graph needs a clean, minimal check (e.g., cached conversation-peer check via `svc-messaging` / `svc-contacts`).
- **CI integration duration:** adding three new services (`svc-contacts`, `svc-messaging`, `realtime`) increases Testcontainers and build time in CI.

## Open questions

1. Which MIT/Apache-2.0 Rust crate best implements RFC 9497 Ristretto255 OPRF on `aarch64` + `wasm32` (`voprf` from Meta/RustCrypto vs. custom thin wrapper over `curve25519-dalek`) — verify current crate versions and licenses at slice planning?
2. Should `realtime` WebSocket handle access-JWT expiry by an in-band `auth.refresh` frame or by closing with a custom code and reconnecting with the refreshed JWT?
3. How should `svc-contacts` receive the phone number to compute the OPRF index on signup without `svc-identity` storing plaintext numbers (e.g., `svc-identity` calls `svc-contacts` synchronously over internal gRPC during `VerifyCode` while the plaintext phone is transiently in memory, before discarding it)?
4. What coarse granularity should `lastSeen` use (e.g., exact minute vs. 5-minute buckets)?

## Next implementation step

Run `plan-build` on this spec to decompose M4 into vertical slices with disjoint write sets, starting with the proto contracts (`contacts`, `messaging`, `realtime`) and the OPRF/MLS extensions in `libs/client/crypto`.
