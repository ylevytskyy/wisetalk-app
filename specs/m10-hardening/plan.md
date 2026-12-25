# M10 — Hardening: Implementation Plan

Spec: `specs/m10-hardening/spec.md` | Task file: `specs/m10-hardening/task.md` | ADR: `docs/adr/0016-m10-hardening-load-security-and-packaging.md`
Branch: `m10/hardening` (worktree `../wisetalk-wt/m10-hardening`)

## Testing seam

- **Security & hot-path unit/integration tests:** Vitest specs inside each touched app/lib (`edge`, `realtime`, `svc-identity`, `svc-messaging`, `server-observability`, `server-kernel`, `server-grpc`) exercising the real HTTP/WS/gRPC handlers and real Valkey/Postgres where integration tests already exist.
- **Load test gate:** `tools/load-test/` Vitest unit tests + real `EXEC` run of `pnpm load-test:local` (500 concurrent WS devices against real Postgres + Valkey Testcontainers + `svc-messaging` + `realtime` + `edge`).
- **Packaging gate:** `helm lint` + `helm template` across all 3 values files + `docker build` on `infra/docker/Dockerfile.service`.
- **Store readiness gate:** `apps/mobile/src/__tests__/store-config.spec.ts` + `mobile:lint` + `mobile:build`.

---

## Slice S1 — Security Hardening (Edge, Realtime, Identity, Observability & Dependency SCA)

- **User stories covered:** #1, #2
- **Blocked-by:** none
- **Write set:**
  - `apps/edge/src/security-headers.ts` (new) + `apps/edge/src/rate-limit.ts` (new) + `apps/edge/src/health.controller.ts` (new)
  - `apps/edge/src/edge.app.ts`, `apps/edge/src/edge.module.ts`, `apps/edge/src/echo.client.ts`, `apps/edge/src/main.ts`
  - `apps/edge/src/security-hardening.spec.ts` (new)
  - `apps/realtime/src/ws/gateway.ts`, `apps/realtime/src/ws/rate-limit.ts` (new), `apps/realtime/src/realtime.config.ts`, `apps/realtime/src/realtime.app.ts`, `apps/realtime/src/health.controller.ts`, `apps/realtime/src/main.ts`
  - `apps/realtime/src/ws/security-hardening.spec.ts` (new)
  - `apps/svc-identity/src/session/token-rate-limit.ts`, `apps/svc-identity/src/otp/otp.service.ts`, `apps/svc-identity/src/identity.grpc.ts`, `apps/svc-identity/src/accounts/accounts.service.ts`
  - `apps/svc-identity/src/otp/security-hardening.spec.ts` (new)
  - `libs/server/observability/src/lib/redact.ts`, `libs/server/observability/src/lib/http.ts`, `libs/server/observability/src/lib/redact.spec.ts`
  - `libs/server/grpc/src/lib/internal-auth.ts`, `libs/server/grpc/src/lib/internal-auth.spec.ts`
  - `libs/server/kernel/src/lib/session-token.ts`, `libs/server/kernel/src/lib/session-token.spec.ts`
  - `pnpm-workspace.yaml`, `package.json`, `pnpm-lock.yaml` (`overrides:` / patched upgrades for high/critical advisories)
  - `docs/security/m10-security-review.md` (new)
- **Interfaces:**
  - `edge`: `GET /health` -> `200 { status: 'ok' }`, `GET /ready` -> `200 { status: 'ready' }` or `503 { status: 'not_ready' }` (pings Valkey when wired).
  - `edge`: route-scoped `express.json({ limit })` (16 KiB default, 128 KiB keys/conversations/contacts, 2 MiB groups) so chunked transfer cannot bypass per-route caps; `EdgeRateLimiter.check(bucket, key, limit, windowSec)` -> `{ allowed: boolean; retryAfterSec: number }` returning `429 { code: 'RATE_LIMITED' }` with `Retry-After` (configurable via `EDGE_RATE_LIMIT_ENABLED` / `EdgeConfig`).
  - `realtime`: `GET /ready` -> `200 { status: 'ready' }` or `503 { status: 'not_ready' }` (pings Valkey).
  - `realtime`: `RealtimeConfig` extended with `maxConnections`, `maxConnectionsPerIp`, `maxConnectionsPerDevice`, `allowedOrigins`, `frameRateLimitPerSec`, `frameRateBurst` (env-configurable so `load-test:local` can raise per-IP cap for `127.0.0.1`).
  - `svc-identity`: `TokenEndpointRateLimiter.admitLinkCreate(clientIp)` (30/hr/IP, separate from `refresh`) and `admitLinkComplete(sessionId)` (60/hr/sessionId; per-IP limiting enforced at `edge` without proto churn).
