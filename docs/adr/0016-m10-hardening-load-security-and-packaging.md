# 0016 — M10 Hardening: Security Controls, Dual-Profile Load Harness, and Cloud-Neutral Packaging

## Context

Milestones M1–M9 delivered the full v1 WiseTalk feature set (1:1 & group E2EE MLS messaging, media blobs, 1:1 & group E2EE LiveKit calls, multi-device QR linking & history transfer). Before closed beta and App Store / Google Play submission, four hardening gaps identified during the M10 baseline audit must be closed:

1. **Edge & realtime defense-in-depth:** `edge` lacks HTTP security headers, edge-level rate limiting, streamed body-size enforcement (chunked transfer bypasses `Content-Length` checks), and production fail-closed checks on `VALKEY_URL` / `EchoController`. `realtime` lacks WS connection caps, per-socket frame rate limits, ping/pong heartbeat, backpressure eviction, and an in-band `auth` concurrency lock. `svc-identity` shares the `refresh` rate-limit bucket with `createLinkSession` and has no rate limiter on `completeLinkSession`. `libs/server/observability` misses several secret/credential patterns in log redaction and logs raw URL paths in OTel spans. `pnpm audit --prod --audit-level=high` reports 33 high and 2 critical transitive advisories.
2. **Realtime & messaging scale bottlenecks (DoD #7: 10k concurrent WS devices, p95 < 300 ms):** `realtime` issues 5 individual Valkey `SUBSCRIBE` commands + 4 sequential presence calls per connect (50k `SUBSCRIBE` commands at 10k devices) and has no heartbeat or `bufferedAmount` guard. `svc-messaging` uses `pg.Pool`'s default `max = 10` connections, lacks a `(device_id, expires_at)` index on `messaging.mailbox` for the cap check, and runs unbounded TTL deletes. No cloud cluster exists yet for 10k testing, and `k6` is not installed in the dev/CI toolchain.
3. **Production packaging (ADR 0006):** `infra/` has only local `docker-compose.yml`; no Dockerfiles or cloud-neutral Helm chart exist yet, and `edge` has no `/health` or `/ready` endpoint for Kubernetes probes.
4. **Mobile store submission readiness:** `apps/mobile/app.json` lacks version `1.0.0`, `buildNumber`/`versionCode`, iOS `infoPlist` usage descriptions, `ITSAppUsesNonExemptEncryption`, iOS `privacyManifests`, Android adaptive icon & explicit permission allow/block lists, app icon/splash assets, and `eas.json`.

## Decision

1. **In-repo security controls without heavy framework churn:** Implement HTTP security headers, streamed body-cap enforcement, and Valkey-backed sliding-window edge rate limiting directly in `apps/edge` (reusing `ioredis` Lua scripts, with an in-memory fallback when `VALKEY_URL` is absent in unit tests). Add WS connection caps, per-socket token-bucket frame rate limits, heartbeat, and `bufferedAmount` backpressure directly in `apps/realtime`. Gate production `pnpm audit --prod --audit-level=high` and `cargo deny check advisories` in CI with a weekly schedule.
2. **Dual-profile TypeScript/Node WS load harness (`tools/load-test/`):** Use Node 24 + `ws` + local Ed25519 JWT minting (no external `k6` binary required) with two profiles: `local` (500 concurrent WS devices against real Postgres/Valkey + `svc-messaging` + `realtime` + `edge`, gated in CI/local with `p95 < 300 ms` and `0` errors) and `scale-10k` (10,000 concurrent WS devices, wave-ramped, parameterized for a remote AWS cluster per ADR 0006). Pair this with batched Valkey `SUBSCRIBE`/`UNSUBSCRIBE`, pipelined presence connect, configurable `DB_POOL_MAX`, and an additive `(device_id, expires_at)` index on `messaging.mailbox`.
3. **Shared multi-stage Dockerfile + cloud-neutral Helm chart (`infra/docker/Dockerfile.service`, `infra/helm/wisetalk/`):** One parameterized Node 24-slim non-root Dockerfile builds any of the 10 backend apps from `dist/apps/<app>/`. One cloud-neutral Helm chart ships `values.yaml`, `values-oke-free.yaml` (fits 2 OCPU / 12 GB per ADR 0006), and `values-aws-prod.yaml` (HPA, PDB, higher `DB_POOL_MAX`). Cloud-specific Terraform is deferred until an OKE/AWS account is provisioned.
4. **Secret-free store submission readiness (`apps/mobile/` + `docs/release/`):** Commit complete `app.json` metadata/privacy manifests/permissions, generated icon/splash PNG assets, `eas.json` profiles (`development`, `preview`, `production`), an automated store-config spec, and `docs/release/store-submission-checklist.md`. Actual `eas submit` and signing credentials remain manual operator steps outside git.

## Consequences

- **We accept** that the 10k-device scale run (`--profile scale-10k`) cannot execute against a single developer laptop or OKE Free Tier and remains an operator-run gate on AWS before public launch, **in exchange for** deterministic, zero-external-binary `EXEC` proof of the full online-to-online pipeline at 500 concurrent WS devices locally and in CI.
- **We accept** maintaining `pnpm.overrides` for transitive high/critical advisories until upstream packages (`@confluentinc/kafka-javascript`, `@storybook/*`, etc.) release patched versions, **in exchange for** a hard `pnpm audit --prod --audit-level=high` CI gate with zero open high production advisories.
- **We accept** a single parameterized Dockerfile requiring `nx build` (or in-container build) per service, **in exchange for** zero Dockerfile drift across 10 NestJS services.

## Alternatives

- **`k6` with `xk6-websockets`:** rejected because `k6` is not installed locally or in CI, cannot reuse `@wisetalk/server-kernel` JWT minting / `ws` framing helpers, and adds a second toolchain for load tests.
- **External API gateway (Kong/Envoy) for rate limiting & headers:** rejected for M10 because ADR 0006 targets a 2 OCPU / 12 GB OKE free cluster first; in-process `edge` + Valkey rate limiting works identically in Compose, OKE, and AWS.
- **Separate Dockerfiles per service (10 files):** rejected due to maintenance drift; all 10 services share `tools/scripts/build-app.mjs` output layout (`dist/apps/<app>/main.mjs`).

Status: proposed (2026-12-02)
