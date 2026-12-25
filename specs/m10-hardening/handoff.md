# M10 handoff (updated 2026-12-02, after Slice S5)

Read first: `plan.md`, `spec.md`, `task.md`, `docs/adr/0016-m10-hardening-load-security-and-packaging.md`, `docs/security/m10-security-review.md`, `docs/release/store-submission-checklist.md`. Rules: `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- All M10 slices S1–S5 implemented and verified on `m10/hardening` (worktree `../wisetalk-wt/m10-hardening`):
  - **S1 — Security Hardening & Dependency SCA:**
    - `apps/edge`: disabled `x-powered-by`, added `securityHeadersMiddleware` (`nosniff`, `DENY`, `no-referrer`, `CSP`, prod `HSTS`), fixed `Transfer-Encoding: chunked` body-limit bypass via `body-parser` `verify`, added Valkey sliding-window `EdgeRateLimiter` (`429 RATE_LIMITED` + `Retry-After`), added `GET /health` & `GET /ready`, unmounted `POST /v1/echo` in production, and added fail-closed `assertEdgeProductionConfig` requiring `VALKEY_URL` and `INTERNAL_AUTH_PUBLIC_KEYS` in production.
    - `apps/realtime`: added global/per-IP/per-device WS connection caps (`429` / `4429`), per-socket `TokenBucket` frame rate limiter (`4429`), `authInFlight` guard closing the concurrent in-band `auth` race, optional `WS_ALLOWED_ORIGINS` upgrade check (`403`), security headers, and `GET /ready`.
    - `apps/svc-identity`: split `CreateLinkSession` (30/hr/IP) and `CompleteLinkSession` (60/hr/sessionId) into dedicated Valkey buckets; switched OTP IP/fingerprint hashes to keyed HMAC-SHA256.
    - `libs/server/{observability,grpc,kernel}`: expanded `redact.ts` (`password`, `secret`, `cookie`, `Basic`, raw JWT, `wt_refresh=`, unprefixed UA phones, `Error.cause`), added `sanitizeTracePath` for `/v1/groups/invites/<token>`, tightened `internalAuthInterceptor` (`typ === 'JWT'`, max TTL 60s, `iat` skew) and `createAccessTokenVerifier` (`exp > iat`).
    - `pnpm-workspace.yaml`: added security overrides bringing `pnpm audit --prod --audit-level=high` from 33 high + 2 critical down to **0 high, 0 critical**; published `docs/security/m10-security-review.md`.
  - **S2 — Realtime/Messaging Hot-Path Tuning & Dual-Profile Load Test Harness:**
    - `apps/realtime`: batched 5 per-device Valkey `SUBSCRIBE`/`UNSUBSCRIBE` commands into single multi-channel calls (`DeliverySubscriber.subscribeMany`/`unsubscribeMany` with concurrent-subscribe deduplication), pipelined `PresenceService.onConnect`, added fast-path JSON envelope wrapping in `mailboxHandler`, added periodic ping/pong heartbeat sweep and `ws.bufferedAmount > maxBufferedBytes` (`4408`) slow-consumer eviction.
    - `libs/server/kernel` & `apps/svc-messaging`: made `DB_POOL_MAX` (default 20) and `DB_POOL_CONNECTION_TIMEOUT_MS` (default 5000) configurable in `createServiceDb`; added migration `0003_mailbox_device_expires_idx.sql` (`(device_id, expires_at)`); batched `TtlCleanupService.purgeExpired` with `LIMIT` loop.
    - `tools/load-test/`: added Node 24 + `ws` dual-profile load test harness (`pnpm load-test:local` 500-device gate and `pnpm load-test:10k` parameterized for AWS).
  - **S3 — Production Containerization & Cloud-Neutral Helm Chart:**
    - `.dockerignore` + multi-stage non-root `infra/docker/Dockerfile.service` (UID 10001, `node:24-slim`, root-filtered prod deps + prebuilt `@confluentinc/kafka-javascript`).
    - Cloud-neutral `infra/helm/wisetalk/` chart covering all 10 backend services (`HOST=0.0.0.0` + HTTP `/health`/`/ready` probes for `edge`/`realtime`; `GRPC_ADDRESS=0.0.0.0:<port>` + native gRPC probes for all 8 `svc-*`; non-root `readOnlyRootFilesystem: true`; zero inline Secrets; Ingress, NetworkPolicy, optional HPA/PDB & provision Job hook) with `values.yaml`, `values-oke-free.yaml`, and `values-aws-prod.yaml`.
  - **S4 — Mobile Store Submission Readiness:**
    - Generated PNG assets (`apps/mobile/assets/{icon,adaptive-icon,splash-icon,favicon}.png`), updated `apps/mobile/app.json` to `1.0.0` (`buildNumber: "1"`, `versionCode: 1`, iOS `infoPlist` usage strings + `ITSAppUsesNonExemptEncryption: true` + `privacyManifests`, Android adaptive icon + explicit `permissions`/`blockedPermissions`), added `apps/mobile/eas.json`, `apps/mobile/scripts/store-config.test.js`, and `docs/release/store-submission-checklist.md`.
  - **S5 — CI Gates & Final Verification:**
    - Added weekly `schedule`, `dependency-audit` (`pnpm audit --prod --audit-level=high` + `cargo deny check advisories`), and `helm-lint` jobs to `.github/workflows/ci.yml`; updated `AGENTS.md`.

## Verified commands (`EXEC` on `m10/hardening`)
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p server-observability server-kernel server-grpc edge realtime svc-identity svc-messaging --skip-nx-cache` — pass.
- `pnpm vitest run tools/load-test/metrics.spec.ts` — pass (4/4).
- `pnpm load-test:local` — pass (`500/500` WS devices in `233ms`, `250/250` online-to-online Envelopes delivered, `0` errors, `p50=46.03ms`, `p95=102.62ms < 300ms`, `max=112.39ms`).
- `pnpm helm:lint` — pass across `values.yaml`, `values-oke-free.yaml`, and `values-aws-prod.yaml`.
- `docker build -f infra/docker/Dockerfile.service --build-arg APP_NAME=edge -t wisetalk-edge:m10-test .` + `docker run --rm --read-only --tmpfs /tmp` — pass (UID `10001`).
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p mobile --skip-nx-cache` — pass (13/13 suites, 70/70 tests).
- `pnpm audit --prod --audit-level=high` — pass (0 critical, 0 high).
- `pnpm license:check` — pass (430 + 858 + 869 prod packages).
- `gitleaks detect --source . --log-opts="--all" --redact --no-banner` — pass (314 commits scanned, 0 leaks).
- `ws-security-check --base origin/main` — pass (`secrets PASS`, exit 0).

## Operator pre-launch / release steps (outside git)
1. Open PR for `m10/hardening` → `main`.
2. Provision OKE Free Tier (closed beta) or AWS eu-central-1 (public launch) and deploy `infra/helm/wisetalk/` with external Secrets.
3. Run `pnpm load-test:10k` against the AWS cluster before public launch (DoD #7, ADR 0006).
4. Complete Apple Developer / Google Play credentials, run `eas build --profile production` and `eas submit`, and execute the physical-device QA & legal compliance checklist in `docs/release/store-submission-checklist.md`.
