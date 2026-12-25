# M4 handoff (updated 2026-11-23, after Slice S8)

Read first: `plan.md` (progress ledger at the bottom), `spec.md`, this file. User language: Ukrainian. Rules: global CLAUDE.md / `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- M4 slices S1–S8 implemented on `m4/messaging` (S8 on `m4/s8`):
  - **S1 (`f62afc8`):** Rust `wt-crypto-core` + web WASM MLS 1:1 groups (`createConversation`, `joinFromWelcome`, `encryptMessage`, `decryptMessage` with `UnknownGroupError`) and RFC 9497 `ristretto255-SHA512` OPRF (`oprfBlind`, `oprfFinalize`, `oprfEvaluate`, `oprfHashDirect`).
  - **S1b (`6433a42`):** Native Expo module uniffi bindings for MLS 1:1 groups + OPRF (`libs/client/crypto/src/crypto.native.ts`).
  - **S2 (`106070b`):** Encrypted local `MessageStore` (`libs/client/store`) — WebCrypto AES-GCM-256 IndexedDB (`wisetalk-messages`) on web, SQLCipher on native, including pre-Welcome envelope buffering.
  - **S3 (`4b17155`):** `svc-contacts` (gRPC `4203`) OPRF Contact Discovery with 4-hex prefix buckets, Valkey daily quota (`2,000/day`), transient `svc-identity` `VerifyCode` → `IndexAccount` hook (R3), and `edge` `/v1/contacts/{oprf/evaluate,lookup}` routes.
  - **S4 (`0d3a04a`):** `svc-messaging` (gRPC `4204`) MLS Delivery Service — optimistic concurrency on `(conversationId, expectedEpoch)` (`EPOCH_CONFLICT`), per-Device store-and-forward Mailbox (10,000 cap, 30-day TTL, hard-delete on ack), replay-guard tombstones (`envelope_dedup`), Valkey pub/sub notify, and `edge` `/v1/conversations*` + `/v1/mailbox*` routes.
  - **S5 (`896b13d`):** `realtime` WebSocket gateway (HTTP/WS `4205`, `/v1/ws`) with Device JWT auth + in-band `auth.refresh` (R2), online `envelope.deliver`/`envelope.ack`, ephemeral E2EE `typing.send`/`typing.deliver`, Valkey presence (`online` / 5-minute-bucketed `lastSeen`, R4), and `edge` `GET/PUT /v1/privacy/settings`.
  - **S6 (`92372de`):** `libs/client/api` (`contacts`, `messaging`, `privacy`, `keys.claim`), `libs/client/realtime` (`RealtimeClient`), and `libs/features/chat` (`ChatEngine` with deterministic concurrent-start reconciliation, pre-Welcome buffering, E2EE delivered/read receipts, typing TTL, presence).
  - **S7 (`1efbc6c`):** Chat, Contacts & Privacy Settings UI (`libs/features/chat/src/ui/*`, `apps/mobile/src/app/(app)/*`) with Ukrainian/English i18n and `libs/ui/*` Design Tokens.
  - **S8 (`m4/s8`):**
    - `POST /v1/keys/claim` wired on `edge` (`apps/edge/src/keys/{keys.client.ts,keys.controller.ts,keys.controller.spec.ts}`) mapping `NO_KEY_PACKAGE` → `404` and `RATE_LIMITED` → `429`, `Cache-Control: no-store`.
    - Full 6-service + 3-Testcontainer 2-user Chromium Playwright gate `mobile:chat-e2e` (`apps/mobile/e2e/{chat-stack.ts,chat.config.ts,chat.global-setup.ts,chat.spec.ts}`) proving DoD 1, 2, 5, and 6 end to end, wired into `.github/workflows/ci.yml` (`web-e2e` job).

## Verified commands (EXEC on `m4/s8`, Node v24.22.2)
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p edge mobile --parallel=1 --skip-nx-cache` — pass.
- `CI=true NX_DAEMON=false pnpm nx run mobile:signup-e2e --skip-nx-cache` — pass (M3 regression gate).
- `CI=true NX_DAEMON=false pnpm nx run mobile:chat-e2e --skip-nx-cache` — pass (2-user Chromium e2e across `edge`, `realtime`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging` + Testcontainers Postgres/Valkey/Redpanda).
- `git grep -n "new pg.Pool(" -- apps/ libs/ tools/plugin/` — 0 matches (`ClosingPool` / `E2eClosingPool` used everywhere).

## Open / unverified
- Safari/WebKit and Firefox browser runs (CI gates on Chromium).
- Physical iOS and Android devices; native arm64 Android / iOS binary cross-compile and local simulator/emulator chat visual runs (deferred to local native verification pass, matching M3 policy).
- Full `tools/scripts/leak-sweep.sh` extension for M4 chat flows beyond the inline DB-dump + 6-service-log + raw-IndexedDB assertions already enforced inside `apps/mobile/e2e/chat.spec.ts`.
- M4 security-review pass before merging `m4/messaging` → `main`.

## Gotchas
- `svc-identity` (calling `svc-contacts` `IndexAccount`), `svc-contacts` (calling `svc-identity` active devices), `realtime` (calling `svc-messaging` `AckEnvelopes`/`ListConversationPeers`), and `edge` all sign outbound internal gRPC/HTTP calls and therefore require `INTERNAL_AUTH_SIGNING_KEY` + `INTERNAL_AUTH_KID` alongside `INTERNAL_AUTH_PUBLIC_KEYS`.
- `realtime` reads `SESSION_PUBLIC_KEYS` (via `loadSessionPublicKeys`, same env var as `edge`) for Device access JWT verification.
- On web production exports (`expo export --platform web`), `apps/mobile/src/config/chat.ts` resolves WebSocket URL to same-origin `/v1/ws`; reverse proxies / `chat-stack.ts` must forward HTTP `Upgrade` on `/v1/ws` to `realtime` while proxying other `/v1/*` HTTP requests to `edge`.
- Expo Router's web Stack keeps previous screens mounted in the DOM; Playwright locators on chat screens should scope to `getByTestId('chat-screen')` / `getByTestId('chat-composer')` / `getByTestId('chat-messages')`.
- Never set `CI=1` for Metro; always use `expo export --platform web` for web e2e. Always use `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`).

## Next milestone
- **M5 — Media Blobs** (encrypted media attachments: client-side AEAD encryption, presigned object-storage upload/download, encrypted media pointers inside MLS messages).
