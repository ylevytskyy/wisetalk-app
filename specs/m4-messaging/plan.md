---
status: ratified
type: build
blocked-by: [none]
size: "24–36 d (9 slices counted, owner calendar days including review; estimates, not measured)"
---

# M4 — 1:1 messaging (E2EE) + Receipts + presence: build plan

Spec: `specs/m4-messaging/spec.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0003`, `0004`, `0008`, `0010`. Diff base `origin/main`.

## Goal

A signed-in person discovers another Account via OPRF Contact Discovery (`svc-contacts`), starts an E2EE 1:1 MLS Conversation with store-and-forward offline delivery (`svc-messaging` + `realtime`), exchanges text messages, E2EE delivered/read Receipts, ephemeral E2EE typing indicators, and Valkey-backed online/last-seen presence, and persists decrypted history locally in an encrypted `MessageStore` across iOS, Android, and web.

### Global constraints (verbatim from the spec)

- Contact Discovery (`svc-contacts`): full batch address-book discovery on iOS/Android and single-number entry on web using **OPRF (RFC 9497, Ristretto255)** in `wt-crypto-core` (ADR 0010). Batch size ≤ 500 numbers, strict per-Account daily quota (2,000/day in Valkey).
- 1:1 Conversation uniqueness: `svc-messaging` stays **blind to Account pairs** (opaque `conversationId`s and member `deviceId`s only); clients reconcile concurrent 1:1 MLS groups locally via deterministic tie-breaker (lower `accountId` wins; losing client switches to winning MLS group and re-sends pending messages).
- MLS Delivery Service (`svc-messaging`): optimistic concurrency on `(conversationId, expectedEpoch)` (`SELECT ... FOR UPDATE`), returning `EPOCH_CONFLICT` on stale Commits; ratchet-tree extension on so one Welcome suffices; receivers buffer application messages arriving before their Welcome (`specs/m0-spikes/carry-overs.md`).
- Store-and-forward Mailbox: per-Device Mailbox in Postgres; Envelopes hard-deleted immediately on Device ack; 30-day TTL for undelivered Envelopes; 10,000-Envelope per-Device cap; Envelope replay protection (`envelopeId` idempotency / MLS generation tracking, M3 R-16 carry-over).
- Online delivery (`realtime`): NestJS WebSocket gateway authenticated with Device access JWT; `svc-messaging` persists to Mailbox and publishes to Valkey pub/sub keyed by `deviceId`; `realtime` pushes over active WS; reconnect drains Mailbox.
- Receipts: Delivered and Read Receipts travel as **E2EE MLS application messages** inside normal Envelopes; Read Receipts have a per-Account toggle (default on); Delivered always on.
- Typing: **ephemeral** (never persisted in Mailbox, dropped if offline), sent as **E2EE MLS application messages** over `realtime` WS (~5 s display TTL).
- Presence: **ephemeral** in Valkey tracked by `realtime` per Account (`online` + coarse `lastSeen`), visible only to peers sharing a Conversation or mutual contact, with per-Account privacy toggle (`Contacts` default / `Nobody`).
- Local encrypted message store: shared `MessageStore` interface in `libs/client/store`; native uses encrypted SQLite (SQLCipher), web uses IndexedDB encrypted with the existing non-extractable WebCrypto AES-GCM key.
- Ciphersuite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`; ship builds use default features; `cargo deny check licenses` and `pnpm license:check` pass.
- UI text Ukrainian and English; server errors are codes; no raw literals in components; all UI built on `libs/ui/*` and Design Tokens.
- Logs, DB dumps, and Valkey never contain plaintext phone numbers, message bodies, or key material.
- Out of scope: Media Blobs (M5), Calls/VoIP/push (M6), Groups > 2 Accounts (M7), Linked Devices/QR/history transfer (M9), message edit/delete/reactions/threads, automated OPRF key rotation (M10).

## Context digest

Inspected directly on `main` (`c94d685`, 2026-11-23):
- `apps/edge` listens on HTTP `3105`; `apps/svc-identity` gRPC `4201`; `apps/svc-keys` gRPC `4202`. Service generator: `pnpm nx g @wisetalk/tools:service svc-<domain> [--grpcPort N]`.
- `infra/docker-compose.yml` owns private block `4100–4119` (`4101` Postgres, `4102` Valkey, `4103` Redpanda, `4106` OTLP HTTP). New M4 services take `4203` (`svc-contacts` gRPC), `4204` (`svc-messaging` gRPC), and `4205` (`realtime` WS/HTTP).
- `libs/client/crypto/core/Cargo.toml` pins `openmls = "=0.9.0"`, `zeroize = "1"`, `js` feature for `wasm32`, `getrandom02` `js` feature for browser. `libs/client/crypto/src/crypto.ts` already exports `generateDevice`, `restoreDeviceState`, `exportDeviceState`, `createKeyPackages`, `createLastResortKeyPackage`, `signPublish`.
- `libs/client/store/src/` already implements `SecretStore` (SQLCipher native + WebCrypto/IndexedDB web) and `MlsStateStore`.
- `libs/ui/components/src/` already ships `MessageBubble`, `MessageListRow`, `Composer`, `ConversationListItem`, `ReceiptTicks`, and `TypingIndicator`.
- `libs/contracts/proto/proto/wisetalk/` holds `echo/v1`, `identity/v1`, `keys/v1`.
- `.github/workflows/ci.yml` runs `integration` (`pnpm nx run-many -t test -p edge server-kafka server-observability svc-echo svc-identity svc-keys --parallel=1`) and `web-e2e` (`mobile:signup-e2e` + `tools/scripts/leak-sweep.sh`).

## Open rulings (resolved with defaults)

- **R1 — OPRF Rust crate.** `voprf` (Meta / RustCrypto, RFC 9497 `ristretto255-SHA512`, dual MIT/Apache-2.0, `no_std` + `wasm32` compatible) in `wt-crypto-core`, compiled both for client (uniffi + browser WASM) and Node WASM for `svc-contacts` so client and server share one RFC 9497 implementation with zero wire drift. Confidence: 85.
- **R2 — `realtime` WebSocket token refresh.** In-band `auth.refresh` frame carrying the new access JWT before 15-minute expiry; if expired before refresh arrives, `realtime` closes with custom code `4401` and `libs/client/realtime` refreshes and reconnects cleanly, draining any missed Mailbox Envelopes. Confidence: 85.
- **R3 — Indexing new Accounts in `svc-contacts` without storing plaintext phones.** During `svc-identity` `VerifyCode` (while the normalized E.164 phone is transiently in memory), `svc-identity` calls `svc-contacts` `IndexAccount(accountId, phone)` over internal authenticated gRPC; `svc-contacts` immediately evaluates the OPRF token, stores only `(tokenPrefix, token, accountId)`, and discards the plaintext phone. Confidence: 85.
- **R4 — `lastSeen` granularity.** 5-minute floor buckets (`Math.floor(epochSec / 300) * 300`), TTL 30 days in Valkey. Confidence: 80.

## Testing seam & tiers

- **Primary acceptance seam:** Two-browser-context Playwright e2e (`apps/mobile/e2e/chat.spec.ts`, target `mobile:chat-e2e`) driving the real web export against real built `edge`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, and `realtime` with Testcontainers Postgres, Valkey, and Redpanda — plus extended `tools/scripts/leak-sweep.sh`.
- **Service integration seam:** Testcontainers Postgres/Valkey/Redpanda specs per service (`svc-contacts`, `svc-messaging`, `realtime`, `edge`), gated in CI `integration`.
- **Device tiers (`AGENTS.md`):** Web Playwright + backend integration gate in CI; native iOS simulator and Android arm64 emulator evidence for S1b and S7/S8 is captured locally and read back (non-gating in CI, matching M3 policy).

## Slices

Branches: `../wisetalk-wt/m4-<slice>` on `m4/<slice>` off integration branch `m4/messaging`, created from `origin/main` after this plan is ratified.

Waves (disjoint write sets per wave):
`(S1, S2, S4) → (S1b, S3, S5) → S6 → S7 → S8`

---

- **Slice S1: Client crypto — MLS 1:1 groups + RFC 9497 OPRF (`wt-crypto-core`, web WASM, Node OPRF WASM).** Blocked by: None.
  - **Files:** `libs/client/crypto/core/Cargo.toml`, `libs/client/crypto/core/src/{lib.rs,mls_group.rs,oprf.rs}`, `libs/client/crypto/core/wasm/src/lib.rs`, `libs/client/crypto/src/{crypto.ts,crypto.web.ts,oprf-server.ts}`, `libs/client/crypto/project.json`.
  - **Interfaces:**
    - Consumes: existing `DeviceKeys`, `restoreDeviceState`, `exportDeviceState`.
    - Produces:
      - `createConversation(peerKeyPackage: Uint8Array): Promise<{ groupId: Uint8Array; welcome: Uint8Array; commit: Uint8Array }>` (ratchet-tree extension on)
      - `joinFromWelcome(welcome: Uint8Array): Promise<{ groupId: Uint8Array; epoch: number }>`
      - `encryptMessage(groupId: Uint8Array, plaintext: Uint8Array): Promise<{ ciphertext: Uint8Array; epoch: number }>`
      - `decryptMessage(groupId: Uint8Array, ciphertext: Uint8Array): Promise<{ plaintext: Uint8Array; senderLeafIndex: number; epoch: number }>` (throws typed `UnknownGroupError` when Welcome not yet processed)
      - `oprfBlind(inputs: string[]): Promise<{ blinded: Uint8Array[]; states: Uint8Array[] }>`
      - `oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]>`
      - Node server helper (`libs/client/crypto/src/oprf-server.ts`): `oprfEvaluate(serverKey: Uint8Array, blinded: Uint8Array[]): Promise<Uint8Array[]>`, `oprfHashDirect(serverKey: Uint8Array, input: string): Promise<Uint8Array>`.
  - **Acceptance:**
    - Given Alice and Bob Devices, When Alice calls `createConversation(bobKeyPackage)` and Bob calls `joinFromWelcome(welcome)`, Then both encrypt and decrypt messages bidirectionally and `exportDeviceState()` / `restoreDeviceState()` preserves group decryption across restarts.
    - Given a ciphertext arriving before Welcome, When `decryptMessage` is called, Then it throws `UnknownGroupError` without corrupting state, and succeeds after `joinFromWelcome`.
    - Given a phone number `"+380501234567"`, When blinded with `oprfBlind`, evaluated by `oprfEvaluate(key, ...)`, and finalized with `oprfFinalize`, Then the output equals `oprfHashDirect(key, "+380501234567")` byte-for-byte, and RFC 9497 `ristretto255-SHA512` test vectors pass.
    - Given ship build, Then `cargo deny check licenses` passes and WASM builds cleanly.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/core/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto && pnpm license:check`
  - **Device tier:** Rust unit + web WASM (CI).
  - **Size:** 3–5 d.

- **Slice S2: Client encrypted `MessageStore` (`libs/client/store`).** Blocked by: None.
  - **Files:** `libs/client/store/src/{message-store.ts,message-store.native.ts,message-store.web.ts,index.ts}`.
  - **Interfaces:**
    - Consumes: existing `SecretStore` SQLCipher key / WebCrypto AES-GCM key pattern in `libs/client/store`.
    - Produces: `createMessageStore(): Promise<MessageStore>` with `upsertConversation(c)`, `listConversations()`, `saveMessage(m)`, `listMessages(conversationId, cursor?, limit?)`, `updateReceipt(messageId, status: 'sent' | 'delivered' | 'read')`, `bufferPreWelcome(groupId, envelope)`, `drainPreWelcome(groupId)`, `clearAll()`.
  - **Acceptance:**
    - Given saved Conversations and Messages on web (IndexedDB) and native (SQLCipher test harness), When the store is reopened, Then Conversations and Messages return in order with exact receipt states.
    - Given a sentinel message string saved via `MessageStore`, When raw IndexedDB records / SQLCipher DB bytes are inspected, Then the sentinel string does not appear in clear text.
    - Given buffered pre-Welcome Envelopes for a `groupId`, When `drainPreWelcome(groupId)` is called, Then they are returned in arrival order and removed from the buffer.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-store`
  - **Device tier:** Node SQLCipher harness + jsdom/fake-indexeddb (CI).
  - **Size:** 2–3 d.

- **Slice S4: `svc-messaging` (MLS Delivery Service: Commit ordering, Mailbox, replay guard) + `edge` routes.** Blocked by: None.
  - **Files:** `apps/svc-messaging/**` (generator `--grpcPort 4204`), `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` + generated TS, `apps/svc-messaging/src/{migrations/0001_messaging.sql,conversations/conversations.service.ts,mailbox/mailbox.service.ts,mailbox/ttl-cleanup.ts,messaging.grpc.ts}`, `apps/edge/src/messaging/{messaging.client.ts,messaging.controller.ts}`, `apps/edge/src/edge.module.ts`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: internal gRPC auth (`server-grpc`), Valkey pub/sub (`server-kernel`), `AuthGuard` (`edge`).
    - Produces: gRPC `MessagingService` (`CreateConversation`, `SubmitCommit`, `SendEnvelope`, `FetchMailbox`, `AckEnvelopes`, `ListConversationPeers`) and `edge` REST `POST /v1/conversations`, `POST /v1/conversations/:id/commits`, `POST /v1/conversations/:id/messages`, `GET /v1/mailbox`, `POST /v1/mailbox/ack`.
    - Schema stores only opaque `conversationId`, `epoch`, member `deviceId`s (no Account-pair table), and per-Device `mailbox` rows with `envelopeId` uniqueness (replay guard) and `expiresAt = now + 30 days`.
  - **Acceptance:**
    - Given two concurrent `SubmitCommit` calls for the same `(conversationId, expectedEpoch)`, When executed in parallel against Postgres, Then exactly one succeeds (advancing `epoch`) and the other returns `EPOCH_CONFLICT`.
    - Given an Envelope sent to a Conversation, Then one Mailbox row per recipient `deviceId` is written, a Valkey pub/sub notification is published on `mailbox:<deviceId>`, duplicate `envelopeId` is idempotent/rejected without duplicating rows, and `AckEnvelopes` hard-deletes the rows immediately (0 rows remain).
    - Given a Device Mailbox at 10,000 rows, Then the 10,001st Envelope is rejected with `MAILBOX_FULL`; rows older than 30 days are deleted by TTL cleanup.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging edge`
  - **Device tier:** Backend Testcontainers (Postgres + Valkey) (CI).
  - **Size:** 4–5 d.

- **Slice S1b: Native Expo module bindings for MLS + OPRF (`libs/client/crypto/module`).** Blocked by: S1.
  - **Files:** `libs/client/crypto/module/rust/src/lib.rs`, `libs/client/crypto/module/rust/Cargo.toml`, `libs/client/crypto/src/crypto.native.ts`, generated uniffi bindings.
  - **Interfaces:**
    - Consumes: S1 `wt-crypto-core` Rust API.
    - Produces: identical TypeScript surface to S1 in `crypto.native.ts` (`createConversation`, `joinFromWelcome`, `encryptMessage`, `decryptMessage`, `oprfBlind`, `oprfFinalize`).
  - **Acceptance:**
    - Given shared MLS and OPRF test fixtures from S1, When run on iOS simulator and Android arm64 emulator, Then outputs match web WASM byte-for-byte.
    - Given clean native prebuild, Then iOS and Android arm64 build cleanly with `cargo deny check licenses` green.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-crypto` + local iOS simulator & Android arm64 emulator crypto self-test proof.
  - **Device tier:** Local iOS simulator + Android arm64 emulator (non-gating in CI).
  - **Size:** 3–4 d.

- **Slice S3: `svc-contacts` (OPRF Contact Discovery) + `svc-identity` signup hook + `edge` routes.** Blocked by: S1.
  - **Files:** `apps/svc-contacts/**` (generator `--grpcPort 4203`), `libs/contracts/proto/proto/wisetalk/contacts/v1/contacts.proto` + generated TS, `apps/svc-contacts/src/{migrations/0001_contacts.sql,directory/directory.service.ts,directory/quota.ts,contacts.grpc.ts}`, `apps/svc-identity/src/accounts/accounts.service.ts` (transient gRPC call to `IndexAccount` on `VerifyCode`), `apps/edge/src/contacts/{contacts.client.ts,contacts.controller.ts}`, `apps/edge/src/edge.module.ts`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: S1 `oprf-server.ts` (`oprfEvaluate`, `oprfHashDirect`), `svc-identity` active device lookup, Valkey sliding-window rate limiter.
    - Produces: gRPC `ContactsService` (`IndexAccount`, `EvaluateBlinded`, `LookupPrefixBuckets`) and `edge` REST `POST /v1/contacts/oprf/evaluate` (≤ 500 blinded elements/batch, ≤ 2,000/day/Account) and `POST /v1/contacts/lookup` (prefix buckets → `{token, accountId, deviceIds[]}`).
  - **Acceptance:**
    - Given Alice and Bob registered via `VerifyCode`, When Alice blinds Bob's number + an unregistered number, evaluates via `/v1/contacts/oprf/evaluate`, finalizes locally, and queries `/v1/contacts/lookup`, Then Bob's `{accountId, deviceIds[]}` is returned and the unregistered number is absent.
    - Given `svc-contacts` DB dump and logs after registration and lookup, Then grep for the sentinel phone number returns zero matches.
    - Given an Account exceeding 500 elements in one batch or 2,000 elements in 24 h, Then `429 RATE_LIMITED` (or `400 BATCH_TOO_LARGE`) is returned before OPRF evaluation.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-contacts svc-identity edge`
  - **Device tier:** Backend Testcontainers (Postgres + Valkey) (CI).
  - **Size:** 3–4 d.

- **Slice S5: `realtime` WebSocket gateway (online delivery, ephemeral typing, Valkey presence).** Blocked by: S4.
  - **Files:** `apps/realtime/**` (port `4205`), `apps/realtime/src/{main.ts,realtime.module.ts,ws/auth.ts,ws/gateway.ts,presence/presence.service.ts,presence/privacy.service.ts,delivery/subscriber.ts}`, `apps/edge/src/privacy/{privacy.controller.ts}`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: Device access JWT verification (`server-auth`/JWKS), Valkey pub/sub (`mailbox:<deviceId>`, `typing:<deviceId>`, `presence:<accountId>`), `svc-messaging` gRPC (`AckEnvelopes`, `ListConversationPeers`).
    - Produces: WebSocket endpoint `/v1/ws` (frames: `auth.refresh`, `envelope.deliver`, `envelope.ack`, `typing.send`, `typing.deliver`, `presence.subscribe`, `presence.update`) and `edge` `PUT /v1/privacy/settings` (`{ readReceipts: boolean, presence: 'contacts' | 'nobody' }`).
  - **Acceptance:**
    - Given a Device connected with a valid access JWT, When `svc-messaging` publishes an Envelope to `mailbox:<deviceId>`, Then `realtime` delivers `envelope.deliver` over WS and `envelope.ack` deletes the Mailbox row.
    - Given an invalid or expired JWT without `auth.refresh`, Then WS is refused / closed with `4401`.
    - Given a `typing.send` frame carrying E2EE ciphertext, Then the online peer receives `typing.deliver` and `svc-messaging` Mailbox holds zero rows for it; if peer is offline, it is dropped.
    - Given Bob connects and disconnects with presence `contacts`, Then Alice (sharing a Conversation) receives `online` then 5-minute-bucketed `lastSeen`; when Bob sets presence to `nobody`, Alice receives `hidden` and no `lastSeen`.
  - **Verify:** `pnpm nx run-many -t lint test build -p realtime edge`
  - **Device tier:** Backend Testcontainers (Postgres + Valkey) (CI).
  - **Size:** 3–4 d.

- **Slice S6: Client API, `libs/client/realtime`, and 1:1 chat engine (`libs/features/chat` domain).** Blocked by: S1, S2, S3, S4, S5.
  - **Files:** `libs/client/api/src/{contacts.ts,messaging.ts,privacy.ts,index.ts}`, `libs/client/realtime/src/{client.ts,protocol.ts,index.ts}`, `libs/features/chat/src/{engine.ts,reconcile.ts,receipts.ts,contacts.ts,index.ts}`.
  - **Interfaces:**
    - Consumes: `client-crypto` (S1), `client-store` (`MessageStore` S2 + `MlsStateStore`), `edge` REST (S3/S4/S5), `realtime` WS (S5).
    - Produces: `ChatEngine` (`discoverContacts(phones)`, `startOrGetConversation(peerAccountId, peerDeviceId)`, `sendText(conversationId, text)`, `markRead(conversationId, messageId)`, `sendTyping(conversationId)`, `setPrivacySettings(...)`, reactive state hooks).
  - **Acceptance:**
    - Given two `ChatEngine` instances wired to real services, When Alice sends a message while Bob is online and another while Bob is offline, Then Bob receives both in order, persists them to `MessageStore`, sends E2EE Delivered/Read Receipts (respecting `readReceipts` toggle), and acks both Envelopes.
    - Given Alice and Bob both call `startOrGetConversation` concurrently before either receives the other's Welcome, Then both engines deterministically converge on the MLS group created by the lower `accountId` and re-send any pending draft message with zero loss.
    - Given an application message arriving before its Welcome, Then `ChatEngine` buffers it in `MessageStore` and decrypts it immediately upon receiving the Welcome.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api client-realtime features-chat`
  - **Device tier:** Node/Vitest + Testcontainers integration (CI).
  - **Size:** 3–4 d.

- **Slice S7: Chat, Contacts & Privacy Settings UI (`libs/features/chat` UI + `apps/mobile`).** Blocked by: S6.
  - **Files:** `libs/features/chat/src/ui/{ConversationListScreen.tsx,ChatScreen.tsx,ContactsScreen.tsx,PrivacySettingsScreen.tsx}`, `libs/features/chat/src/i18n/{uk.ts,en.ts}`, `apps/mobile/app/(app)/{index.tsx,chat/[id].tsx,contacts.tsx,settings.tsx}`.
  - **Interfaces:**
    - Consumes: `ChatEngine` (S6), `libs/ui/components` (`ConversationListItem`, `MessageBubble`, `MessageListRow`, `Composer`, `ReceiptTicks`, `TypingIndicator`), `expo-contacts` on native (phone-number input on web).
    - Produces: Complete 1:1 chat, contact discovery, and privacy settings screens in `apps/mobile` with full Ukrainian & English translations.
  - **Acceptance:**
    - Given signed-in Alice on web, When she enters Bob's `+380` number in Contacts, opens the chat, sends a message, and views Settings, Then `MessageBubble`, `ReceiptTicks`, `TypingIndicator`, presence header, and Privacy toggles render using `libs/ui/*` tokens.
    - Given the i18n and Design Token lint checks, Then zero hard-coded UI strings and zero raw token literals exist.
  - **Verify:** `pnpm nx run-many -t lint test build -p features-chat mobile`
  - **Device tier:** Web + React Native Testing Library (CI); visual check on web/sim.
  - **Size:** 3–4 d.

- **Slice S8: 2-user Playwright e2e gate, leak sweep extension, native local proof & security review.** Blocked by: S1b, S7.
  - **Files:** `apps/mobile/e2e/{chat-stack.ts,chat.spec.ts}`, `apps/mobile/project.json` (`chat-e2e` target), `tools/scripts/leak-sweep.sh`, `.github/workflows/ci.yml` (`web-e2e` job), `specs/m4-messaging/handoff.md`.
  - **Interfaces:**
    - Consumes: built `mobile` web export, `edge`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `realtime`, Testcontainers Postgres/Valkey/Redpanda.
    - Produces: CI-gated `mobile:chat-e2e` proving DoD 1–6 end to end, extended leak-sweep covering phone + message sentinels across all 6 services + DB dumps + Valkey + IndexedDB, local iOS simulator & Android arm64 emulator evidence, and closed `security-review` with zero open high findings.
  - **Acceptance:**
    - Given two browser contexts (Alice and Bob) against the real service stack, Then DoD 1 (OPRF discovery), DoD 2 (online + offline E2EE chat, 0 Mailbox rows after ack), DoD 3 (concurrent start convergence), DoD 5 (Receipts, Typing, Presence + privacy toggles), and DoD 6 (reload restores history, raw IndexedDB holds no plaintext sentinel) all pass in CI.
    - Given `tools/scripts/leak-sweep.sh`, Then exit code is 0 with zero plaintext phone numbers or message sentinels in any service log, Postgres dump, or Valkey.
    - Given `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, and `security-review`, Then all pass with zero open high findings.
  - **Verify:** `pnpm nx run mobile:chat-e2e --skip-nx-cache && LEAK_SWEEP_SKIP_BUILD=1 tools/scripts/leak-sweep.sh && pnpm nx run-many -t lint test build && pnpm license:check`
  - **Device tier:** Web Playwright + leak sweep (CI gate); native iOS simulator + Android arm64 emulator (local non-gating evidence).
  - **Size:** 2–3 d.

## Progress ledger

- 2026-11-23 — Plan ratified by owner on `m4/spec` (PR #15); starting Wave 1 (`S1`, `S2`, `S4`).
- 2026-11-23 — Wave 1 (`S1` `f62afc8`, `S2` `106070b`, `S4` `0d3a04a`) merged into `m4/messaging` and verified (`client-crypto`, `client-store`, `contracts-proto`, `svc-messaging`, `edge` lint/test/build + `pnpm license:check` + 0 bare `pg.Pool`, Node v24.22.2). Starting Wave 2 (`S1b`, `S3`, `S5`).
- 2026-11-23 — Wave 2 (`S1b` `6433a42`, `S3` `4b17155`, `S5` `896b13d`) merged into `m4/messaging` (`2567704`) and verified (29/29 Nx tasks green across `client-crypto`, `contracts-proto`, `svc-contacts`, `svc-identity`, `realtime`, `edge` + `pnpm license:check` + 0 bare `pg.Pool`, Node v24.22.2). Starting Wave 3 (`S6`).
- 2026-11-23 — Wave 3 (`S6` `92372de`) merged into `m4/messaging` and verified (10/10 Nx tasks green across `client-api`, `client-realtime`, `features-chat`, 66 tests passed, Node v24.22.2). Starting Wave 4 (`S7`).
- 2026-11-23 — Wave 4 (`S7` `1efbc6c` + `features-auth` error catalog / `KeysApi` sync) merged into `m4/messaging` and verified (`features-auth`, `features-chat`, `mobile` lint/test/build + `pnpm license:check`, Node v24.22.2). Starting Wave 5 (`S8`).
- 2026-11-23 — Wave 5 (`S8` `664c714`) merged into `m4/messaging`; all 9 M4 slices (S1, S1b, S2, S3, S4, S5, S6, S7, S8) integrated. Running final affected gate + `mobile:chat-e2e` + `gitleaks`.
