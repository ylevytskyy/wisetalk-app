# M10 Security Review — WiseTalk v1

Date: 2026-12-02 | Branch: `m10/hardening` | Parent: `specs/foundation/spec.md` (DoD #8)

## Scope

Comprehensive security review covering the four v1 DoD #8 domains plus transport/observability hardening:
1. **Secrets & history hygiene** (`gitleaks`, `.gitleaks.toml`, `.env` / Kubernetes secrets handling)
2. **Dependencies & supply chain** (`pnpm audit --prod --audit-level=high`, `cargo-deny`, `pnpm license:check`, pinned CI actions)
3. **Authentication, authorization & transport hardening** (`edge`, `realtime`, `libs/server/kernel`, `libs/server/grpc`)
4. **OTP, PIN & linking abuse controls** (`svc-identity`, `edge`, `realtime`)
5. **Logging & telemetry redaction** (`libs/server/observability`, `tools/scripts/leak-sweep.sh`)

## Findings & Remediation Summary

All **High** and **Medium** findings identified during the M10 baseline audit have been remediated and locked with automated tests:

| # | Severity | Surface | Finding | Remediation | Verification |
|---|---|---|---|---|---|
| 1 | High | `apps/edge` | Missing HTTP security headers & `X-Powered-By` exposed | Disabled `x-powered-by`; added `securityHeadersMiddleware` (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Permissions-Policy`, and `Strict-Transport-Security` in production) | `apps/edge/src/security-hardening.spec.ts` |
| 2 | High | `apps/edge` | No edge-level HTTP rate limiting on unauthenticated link completion or authenticated write endpoints | Added `EdgeRateLimiter` (Valkey sliding-window Lua script with bounded in-memory fallback) returning `429 RATE_LIMITED` + `Retry-After` | `apps/edge/src/security-hardening.spec.ts` |
| 3 | High | `apps/realtime` | No WebSocket message rate limiting or global/IP/device connection caps | Added `maxConnections`, `maxConnectionsPerIp`, `maxConnectionsPerDevice`, and per-socket `TokenBucket` closing abusive sockets with `4429` / HTTP `429` | `apps/realtime/src/ws/security-hardening.spec.ts` |
| 4 | High | Workspace deps / CI | 33 high + 2 critical production advisories and no SCA job in CI | Added patched `overrides:` in `pnpm-workspace.yaml` (`vite`, `storybook`, `zod`, `body-parser`, `multer`, `decode-uri-component`, `node-forge`, `cross-spawn`, `ws`, `tar`); added `dependency-audit` job and weekly `schedule` to `.github/workflows/ci.yml` | `pnpm audit --prod --audit-level=high` exits `0` (0 high, 0 critical) |
| 5 | Medium | `apps/edge` | `Transfer-Encoding: chunked` bypassed per-route 16 KiB / 128 KiB body caps | Enforced per-route byte cap in `body-parser` `verify` callback in addition to fast-fail `Content-Length` check | `apps/edge/src/security-hardening.spec.ts` |
| 6 | Medium | `apps/edge` | Unauthenticated `POST /v1/echo` mounted in production; `VALKEY_URL` & `INTERNAL_AUTH_PUBLIC_KEYS` optional in production | Unmounted `EchoController` when `isProduction`/`NODE_ENV=production`; added `assertEdgeProductionConfig` fail-closed startup check | `apps/edge/src/security-hardening.spec.ts` |
| 7 | Medium | `apps/realtime` | Concurrent in-band `auth` frames could double-subscribe and leak Valkey handlers; no optional `Origin` allowlist; no ping/pong heartbeat or `bufferedAmount` backpressure | Added `authInFlight` guard, `WS_ALLOWED_ORIGINS` upgrade check (`403`), periodic ping/pong heartbeat sweep, and `bufferedAmount > maxBufferedBytes` (`4408`) slow-consumer eviction | `apps/realtime/src/ws/security-hardening.spec.ts` |
| 8 | Medium | `apps/svc-identity` | `CreateLinkSession` shared `Refresh` IP quota; `CompleteLinkSession` unthrottled; OTP IP/fingerprint Valkey keys used unkeyed SHA-256 | Split into dedicated `admitLinkCreate` (30/hr/IP) and `admitLinkComplete` (60/hr/sessionId) buckets; switched OTP IP/fingerprint hashes to keyed HMAC-SHA256 | `apps/svc-identity/src/otp/security-hardening.spec.ts` |
| 9 | Medium | `libs/server/observability` | Redactor missed `password`, `secret`/`pollSecret`, `cookie`, `Basic`, raw JWTs, `wt_refresh=`, unprefixed UA phones, and `Error.cause`; trace spans recorded raw `/v1/groups/invites/<token>` | Expanded `redact.ts` and `walk(Error.cause)`; added `sanitizeTracePath` to `httpTraceMiddleware` | `libs/server/observability/src/lib/redact.spec.ts` |
| 10 | Medium | `libs/server/grpc`, `libs/server/kernel` | `internalAuthInterceptor` omitted `typ`/`iat`/max-TTL checks; `createAccessTokenVerifier` allowed `exp <= iat` | Enforced `typ === 'JWT'`, `exp > iat`, `exp - iat <= 60`, `iat <= now + 5` in `internal-auth.ts`, and `exp > iat` in `session-token.ts` | `internal-auth.spec.ts`, `session-token.spec.ts` |

## Residual / Accepted Risks (Low / Operational)

- **`tar@7.5.24` (`tar@8`-only advisories, install-time only):** Ignored via `pnpm-workspace.yaml` `auditConfig.ignoreGhsas` because `@mapbox/node-pre-gyp@2.0.3` (used only during `pnpm install` by `@confluentinc/kafka-javascript` to unpack Confluent's official GitHub release tarball) is incompatible with `tar@8`. `tar` is never invoked at runtime on untrusted input; `tar@7.5.24` is pinned to the latest `tar@7` security release. On 2026-12-05 three more `tar@8`-only advisories (`GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`) were added to the same list after checking that `@confluentinc/kafka-javascript@1.10.1` never imports `tar` at runtime.
- **`GHSA-qr28-fpjm-wq7f` (`decode-uri-component@0.2.2`, client-side `expo-router@57 > query-string@7.1.3`):** Ignored via `pnpm-workspace.yaml` `auditConfig.ignoreGhsas` because `decode-uri-component@0.5.1` is pure ESM and breaks CJS `require('decode-uri-component')` in `query-string@7.1.3`; only runs client-side in Expo Router URL parsing (never on backend services).
- **Rust `cargo-deny` advisories (`libs/client/crypto/core/deny.toml`, and the same ignores in `libs/client/crypto/module/rust/deny.toml`, which wraps core; CI audits both):** Patched `curve25519-dalek 5.0.0 -> 5.1.0` and `ctutils 0.4.2 -> 0.4.8`. Three upstream transitive advisories remain ignored with documented rationale: `RUSTSEC-2026-0620` (AVX-512-only on `curve25519-dalek 4.1.3`; WiseTalk builds on Rust stable for arm64/wasm32), `RUSTSEC-2026-0387` (`crypto-bigint 0.5.5` awaiting upstream `openmls`/`voprf` major bump to `0.7`), and `RUSTSEC-2026-0173` (compile-time `proc-macro-error2` unmaintained).
- **9 moderate transitive advisories** remain in `pnpm audit --prod` (zero unignored high, zero critical); tracked via the weekly CI `dependency-audit` schedule.
- **External cryptographic review:** Custom OpenMLS uniffi + WASM bindings (`libs/client/crypto`) require an independent third-party cryptography audit prior to public launch (`specs/foundation/spec.md` § Risks).
- **Physical-device push & call verification:** APNs/FCM VoIP push, CallKit/Telecom killed-state calls, and native camera QR scanning remain operator QA steps (`docs/release/store-submission-checklist.md`).

## Verdict

**Closed — 0 open Critical or High findings.**