- **Acceptance criteria:**
  1. *Given* `edge` receives a `Transfer-Encoding: chunked` JSON body > 16 KiB on `/v1/auth/refresh`, *when* the body streams in, *then* `edge` rejects it with `413` and every response includes `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`, and no `X-Powered-By`.
  2. *Given* `NODE_ENV=production`, *when* `edge` boots without `VALKEY_URL` or `INTERNAL_AUTH_PUBLIC_KEYS` it throws at startup; *when* it boots with them, `POST /v1/echo` returns `404`, and exceeding the rate limit on `/v1/devices/link/sessions/:id/complete` returns `429` with `Retry-After`.
  3. *Given* `realtime` receives connections above `maxConnectionsPerIp` / `maxConnectionsPerDevice`, or a socket floods frames above `frameRateBurst`, or sends two concurrent in-band `auth` frames, *then* excess connections/frames close with `4429`, and concurrent `auth` frames subscribe exactly once without leaking Valkey handlers.
  4. *Given* `redact.ts` receives objects/strings with `password`, `pollSecret`, `cookie`, `Basic <b64>`, raw JWT `eyJ...`, unprefixed phone `380501234567`, or nested `Error.cause`, *then* all are redacted; `httpTraceMiddleware` redacts `/v1/groups/invites/<token>`; `internalAuthInterceptor` rejects missing `typ` or `exp - iat > 60`; `createAccessTokenVerifier` rejects future `iat` and `exp <= iat`.
  5. *Given* `pnpm audit --prod --audit-level=high`, *when* executed after dependency overrides/updates, *then* it exits `0` with zero high/critical production advisories.
- **Verification command:** `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p server-observability server-kernel server-grpc edge realtime svc-identity --skip-nx-cache && pnpm audit --prod --audit-level=high`
- **Observable failure:** Chunked body bypass accepted with `200`/`400` instead of `413`; unauthenticated flood succeeds without `429`; duplicate in-band `auth` leaks Valkey subscriptions; unredacted secrets appear in logs; high/critical prod advisories remain.

---

## Slice S2 — Realtime & Messaging Hot-Path Tuning + Dual-Profile Load Test Harness

- **User stories covered:** #3
- **Blocked-by:** S1 (builds on `apps/realtime/src/ws/gateway.ts` and `libs/server/kernel/src/lib/db.ts`)
- **Write set:**
  - `apps/realtime/src/delivery/subscriber.ts`, `apps/realtime/src/delivery/subscriber.spec.ts`
  - `apps/realtime/src/presence/presence.service.ts`, `apps/realtime/src/ws/gateway.ts`
  - `apps/realtime/src/ws/hot-path.spec.ts` (new)
  - `libs/server/kernel/src/lib/db.ts`, `libs/server/kernel/src/lib/db.spec.ts`
  - `apps/svc-messaging/src/schema.ts`, `apps/svc-messaging/migrations/0003_mailbox_device_expires_idx.sql` (new), `apps/svc-messaging/migrations/meta/_journal.json`, `apps/svc-messaging/src/mailbox/ttl-cleanup.ts`, `apps/svc-messaging/src/mailbox/ttl-cleanup.spec.ts`
  - `tools/load-test/run.ts` (new), `tools/load-test/metrics.ts` (new), `tools/load-test/local-stack.ts` (new), `tools/load-test/metrics.spec.ts` (new)
  - `package.json` (add `load-test:local` and `load-test:10k` scripts)
- **Interfaces:**
  - `DeliverySubscriber.subscribeMany(entries: ReadonlyArray<{ channel: string; handler: ChannelHandler }>): Promise<void>` and `unsubscribeMany(...)`.
  - `createServiceDb<S>(connectionString: string, schema?: S, options?: { max?: number; connectionTimeoutMillis?: number })` (reads `DB_POOL_MAX`, default `20`, and `DB_POOL_CONNECTION_TIMEOUT_MS`, default `5000`).
  - `RealtimeConfig` extended with `heartbeatIntervalMs` (default `30_000`, `0` disables) and `maxBufferedBytes` (default `1024 * 1024`).
  - CLI `tools/load-test/run.ts --profile local|scale-10k [--devices N] [--messages M] [--p95-ms 300]`.
