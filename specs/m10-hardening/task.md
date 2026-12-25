# M10 — Hardening: Task File

Spec: `specs/m10-hardening/spec.md` | Plan: `specs/m10-hardening/plan.md` | ADR: `docs/adr/0016-m10-hardening-load-security-and-packaging.md`
Branch: `m10/hardening` (worktree `../wisetalk-wt/m10-hardening`, diff base `origin/main`)

## Goal

Close M10 — Hardening across security review & remediation (DoD #8), realtime/messaging hot-path optimization & dual-profile WebSocket load testing (DoD #7), cloud-neutral Docker + Helm packaging (ADR 0006), and Apple App Store / Google Play submission readiness.

## Inventory (existing code modified)

| Existing file / surface | Preserved contract | Change in M10 |
|---|---|---|
| `apps/edge/src/edge.app.ts`, `edge.module.ts`, `main.ts` | REST routes, CORS rules, trust-proxy, cookie hygiene, `AuthGuard` JWT + Valkey revocation | Add security headers, disable `x-powered-by`, enforce streamed body caps (fix chunked bypass), Valkey-backed rate limiter, `/health` & `/ready`, gate `/v1/echo` out of prod, require `VALKEY_URL` & `INTERNAL_AUTH_PUBLIC_KEYS` in prod. |
| `apps/realtime/src/ws/gateway.ts`, `delivery/subscriber.ts`, `presence/presence.service.ts`, `health.controller.ts`, `realtime.app.ts`, `main.ts` | `/v1/ws` auth, revocation fan-out, frame allowlist, `GET /health` | Add global/IP/device connection caps, per-socket frame rate limits, fix in-band `auth` race, optional `WS_ALLOWED_ORIGINS`, `GET /ready`, batch 5 Valkey `SUBSCRIBE`/`UNSUBSCRIBE` calls, pipeline `PresenceService.onConnect`, add ping/pong heartbeat and `bufferedAmount` backpressure eviction. |
| `apps/svc-identity/src/otp/token-rate-limit.ts`, `otp.service.ts`, `identity.grpc.ts`, `accounts/accounts.service.ts` | OTP request/verify limits, Argon2id PIN lock, QR linking | Split `CreateLinkSession` & `CompleteLinkSession` into dedicated IP rate-limit buckets; use keyed HMAC-SHA256 for OTP IP/fingerprint Valkey keys. |
| `libs/server/observability/src/lib/{redact,http}.ts`, `libs/server/grpc/src/lib/internal-auth.ts`, `libs/server/kernel/src/lib/{session-token,db}.ts` | RedactingLogger, OTel HTTP middleware, EdDSA internal & session JWTs, `ClosingPool` | Expand redaction keys/patterns + `Error.cause`; sanitize `/v1/groups/invites/<token>` in trace spans; tighten `internalAuthInterceptor` & `createAccessTokenVerifier`; make `DB_POOL_MAX` & `DB_POOL_CONNECTION_TIMEOUT_MS` configurable in `createServiceDb`. |
| `apps/svc-messaging/src/schema.ts`, `mailbox/ttl-cleanup.ts` | Mailbox dedup, cap check, TTL sweep | Add migration `0002_mailbox_device_expires_idx.sql` (`(device_id, expires_at)`); batch `purgeExpired` with `LIMIT`. |
| `apps/mobile/app.json` | Expo Router, `bundleIdentifier`, `package`, `supportsTablet: true`, plugins | Bump to `1.0.0`, add `buildNumber`/`versionCode`, iOS `infoPlist` usage descriptions & `ITSAppUsesNonExemptEncryption: true`, iOS `privacyManifests`, Android adaptive icon & permissions, icon/splash/favicon assets; add `eas.json`. |
| `package.json`, `pnpm-lock.yaml`, `.github/workflows/ci.yml` | Workspace scripts, lockfile, existing CI jobs | Add `pnpm.overrides`/upgrades for zero high/critical prod advisories, add `load-test:*` & `helm:lint` scripts, add `dependency-audit`, `helm-lint`, and weekly `schedule` to CI. |

## Done criteria

| # | Criterion | Status | Evidence (EXEC / CODE / INFER) |
|---|---|---|---|
| D1 | `edge`, `realtime`, `svc-identity`, `server-observability`, `server-kernel`, `server-grpc` security hardening tests pass (`lint`, `test`, `build`) | done | `EXEC`: `server-observability` (21/21), `server-kernel`, `server-grpc`, `edge` (24/24 files, 232/232 tests), `svc-identity` (`lint` + `test` + `build`), `realtime` (`lint` + `build` + 5/5 files, 25/25 tests including Testcontainers Valkey). |
| D2 | `pnpm audit --prod --audit-level=high` exits 0 (zero high/critical prod advisories) and `docs/security/m10-security-review.md` closes DoD #8 with zero open high findings | done | `EXEC`: `pnpm audit --prod --audit-level=high` exited `0` (0 critical, 0 high, 7 moderate); `docs/security/m10-security-review.md` published. |
| D3 | `realtime` & `svc-messaging` hot-path optimizations (batched Valkey subscribe, pipelined presence, WS heartbeat & backpressure, `DB_POOL_MAX`, `mailbox_device_expires_idx`, batched TTL purge) pass `lint`, `test`, `build` | done | `EXEC`: `nx run-many -t lint test build -p server-kernel svc-messaging realtime --skip-nx-cache` passed (0 failures). |
| D4 | `pnpm load-test:local` executes 500 concurrent WS devices end-to-end against real Postgres/Valkey + `svc-messaging` + `realtime` + `edge` with `0` errors and online-to-online `p95 < 300 ms`; `--profile scale-10k` CLI & unit tests pass | done | `EXEC`: `vitest run tools/load-test/metrics.spec.ts` (4/4 passed); `pnpm load-test:local` exited `0` (`devicesConnected: 500/500`, `connectRampMs: 233ms`, `messagesDelivered: 250/250`, `errors: 0`, `p50Ms: 46.03`, `p95Ms: 102.62`, `p99Ms: 109.75`, `maxMs: 112.39`, `gateOk: true`). |
| D5 | `infra/helm/wisetalk/` passes `helm lint` and `helm template` across `values.yaml`, `values-oke-free.yaml`, and `values-aws-prod.yaml` with non-root `securityContext`, probes, and zero inline secrets | done | `EXEC`: `pnpm helm:lint` exited `0` across all 3 profiles (10 Deployments, 10 Services, 1 Ingress, 11 NetworkPolicies, 0 inline Secrets, non-root UID 10001, HTTP `/health`/`/ready` & gRPC probes). |
| D6 | `infra/docker/Dockerfile.service` builds cleanly as non-root for `edge` (and verifies container startup/layout) | done | `EXEC`: `docker build -f infra/docker/Dockerfile.service --build-arg APP_NAME=edge -t wisetalk-edge:m10-test .` exited `0`; `docker run --rm --entrypoint id` confirmed `uid=10001(wisetalk)`; `docker run --rm --read-only --tmpfs /tmp` booted bundle cleanly and hit fail-closed `assertEdgeProductionConfig`. |
| D7 | `apps/mobile` store readiness (`app.json`, `eas.json`, PNG assets, `scripts/store-config.test.js`, `docs/release/store-submission-checklist.md`) passes `mobile:lint`, `mobile:test`, and `mobile:build` | done | `EXEC`: `nx run-many -t lint test build -p mobile --skip-nx-cache` exited `0` (`mobile:lint` 0 errors, `mobile:test` 13/13 suites & 70/70 tests including `scripts/store-config.test.js`, `mobile:build` succeeded). |
| D8 | `.github/workflows/ci.yml` includes weekly `schedule`, `dependency-audit`, and `helm-lint` jobs; YAML syntax valid | done | `EXEC`: `ruby -ryaml -e "YAML.load_file('.github/workflows/ci.yml')"` -> `ci.yml YAML OK`. |
| D9 | Full regression & security gates pass: `pnpm license:check`, `gitleaks`, `ws-security-check --base origin/main` | done | `EXEC`: `pnpm license:check` OK (430 + 858 + 869 prod packages); `gitleaks detect --source . --log-opts="--all" --redact` -> `314 commits scanned, no leaks found`; `ws-security-check --base origin/main` -> `secrets PASS`, exit `0`. |
| D10 | `AGENTS.md` updated and `specs/m10-hardening/handoff.md` written | done | `CODE`: `AGENTS.md` status and `specs/m10-hardening/handoff.md` updated and committed on `m10/hardening`. |

## Open items / follow-ups

- Operator pre-launch: run `pnpm load-test:10k` against AWS eu-central-1 cluster (ADR 0006; local laptop and OKE Free Tier cannot host 10k concurrent WS).
- Operator release: configure Apple Developer / Google Play credentials, run `eas build --profile production` and `eas submit`, and complete physical-device QA checklist in `docs/release/store-submission-checklist.md`.
- Operator legal/compliance: file Ukraine Law No. 2297-VI notification (30 working days before public launch) and complete Apple App Store encryption export compliance questionnaire.
