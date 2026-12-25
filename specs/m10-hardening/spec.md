# M10 — Hardening (Load Test, Security Review, Packaging & Store Readiness)

Status: draft (2026-12-02). Parent: `specs/foundation/spec.md` (M10 — Hardening, DoD #5–#8). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0006-hosting-oracle-free-then-aws.md`, `docs/adr/0016-m10-hardening-load-security-and-packaging.md`.

## Goal

Harden WiseTalk for closed beta and v1 store submission: close all high/medium security gaps uncovered across `edge`, `realtime`, `svc-identity`, observability, and production dependencies (DoD #8); optimize `realtime` and `svc-messaging` hot paths and ship a dual-profile WebSocket load-test harness that proves online-to-online Envelope delivery `p95 < 300 ms` locally at 500 concurrent devices and scales to 10k devices on AWS (DoD #7); package all 10 backend services with a multi-stage Dockerfile and cloud-neutral Helm chart (ADR 0006); and complete all repo-side Apple App Store and Google Play submission artifacts, privacy manifests, assets, and release checklists.

## Resolved decisions

| Area | Decision |
|---|---|
| Security headers & body limits (`edge`) | Disable `x-powered-by`; set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`, and `Strict-Transport-Security` in production; enforce per-route body byte caps on the actual streamed body (blocking `Transfer-Encoding: chunked` bypass); disable `/v1/echo` and require `VALKEY_URL` + `INTERNAL_AUTH_PUBLIC_KEYS` in `NODE_ENV=production`. |
| Edge & WS rate limiting | Valkey-backed sliding-window rate limiter on `edge` (in-memory fallback only when `VALKEY_URL` unset in tests) protecting unauthenticated link completion and authenticated mutation/expensive routes; `realtime` enforces global, per-IP, and per-device WS connection caps plus per-socket frame token-bucket limits (`4429`), fixes the in-band `auth` concurrency race, and supports `WS_ALLOWED_ORIGINS`. |
| Identity & observability hardening | Separate Valkey rate-limit buckets for `CreateLinkSession` and `CompleteLinkSession`; keyed HMAC-SHA256 for OTP IP/fingerprint keys; expand `redact.ts` for secrets/cookies/JWTs/passwords/unprefixed phones/`Error.cause`; sanitize tokenized paths in `httpTraceMiddleware`; tighten `internalAuthInterceptor` (`typ`, max-TTL) and `createAccessTokenVerifier` (future `iat`, `exp > iat`). |
| Dependency SCA & CI | Remediate high/critical production advisories so `pnpm audit --prod --audit-level=high` exits 0; add `dependency-audit` (`pnpm audit --prod --audit-level=high` + `cargo deny check advisories`), `helm-lint`, and weekly `schedule` trigger to `.github/workflows/ci.yml`. |
| Realtime & messaging hot-path tuning | Batch the 5 per-device Valkey `SUBSCRIBE`/`UNSUBSCRIBE` commands into one multi-channel call (fixing concurrent-subscribe race); pipeline `PresenceService.onConnect`; add WS ping/pong heartbeat and `bufferedAmount` backpressure eviction; make `pg.Pool` `max` configurable (`DB_POOL_MAX`, default 20); add `(device_id, expires_at)` index on `messaging.mailbox`; batch `TtlCleanupService.purgeExpired`. |
| Load-test harness | TypeScript/Node 24 runner in `tools/load-test/` using `ws` + local Ed25519 JWT minting; `--profile local` (500 concurrent WS devices against real Postgres/Valkey + `svc-messaging` + `realtime` + `edge`, asserting `p95 < 300 ms` and `0` errors) and `--profile scale-10k` (10k concurrent WS devices, wave-ramped, parameterized for remote AWS cluster). |
| Health & readiness probes | Add `GET /health` and `GET /ready` (Valkey ping) to `edge`, and `GET /ready` (Valkey ping) to `realtime`. |
| Container & Helm packaging | One parameterized multi-stage non-root Node 24-slim Dockerfile (`infra/docker/Dockerfile.service`) + `.dockerignore`; one cloud-neutral Helm chart (`infra/helm/wisetalk/`) with `values.yaml`, `values-oke-free.yaml`, and `values-aws-prod.yaml`, verified by `helm lint` and `helm template`. |
| Mobile store readiness | `apps/mobile/app.json` updated to `1.0.0` with `buildNumber`/`versionCode`, iOS `infoPlist` usage strings + `ITSAppUsesNonExemptEncryption: true` + `privacyManifests`, Android adaptive icon + explicit permissions/blockedPermissions, generated PNG icon/adaptive-icon/splash/favicon assets, `apps/mobile/eas.json`, automated config spec, and `docs/release/store-submission-checklist.md`. |

## User stories

1. **Edge & realtime defense against abuse and misconfiguration**
   - *Given* `edge` and `realtime` are running with production security controls enabled
   - *When* a client sends a chunked request exceeding the route body cap, floods an API/WS endpoint, opens excess WS connections, sends concurrent in-band `auth` frames, or requests `/v1/echo` in production
   - *Then* `edge` responds with `413` / `429` / `404` and security headers on every response, `realtime` rejects excess connections/frames with `4429` without leaking Valkey subscriptions, and `edge` refuses to boot in `NODE_ENV=production` without `VALKEY_URL` or `INTERNAL_AUTH_PUBLIC_KEYS`.

2. **Zero open high security findings & secret-safe observability**
   - *Given* the repository's Node and Rust dependencies, log redactor, and OTel HTTP tracer
   - *When* sensitive fields (`password`, `pollSecret`, `cookie`, raw JWT, `Basic` auth, unprefixed phone, `Error.cause`) are logged or `/v1/groups/invites/<token>` is traced, and when CI runs `gitleaks`, `pnpm audit --prod --audit-level=high`, `cargo deny check advisories`, and `ws-security-check`
   - *Then* sensitive values are redacted, invite tokens never appear in span names/attributes, and all security gates pass with zero open high findings.

3. **Verified online-to-online Envelope delivery latency under concurrent load**
   - *Given* the optimized `realtime` (batched Valkey subscribe, pipelined presence, heartbeat, backpressure) and `svc-messaging` (configurable `DB_POOL_MAX`, `(device_id, expires_at)` index, batched TTL cleanup) stack
   - *When* the load-test harness runs `--profile local` (500 concurrent WS devices exchanging Envelopes end-to-end)
   - *Then* all 500 devices authenticate, `0` delivery errors occur, online-to-online p95 delivery latency is `< 300 ms`, and the same harness accepts `--profile scale-10k` for remote 10k-device AWS execution.

4. **Cloud-neutral production packaging**
   - *Given* `infra/docker/Dockerfile.service` and `infra/helm/wisetalk/`
   - *When* an operator builds a service image and renders the Helm chart for default, OKE Free Tier, and AWS Prod profiles
   - *Then* Docker images build cleanly as non-root with `HOST=0.0.0.0`, and `helm lint` + `helm template` pass with valid probes, non-root `securityContext`, Ingress (HTTP + WS), NetworkPolicy, and zero hardcoded secrets.

5. **Store-ready mobile configuration & release checklist**
   - *Given* `apps/mobile/app.json`, `apps/mobile/eas.json`, `apps/mobile/assets/`, and `docs/release/store-submission-checklist.md`
   - *When* the store-config test suite and `mobile:build` run
   - *Then* all required App Store & Google Play fields, iOS Privacy Manifests, permissions, icons/splash assets, and EN/UK store listing docs are present, consistent, and secret-free.

## Definition of done

Tracked in `specs/m10-hardening/task.md` (`D1`–`D10`). Every row requires an `EXEC` evidence entry before closing M10.

## Deliberately does NOT do

- Does not provision cloud accounts, run Terraform against OKE/AWS, or execute the 10k-device load test on live AWS infrastructure (operator pre-launch step per ADR 0006).
- Does not run `eas submit` or commit Apple/Google signing certificates, provisioning profiles, or store API keys.
- Does not replace the local `infra/docker-compose.yml` dev workflow or introduce an external API gateway (Kong/Envoy).
- Does not add `k6` or other non-Node external load-test binaries.

## Alternatives considered

- **k6 / xk6-websockets for load testing:** rejected because `k6` is not installed in the toolchain and cannot share `@wisetalk/server-kernel` JWT minting; a Node 24 + `ws` runner runs out of the box locally and in CI.
- **Per-service Dockerfiles (10 files):** rejected due to copy-paste drift; all 10 services share identical `build-app.mjs` outputs.
- **Blocking CI on dev-only transitive advisories with no upstream patch:** rejected in favor of gating `pnpm audit --prod --audit-level=high` strictly at 0 while resolving every patchable dev advisory via `pnpm.overrides`.

## Risks

- **Transitive `pnpm.overrides` breaking runtime compatibility:** mitigated by running the full `nx run-many -t lint test build` suite and E2E/load tests after applying overrides.
- **Local macOS/CI FD & CPU variance during 500-device load test:** mitigated by wave-ramping WS connections (waves of 100) and reporting connect ramp time separately from steady-state Envelope delivery latency.
- **Helm template regressions across profiles:** mitigated by running `helm lint` and `helm template` against all 3 values files (`values.yaml`, `values-oke-free.yaml`, `values-aws-prod.yaml`) in CI.

## Open questions

None — all three scoping decisions (dual-profile load harness, Dockerfiles + cloud-neutral Helm without Terraform, and repo-side store readiness without live `eas submit`) were confirmed on 2026-12-02.

## Next implementation step

Execute Slice S1 (Security Hardening: Edge, Realtime, Identity, Observability, Dependency Audit & Security Review doc) test-first on branch `m10/hardening`.
