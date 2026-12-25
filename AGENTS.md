# AGENTS.md — wisetalk · Nx/pnpm monorepo: NestJS microservices + Expo app, local Docker Compose stack

Instructions for any coding agent working in this repo, in any harness. Direct user
instructions take precedence over this file.

## Status
Milestones M1–M10 landed (M10 Hardening on `m10/hardening`: `edge` security headers + streamed chunked body-cap enforcement + Valkey sliding-window rate limiter + `/health` & `/ready` + prod fail-closed checks; `realtime` global/IP/device WS caps + per-socket frame token-bucket `4429` + in-band `auth` race fix + batched multi-channel Valkey `SUBSCRIBE`/`UNSUBSCRIBE` + pipelined presence + heartbeat + `bufferedAmount` `4408` backpressure + `/ready`; `svc-identity` dedicated link rate-limit buckets + keyed HMAC IP/fingerprint keys; `server-observability`/`server-grpc`/`server-kernel` expanded log/trace redaction + tightened JWT verification + configurable `DB_POOL_MAX`; `svc-messaging` `0003_mailbox_device_expires_idx` + batched TTL cleanup; `pnpm audit --prod --audit-level=high` clean at 0 high/critical + CI `dependency-audit`/`helm-lint`/weekly schedule; dual-profile Node WS load test `pnpm load-test:local` passing 500 concurrent devices at `p95 < 300ms` + `pnpm load-test:10k` ready for AWS; multi-stage non-root `infra/docker/Dockerfile.service` + cloud-neutral `infra/helm/wisetalk/` chart; and App Store / Google Play readiness in `apps/mobile/{app.json,eas.json,assets/}` + `docs/release/store-submission-checklist.md`). Read `CONTEXT.md`, `specs/foundation/spec.md`, `specs/m10-hardening/handoff.md`, and `docs/adr/`. Pinned versions: `docs/versions.md`.

## Stack & tooling
- Node >= 24, pnpm 11 (`packageManager` in `package.json`), Nx 23 with `@nx/*` plugins; TypeScript, ESLint 9, vitest.
- Services: NestJS (gRPC between services, Kafka-compatible bus via Redpanda); Postgres, Valkey, SeaweedFS (S3), LiveKit, Grafana otel-lgtm run in Docker Compose (`infra/`).
- Mobile: Expo (SDK 57) shell, added in M1 slice S6.
- Fetch current docs for Nx, NestJS, Expo, LiveKit and SeaweedFS before using them.

## Ports
- Backend (edge): 3105. Expo: 8107. Keep both free on the development machine.
- Private block 4100-4119: all other host ports of the Compose stack (gRPC, Postgres, Valkey, Redpanda, S3, LiveKit, OTLP/Grafana). `pnpm stack:ports-check` verifies them.

## Commands
- `pnpm install --frozen-lockfile` — workspace install; `pnpm stack:install` installs `infra/` (separate lockfile).
- `pnpm stack:up` — start the local stack (needs `infra/.env` copied from `infra/.env.example`); `pnpm stack:smoke` — end-to-end smoke check; `pnpm stack:ports-check` — port block check; `pnpm stack:down` — stop and remove volumes.
- `pnpm nx run-many -t lint test build` — all projects; `pnpm nx affected -t lint test build` — changed ones. An empty project graph exits 0, so read the project list in the output.
- `pnpm license:check` — license gate.
- `pnpm nx g @wisetalk/tools:service svc-<domain> [--grpcPort N]` — new NestJS service from the svc-echo wiring (schema `<domain>`, role `svc_<domain>`, outbox, Kafka relay, gRPC health, OTel; gRPC port defaults to 4200-4999 by name, never 4100-4119). Template: `tools/plugin/src/generators/service/files`; its spec compares the generated tsconfigs, drizzle config, database and provision files, project.json targets and the outbox/inbox schema with `apps/svc-echo` (not main.ts, app module, messaging or migrations). AC-12 run: `tools/scripts/ac12-service-generator.sh` (stack up).
- Filter verbose output: `<cmd> 2>&1 | grep -E '(FAIL|ERROR|✕)' -A5 || echo 'all passed'`

## Device tiers
- M1 Expo shell (slice S6): web and simulator/emulator are enough for UI and store checks; no native builds in M1.
- Push, background, CallKit/Telecom and killed-state call behaviour → real device (deferred to M6; Release build needed for killed-state tests).
- Android emulator reaches the host at `10.0.2.2`, not `localhost`; dev uses `ws://`, not `wss://`.
- End-to-end test tool: none yet.
- On-device checklist: none yet; a human checks push, background and call flows on a physical Android device in M6.

## Delivery
- CI: GitHub Actions (`.github/workflows/ci.yml`): `nx affected -t lint test build`, license gate, dependency audit and secrets scan
- Release: none in M1
- Deploy target: none in M1 (local Compose and CI only); OKE is an open question for the infra milestone
- Environments: local Docker Compose only (`infra/docker-compose.yml`)
- Secrets location: `infra/.env` (gitignored; template `infra/.env.example`); never commit real values
- Monitoring: local Grafana otel-lgtm in the Compose stack; none beyond that