- **Acceptance criteria:**
  1. *Given* a device authenticates on `realtime`, *when* `completeAuth` runs, *then* `DeliverySubscriber` issues a single multi-channel `SUBSCRIBE` command for all 5 device channels (and a single `UNSUBSCRIBE` on cleanup), concurrent subscribes await the in-flight promise, and `PresenceService.onConnect` pipelines `SADD`+`EXPIRE`+`GET`.
  2. *Given* an open WS socket stops answering pings or accumulates `bufferedAmount > maxBufferedBytes`, *when* the heartbeat interval fires or a frame is sent, *then* `realtime` terminates the dead/slow socket and cleans up its subscriptions.
  3. *Given* `svc-messaging` provisions its schema and runs `TtlCleanupService.purgeExpired`, *then* `mailbox_device_expires_idx (device_id, expires_at)` exists and expired rows are deleted in bounded batches (`LIMIT`).
  4. *Given* `pnpm load-test:local` runs 500 concurrent WS devices against real Postgres + Valkey + `svc-messaging` + `realtime` + `edge`, *when* devices exchange online-to-online Envelopes and ack them, *then* all 500 connect, `0` errors occur, and p95 Envelope delivery latency is `< 300 ms`.
- **Verification command:** `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p server-kernel realtime svc-messaging --skip-nx-cache && pnpm vitest run tools/load-test/metrics.spec.ts && pnpm load-test:local`
- **Observable failure:** Per-device connect issues 5 separate `SUBSCRIBE` calls; dead sockets linger until JWT expiry; slow consumers grow heap unboundedly; local 500-device load test exceeds `p95 >= 300 ms` or drops envelopes.

---

## Slice S3 — Production Multi-Stage Dockerfile & Cloud-Neutral Helm Chart

- **User stories covered:** #4
- **Blocked-by:** S1 (uses `edge` `/health` + `/ready` and `realtime` `/ready`)
- **Write set:**
  - `.dockerignore` (new)
  - `infra/docker/Dockerfile.service` (new)
  - `infra/helm/wisetalk/Chart.yaml` (new)
  - `infra/helm/wisetalk/values.yaml` (new)
  - `infra/helm/wisetalk/values-oke-free.yaml` (new)
  - `infra/helm/wisetalk/values-aws-prod.yaml` (new)
  - `infra/helm/wisetalk/templates/_helpers.tpl` (new)
  - `infra/helm/wisetalk/templates/deployments.yaml` (new)
  - `infra/helm/wisetalk/templates/services.yaml` (new)
  - `infra/helm/wisetalk/templates/ingress.yaml` (new)
  - `infra/helm/wisetalk/templates/configmap.yaml` (new)
  - `infra/helm/wisetalk/templates/networkpolicy.yaml` (new)
  - `infra/helm/wisetalk/templates/hpa-pdb.yaml` (new)
  - `infra/helm/wisetalk/templates/provision-job.yaml` (new)
  - `package.json` (add `helm:lint` script)
- **Interfaces:**
  - `docker build -f infra/docker/Dockerfile.service --build-arg APP_NAME=<app> .` for any of the 10 backend apps.
  - `helm lint infra/helm/wisetalk` and `helm template wisetalk infra/helm/wisetalk -f <values>`.
