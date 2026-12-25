# M3 handoff (updated 2026-11-21, after M3 hardening)

Read first: `plan.md` (progress ledger at the bottom), `spec.md`, this file. User language: Ukrainian. Rules: global CLAUDE.md (orchestrator delegates, verifies by rerun, never commits or pushes to `main`).

## State
- M3 slices S1–S12 merged to `main` (PR #11).
- Task B (PIN-screen bug after re-registration) merged to `main` (PR #12).
- Task F (MLS state persistence via `MlsStateStore`, M4 prerequisite) merged to `main` (PR #13).
- M3 hardening (`m3/hardening`):
  - **Task C (R-10 refresh grace window):** Amended ADR 0008 and `SessionService.refresh` with a 10 s grace window (`REFRESH_GRACE_MS = 10_000`) so lost responses, killed apps, and concurrent web tabs do not revoke the Device chain; reuse after 10 s still revokes the entire chain.
  - **Task D (Client `restore()` retry):** `useRestoreSession()` retries `service.restore()` when `AppState` becomes `'active'` or web fires `online` / `visibilitychange` (`visible`) while signed out with no signup in progress.
  - **Task E (Zeroize `DeviceKeys` secrets):** Rust `wt-crypto-core` `DeviceKeys` implements `zeroize::Zeroize` + `Drop`; JS `crypto.web.ts` and `crypto.native.ts` zeroize `active.keys.secretKey` on replacement.
  - **Task G (Targeted server review lows):**
    - R-17: `SessionService.revokeDevice` emits `wisetalk.identity.v1.DeviceRevoked` to `identity.outbox` on first revocation (atomic, idempotent).
    - R-19: `PinRateLimiter` (10/hour per Account in Valkey) checked in `LockService.setPin` before Argon2id hashing.
    - `/v1/auth/refresh` and `/v1/auth/notices/final`: `TokenEndpointRateLimiter` (120/hour and 30/hour per IP bucket, HMAC-hashed in Valkey) wired in `IdentityGrpc` with `clientIp` forwarded from `edge`.
    - Deferred to M4/M10: R-12 (mTLS infra-layer per ADR 0008), R-13 (`svc-echo` M1 reference service), R-15 (key rotation for `OTP_HMAC_KEY`), R-16 (envelope replay), R-18 (DB retention), R-20 (server-side notices seen state).
  - **Task H (Bare `pg.Pool`s):** Migrated all 6 remaining bare `pg.Pool` sites (`apps/svc-{echo,identity,keys}/src/provision.ts`, `apps/svc-echo/src/trace.stack.e2e.ts`, `apps/mobile/e2e/{signup,leak-sweep}.spec.ts`) and the service generator template to `ClosingPool` with `'error'` listeners.

## Owner decisions open
1. Confirm the empty generated `libs/client/crypto/module/android/src/main/AndroidManifest.xml` (no permissions).
2. R1 TurboSMS sender-name request (up to 3 weeks) and Telegram Gateway account; R3 Android arm64-only gate; R4 PIN reminder 14 days (implemented).
3. `pnpm audit` reports vulns in the tree, mostly dev-tooling paths (metro, `braces`); not triaged per package.

## Next milestone
- **M4 — 1:1 messaging (E2EE) + Receipts + presence** (`specs/foundation/spec.md:105`).

## Unverified
Safari/WebKit, non-arm64 Android ABIs, release builds, real devices, native clients through the leak sweep (it is browser-only), a real browser through refused refresh -> `notices/final`, startup top-up on web, deploy topology for `trustProxyHops` and the edge/svc-identity rollout order (if edge omits `client_ip`, all signups share one 60/h bucket), leak-sweep wiring in CI beyond the first green run.

## Gotchas
- Never set `CI=1` for Metro; Maestro `hierarchy` hangs on this sim.
- Flaky locally under load: Testcontainers "ports not bound within 10 s" (`lock.service.spec`, `svc-echo` trace.hop); `mobile:test` once failed on React useContext null.
- `security-check.sh` flags MLS KAT vectors, `Cargo.lock` and `gen_envelope_fixture.rs` (false positives, see `.gitleaks.toml`); its dependencies step hung once.
- Services log very little, so a clean leak sweep mostly shows little is logged.
- Diff base is `origin/main`.

## Start-of-session prompt
"Прочитай specs/m3-identity-devices/handoff.md у worktree ../wisetalk-wt/m3-integration. Перевір `gh pr checks 11`; далі виконуй task <A-H>, яку я назву."
