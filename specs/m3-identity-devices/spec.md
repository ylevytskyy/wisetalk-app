# M3 — Identity + Devices

Status: draft (grill-deep, 2026-10-06). Parent: `specs/foundation/spec.md` (M3 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0002`, `0008`, `0009`.

## Goal

An end-to-end vertical slice: a person signs up with a phone number on iOS, Android or web, optionally sets a Registration Lock PIN, registers a Primary Device, and the Device publishes its KeyPackages. Backend (`svc-identity`, `svc-keys`, `edge`), client crypto module and auth UI all land in M3.

## Resolved decisions

| Area | Decision |
|---|---|
| Scope | Backend and UI end to end; UI on `libs/ui/*` |
| One-time code providers | `OtpProvider` interface with the full chain (Telegram Gateway, TurboSMS, Twilio Verify) and a dev provider that writes the code to a test-only sink (an in-memory endpoint enabled only by `DEV_OTP_SINK=1`, never in the logs). Telegram is wired live first; TurboSMS and Twilio are adapters with contract tests against mocks until credentials exist |
| Platforms | iOS, Android, web. Native proofs are local, non-gating evidence (as M2 R2); web (Playwright) and backend integration gate in CI |
| Sessions | Device-bound short JWT plus rotating refresh token (ADR 0008) |
| Service-to-service auth | Internal EdDSA JWTs with `aud`, checked by a `server-grpc` interceptor; replaces "insecure gRPC until M3" (`libs/server/grpc/src/lib/server.ts:28`) |
| Re-registration | New Primary Device revokes all earlier Devices (ADR 0009) |
| KeyPackages | Pool of 100 one-time per Device, client tops up to 100 when fewer than 25 remain (checked at start and after each connect); 1 last-resort per Device, served only when the pool is empty; atomic issue (`FOR UPDATE SKIP LOCKED`) with a per-target claim limit of 20 per hour (default, configurable; the value is an assumption, not measured); 30-day expiry; the Device registers its Ed25519 identity public key at registration, and publishes inside an envelope signed with that key (`signPublish`: Ed25519 over `deviceId ‖ sha256(packages)`), so the server verifies the signature without parsing MLS |
| Registration Lock PIN | 6 digits, Argon2id hash with salt, opt-in and offered after signup; 5 wrong tries lock registration for 24 h, each further lock doubles up to 7 days, counter is server-side per Account; no bypass, the lock lapses after 7 days of inactivity; periodic client reminder to enter the PIN, never blocking; old Primary Device is notified of any registration attempt |
| One-time code | 6 digits, valid 5 min, stored as HMAC, single use, 5 entry attempts; 1 request per 60 s and 5 per hour per number, 20 per day per IP, 10 per day per client fingerprint (Valkey counters); SMS only for `+380`, other prefixes rejected at `edge` before any provider call; providers tried in order, never in parallel; identical response whether or not the Account exists; logs carry only a hash of the number |
| Client secrets | `SecretStore` in `libs/client/store`. Native: `expo-secure-store` for the refresh token and the storage key, MLS state in encrypted SQLite. Web: refresh token in an `HttpOnly; Secure; SameSite` cookie from `edge`; non-extractable WebCrypto key in IndexedDB encrypts MLS state. Limit: this does not stop script running in the page from using the crypto on its behalf (XSS) |
| i18n | Ukrainian and English from the first screen; server errors are codes, never text; a test fails on any hard-coded UI string. Library chosen at slice planning |
| Limits | At most 4 Linked Devices per Account is modelled in the schema now; linking itself is M9 |

## Additions outside this spec

Decided by the owner after the review of S1-S7 (2026-10-06); the grill that produced this spec did not cover them, and the numbers are assumptions, not measured.

- **Limits on code entry (review item R-03).** `POST /v1/auth/verify` and `POST /v1/auth/pin/verify` have no Session behind them, so anyone could retire a number's live code with 5 wrong tries, in a loop. Both are now limited together in Valkey (`svc-identity`, `src/otp/verify-rate-limit.ts`, same sliding-window script as the request limits): 15 entries an hour per number and 60 an hour per client address (IPv6 as /64), refused with 429 `RATE_LIMITED` before the code is judged, so a refused entry costs the code no attempt. This is not in the limits table of "One-time code" above. Known gap: a refused entry also blocks the number's owner until the window slides, so an attacker who spends a number's quota can lock its owner out for up to an hour; counting wrong entries against the client instead is not done.

## Definition of done

Each item is a check that can fail.

1. **Signup on three platforms.** On the iOS simulator, Android emulator and web: number, code from the dev provider, optional PIN, Device registered. The `svc-keys` database then holds exactly 100 one-time and 1 last-resort KeyPackage for that Device.
2. **Re-registration.** A new Primary Device revokes the old ones: the old refresh token returns 401, its KeyPackages are deleted, `account.reregistered` is published.
3. **Abuse limits.** Table-driven and integration tests: the 6th code request in an hour returns 429; the 6th wrong code invalidates the code; the 6th wrong PIN locks registration for 24 h; a non-`+380` number is rejected before any provider is called.
4. **Provider chain.** Contract tests against mocks: order Telegram, TurboSMS, Twilio; no parallel calls; an unavailable provider falls through to the next.
5. **No leaks.** Sentinel phone number, code, PIN and key material are not found by grep in service logs or a DB dump as clear text (code and PIN exist only as hashes).
6. **Revocation.** After a Device is revoked its access token works at most 15 minutes and its refresh token cannot be renewed.
7. **Quality.** `nx affected -t lint test build` is green, `enforce-module-boundaries` has zero violations, the i18n test passes, and `security-review` of the auth code closes with no open high findings.

CI gates: web Playwright and all backend integration. Native evidence is captured locally, read back and described, and does not gate.

## Deliberately does NOT do

- No Linked Device pairing or QR flow (M9); no history transfer.
- No Contact Discovery (`svc-contacts`).
- No push notifications, no `svc-notifications`; the "old Primary Device is notified" alert is stored as an event and shown on next launch until M6 adds push.
- No messaging, no real use of MLS beyond key generation and KeyPackage publication.
- No live TurboSMS or Twilio traffic until credentials exist.
- No mTLS (internal JWTs instead).
- No account deletion or phone-number change flow.

## Alternatives considered

- **Backend-only M3** (UI in M4): shorter, but proves nothing about QR-era DoD item 4 or the client crypto path. Lost on end-to-end value.
- **Opaque sessions in Valkey** and **per-request Device signatures**: see ADR 0008.
- **Keep Linked Devices on re-registration** and **refuse re-registration while an old Device exists**: see ADR 0009.
- **mTLS between services:** stronger, but needs a CA in Compose, CI and later Helm; deferred.
- **iOS and web only in M3:** lowered cost, but leaves the Android uniffi build unproven until M4; the owner chose all three.

## Risks

- **Three platforms in one milestone.** The crypto module needs uniffi builds for iOS and Android plus WASM; ubrn is a prerelease and only Android arm64 was measured in M0. Other ABIs are untested.
- **Web secret storage** (WebCrypto plus IndexedDB, with WASM state) is unverified, especially on Safari.
- **KeyPackage storage and replenishment** have no prior art in this repo; 100/25 is a heuristic.
- **TurboSMS sender-name registration** takes up to 3 weeks; M3 does not depend on it, but launch does.
- **CI growth:** two new services lengthen the `integration` job (`--parallel=1`).

## Open questions

1. Has the TurboSMS sender-name request been filed, and does a Telegram Gateway account exist?
2. Which i18n library fits Expo Router on all three platforms (decide at slice planning with current docs)?
3. Does a 100-package pool with a refill threshold of 25 hold under a burst of Conversation creation, or should the numbers change after the first load test?
4. Do non-arm64 Android ABIs build with the same ubrn setup, and is an arm64-only emulator enough for the gate?
5. Should the periodic PIN reminder interval be fixed (for example every 2 weeks) or follow the lock-lapse window?
6. Can WebCrypto-encrypted IndexedDB hold the MLS state on Safari, or does the web need a fallback?

## Next implementation step

Run `plan-build` on this spec to slice M3, starting with the identity proto and `svc-identity` generated from the service template, with a failing test for the code-request rate limit first.