- **Acceptance criteria:**
  1. *Given* `infra/helm/wisetalk`, *when* `helm lint` and `helm template` run against `values.yaml`, `values-oke-free.yaml`, and `values-aws-prod.yaml`, *then* all exit `0` with zero warnings/errors.
  2. *Given* rendered manifests for all 10 backend services, *then* every container runs non-root (`runAsNonRoot: true`, `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `drop: ["ALL"]`), binds `0.0.0.0` (`HOST=0.0.0.0` for `edge`/`realtime` and `GRPC_ADDRESS=0.0.0.0:<port>` for all 8 `svc-*` services), defines liveness/readiness probes (`/health` & `/ready` for `edge`/`realtime`, gRPC probe for `svc-*`), and contains zero inline secret values.
  3. *Given* `dist/apps/edge/main.mjs` is built (copied into the image with root-filtered prod `node_modules`), *when* `docker build -f infra/docker/Dockerfile.service --build-arg APP_NAME=edge .` runs, *then* the image builds cleanly as non-root and starts `edge` cleanly (or passes container smoke check).
- **Verification command:** `pnpm helm:lint && docker build -f infra/docker/Dockerfile.service --build-arg APP_NAME=edge -t wisetalk-edge:m10-test .`
- **Observable failure:** `helm lint`/`helm template` fails; container runs as root or binds `127.0.0.1` instead of `0.0.0.0`; `docker build` fails due to missing external runtime modules.

---

## Slice S4 — Mobile Store Submission Readiness (App Store & Google Play)

- **User stories covered:** #5
- **Blocked-by:** none (can run in parallel with S2/S3; touches only `apps/mobile/` and `docs/release/`)
- **Write set:**
  - `apps/mobile/assets/icon.png` (new, 1024×1024)
  - `apps/mobile/assets/adaptive-icon.png` (new, 1024×1024)
  - `apps/mobile/assets/splash-icon.png` (new, 1024×1024)
  - `apps/mobile/assets/favicon.png` (new, 48×48)
  - `apps/mobile/app.json`
  - `apps/mobile/eas.json` (new)
  - `apps/mobile/scripts/store-config.test.js` (new — runs in Jest `plugins` node project so `fs`/`path` work natively)
  - `docs/release/store-submission-checklist.md` (new)
- **Interfaces:**
  - `apps/mobile/eas.json`: `build.{development,preview,production}` and `submit.production` (secret-free skeleton).
  - `apps/mobile/app.json`: version `1.0.0`, `ios.{buildNumber,infoPlist,privacyManifests,icon}`, `android.{versionCode,adaptiveIcon,permissions,blockedPermissions}`, `splash`, `web.favicon`.
- **Acceptance criteria:**
  1. *Given* `apps/mobile/app.json` and `apps/mobile/eas.json`, *when* `store-config.test.js` runs via `mobile:test`, *then* it verifies valid semver `1.0.0`, positive `buildNumber`/`versionCode`, all required iOS usage descriptions & `ITSAppUsesNonExemptEncryption: true`, iOS `privacyManifests` (`NSPrivacyTracking: false`, accessed API types, collected data types), Android adaptive icon & permissions, non-empty PNG asset files at every referenced path, and zero placeholder secrets.
  2. *Given* `apps/mobile`, *when* `mobile:lint`, `mobile:test`, and `mobile:build` run, *then* all pass cleanly.
- **Verification command:** `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p mobile --skip-nx-cache`
- **Observable failure:** Missing asset file referenced by `app.json`; missing iOS Privacy Manifest or usage description; `eas.json` schema error or committed secret; `mobile:build` regression.

---

## Slice S5 — CI Security/Packaging Gates, Full Verification & Handoff

- **User stories covered:** #1, #2, #3, #4, #5
- **Blocked-by:** S1, S2, S3, S4
- **Write set:**
  - `.github/workflows/ci.yml`
  - `AGENTS.md`
  - `specs/m10-hardening/handoff.md` (new)
  - `specs/m10-hardening/task.md` (evidence log updated)
- **Acceptance criteria:**
  1. `.github/workflows/ci.yml` includes weekly `schedule` trigger, `dependency-audit` job (`pnpm audit --prod --audit-level=high` + `cargo deny check advisories`), and `helm-lint` job.
  2. Full verification gates pass (`nx run-many -t lint test build` on touched/affected projects, `pnpm license:check`, `pnpm audit --prod --audit-level=high`, `gitleaks`, `pnpm helm:lint`, `pnpm load-test:local`, `ws-security-check --base origin/main`).
- **Verification command:** Full M10 verification command suite recorded in `specs/m10-hardening/task.md`.

---

## Wave Schedule

- **Wave 1 (parallel):** S1 (Security Hardening) + S4 (Mobile Store Readiness) — disjoint write sets (`apps/edge`, `apps/realtime`, `apps/svc-identity`, `libs/server/*` vs `apps/mobile/`, `docs/release/`).
- **Wave 2 (parallel, after S1):** S2 (Hot-Path Tuning + Load Test) + S3 (Dockerfile + Helm Chart) — disjoint write sets (`apps/realtime`, `apps/svc-messaging`, `libs/server/kernel`, `tools/load-test/` vs `.dockerignore`, `infra/docker/`, `infra/helm/`).
- **Wave 3 (after Wave 2):** S5 (CI Gates, Full Verification & Handoff).

## Progress

- [x] S1 — Security Hardening & Dependency SCA
- [x] S2 — Realtime/Messaging Hot-Path Tuning & Load Test Harness
- [x] S3 — Multi-Stage Dockerfile & Cloud-Neutral Helm Chart
- [x] S4 — Mobile Store Submission Readiness
- [x] S5 — CI Gates, Full Verification & Handoff
