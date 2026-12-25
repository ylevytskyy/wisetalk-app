---
status: ratified
type: build
blocked-by: [R1 (S7 only)]
size: "9.75–16.5 d (all 9 slices counted; no stretch slices)"
---

# M1 — Platform skeleton

## Goal

M1 delivers:
- An Nx + pnpm workspace that holds the Expo app shell, the NestJS services and the shared libs.
- A local Docker Compose stack.
- One reference request path that proves the service template: edge REST → gRPC → service DB write + transactional outbox → Kafka → idempotent consumer, with one OpenTelemetry trace end to end.
- A generator that stamps new services from that template.
- GitHub Actions CI that runs `nx affected -t lint test build`, the license gate and a secrets scan.

Sources: M1 in `specs/foundation/spec.md:102`, layout `spec.md:37-63`, service rules `spec.md:65-71`, DoD 5 `spec.md:94`. ADRs: 0004 (services, outbox, gRPC, Kafka), 0005 (Nx and tags), 0006 (Compose mirrors the cloud stack).

M1 unblocks M2, because the design system needs Expo in Nx, and M3, the first real service built with the generator. Skills per slice: `verified-implement` → `tdd-deep` for behaviour; `security-review` for S2 (compose/env) and S7 (CI, first push); `workspace-playbooks` for S8.

Owner decisions on 2026-10-04:
- No deploy in M1, only local Compose and CI. The OKE question stays open (`spec.md:146`).
- Spike branches and worktrees stay until the physical-Android checks.
- CI runs in a private GitHub repo with Actions.
- Local S3 is SeaweedFS instead of MinIO. `spec.md:102` is updated in the same commit as this plan.
- M1 includes a minimal Expo shell.
- The reference path is edge plus one example service.

Out of scope for M1: Helm, Terraform and OKE; real domain services (identity etc.); the Redis pub/sub delivery hop (M4); native iOS/Android builds in CI; the crypto module (M3/M4); design tokens (M2).

## Context digest

- Repo state, checked 2026-10-04 with `git ls-files`: only docs and specs (`CONTEXT.md`, `docs/adr/0001-0007`, `specs/foundation/spec.md`, `specs/m0-spikes/*`). No code, no remote, `main` has no commits, work branch `spec/foundation`.
- `.gitignore` covers `.env`, `.env.*`, `*.p8`, `*-service-account*.json`, `node_modules/`, `target/` and `.logs/`. `git check-ignore -v .env.example` reports `.gitignore:2:.env.*`, so the example env file is hidden. The Firebase files `google-services*.json` and `GoogleService-Info.plist` are not covered.
- Local toolchain (worker, command output): node v24.13.1, pnpm 11.5.0, docker server 29.8.1, compose v5.5.1, gh 2.102.0 logged in as ylevytskyy, gitleaks at `/opt/homebrew/bin/gitleaks`. No protoc or buf binary. Docker VM: 10 CPUs, 7.65 GiB RAM (`docker info`). Host: 32 GiB, arm64.
- Latest npm versions (`npm view`, 2026-10-04):
  - nx and @nx/* 23.2.1 (MIT)
  - @nestjs/core and @nestjs/microservices 12.1.2 (MIT, node >= 20)
  - @grpc/grpc-js 1.14.5
  - @confluentinc/kafka-javascript 1.10.1 (MIT); kafkajs 2.2.4
  - @opentelemetry/sdk-node 0.222.0
  - drizzle-orm 0.45.3, drizzle-kit 0.31.11, pg 8.23.1
  - testcontainers 12.2.0, plus /postgresql and /redpanda
  - ts-proto 2.13.0 (ISC), @bufbuild/buf 1.73.0
  - license-checker-rseidelsohn 5.0.1
- Images (Docker Hub API, 2026-10-04): postgres 18.6, valkey/valkey 9.0.6, redpandadata/redpanda v26.2.3, livekit/livekit-server v1.13.7, grafana/otel-lgtm 0.35.0. MinIO is out: Docker Hub returns 404, the GitHub repo is archived with the README saying "no longer maintained", it ships as source only, and it is AGPL-3.0. SeaweedFS is Apache-2.0 and active (`gh api repos/seaweedfs/seaweedfs`); its stable image tag is picked in S2.
- Ports: WiseTalk takes **expo 8107** and **backend 3105** (edge). The other host ports (gRPC, Postgres, Valkey, Redpanda, S3, LiveKit, OTLP/Grafana) use a private block **4100-4119**. All were free by `lsof` on 2026-10-04.
- M0 `withIosScene.js` and `withArm64.js`, on branches `spike/sa-crypto` and `spike/sc-incoming` under `spikes/*/app/plugins/`. Re-implement them in `apps/mobile`; never import them (`specs/m0-spikes/plan.md:13`).
- Dependency map: S1 → {S4a, S6, S7, S8}; S2 → S4a; S4a → S4b → S4c → S5. S1 and S2 are independent.
- ASSUMED, to verify at claim time:
  - @nx/expo 23.2.1 supports Expo 57.0.26 (S6).
  - @confluentinc/kafka-javascript 1.10.1 ships prebuilt librdkafka for darwin-arm64 and linux-x64 (S4b). Fallback: kafkajs 2.2.4.
  - Nx 23 works on pnpm 11 and Node 24 without workarounds (S1).
  - The SeaweedFS S3 gateway supports SigV4 presigned PUT and GET (S2).
  - LiveKit `--dev` and otel-lgtm run on arm64 (S2).
  - The stack fits the 7.65 GiB VM (S2 measures it).
  - GitHub Actions minutes for a private repo cover M1 (S7).

### M0 carry-overs § M1: disposition

| Carry-over (`specs/m0-spikes/carry-overs.md` § M1) | Owner |
|---|---|
| UIScene and arm64 config plugins | S6 |
| License gate (JS) with the widened allowlist; node-forge (take BSD); check whether lightningcss MPL-2.0 ships | S1 (gate), S6 (check the web bundle for lightningcss) |
| `cargo deny check licenses` (Rust) | Deferred to M3, when the crypto crate enters the workspace |
| Pinned versions table, plus `expo-task-manager`, `ws` >= 8.22.0, `@noble/hashes` | S1 (`docs/versions.md`) |
| Firebase file names in `.gitignore` | S1 |
| Firebase placeholder for Android builds | Deferred to M6 (S6 has no native builds; push lands in M6) |
| Gradle ignores env as task inputs (clean between builds) | Deferred to M3/M6 (first native build); recorded in `apps/mobile/README` by S6 |
| OpenMLS default features, ubrn prerelease steps, web wasm patches | Deferred to M3 (crypto module) |
| Killed-state tests need a Release build | Deferred to M6 |
| Host addresses (10.0.2.2 vs localhost), dev ws:// vs wss:// | S6 (`apps/mobile` env config documents it) |
| Playwright ffmpeg, caller-page autoplay flag, RN stats polling | Deferred to M6 (call test harness) |

## Open rulings needed

- **R1: first push to GitHub, and what `main` holds.** Blocks: S7 only. Recommendation:
  1. Create a private `ylevytskyy/wisetalk`.
  2. Run `gitleaks detect --log-opts="--all"` over the history of every branch.
  3. Push `spec/foundation` and `m1/skeleton` only. Spike branches stay local.
  4. The owner makes `main`'s first commit by fast-forwarding it to `spec/foundation`. I never commit to `main`.
  5. M1 lands as PRs into `main`.

  Confidence: 75. The order is safe. What stays open is whether the owner later wants the spike history on GitHub.
- **R2: is the OKE Basic control plane free?** (`spec.md:146`). Blocks nothing in M1, since there is no deploy. It stays open for the infra milestone.

## Slices

Branches: the orchestrator commits this plan on `spec/foundation`, then creates the integration branch `m1/skeleton` from it. Every slice works in its own worktree, `../wisetalk-wt/m1-<slice>`, on branch `m1/<slice>` off `m1/skeleton`, and the orchestrator merges it back after verifying. One ledger line per verified slice goes in § Progress ledger.

Sizes are owner-calendar days including review. For calibration, M0 agent slices took 0.5-1 h of agent time each (SA-4 about 35 min, SB-3 about 1 h; their GO-NO-GO §5 and §7). The day figures are dominated by verify/review rounds and owner checks, not by typing.

1. **Slice S1: workspace, boundaries, license gate.** Blocked by: none; can start immediately.
   Outcome: `pnpm nx run-many -t lint test build` is green on a fresh clone, and the boundary test proves that a cross-scope import or an app→app import fails lint.
   Gates: AC-1, AC-2, AC-3. TDD entry seam: the `@nx/enforce-module-boundaries` config and the license-gate script. First red test: a Vitest test lints a fixture in which a `scope:client` lib imports a `scope:server` lib, and expects ESLint errors. The fixtures are excluded from the normal `lint` target.
   Size: 1–1.5 d. Basis: one workspace init, an ESLint flat config with tags, one fixture test and one license script.
   Also: `.gitignore` gains the Firebase file names, and the pinned versions table moves to `docs/versions.md` (see the disposition table).

2. **Slice S2: local stack.** Blocked by: none; can start immediately.
   Outcome: `pnpm stack:up && pnpm stack:smoke` starts Postgres, Valkey, Redpanda, SeaweedFS S3, LiveKit dev and otel-lgtm on 127.0.0.1 ports 4100-4119. The smoke script then proves that each service works.
   Gates: AC-4, AC-5. TDD entry seam: `infra/smoke`, with one check per service, which exits non-zero on the first failure. First red test: run smoke with SeaweedFS stopped; it must exit non-zero and name `s3`.
   Size: 1–1.5 d. Basis: six services, each with a healthcheck and a functional probe. The compose file of an earlier project already shows two of the six patterns.
   Also: un-ignore `.env.example` in `.gitignore` and commit it with placeholders.

3. **Slice S4a: reference path, edge → gRPC → service DB.** Blocked by: S1, S2.
   Outcome: `POST /v1/echo` on `edge` (port 3105) calls `svc-echo` over gRPC. The service writes a row to its own Postgres schema `echo`, and the response returns the row's id. The `svc_echo` role cannot read another schema. This slice creates `libs/contracts/proto` (buf lint plus ts-proto codegen as an Nx target), `libs/server/kernel` (config, health, bootstrap), `libs/server/grpc` and `libs/server/testing` (Testcontainers helpers).
   Gates: AC-6, AC-7. TDD entry seam: the `svc-echo` gRPC handler, tested against Testcontainers Postgres. First red test: `CreateEcho` returns an id that a `SELECT` in schema `echo` finds.
   Size: 2–3 d. Basis: a proto and codegen target, two Nest apps, a Drizzle schema with a migration runner, a per-schema role and four libs.

4. **Slice S4b: transactional outbox → Kafka → idempotent consumer.** Blocked by: S4a.
   Outcome: `svc-echo` writes `echo.created.v1` to `echo.outbox` in the same transaction as the business row. A relay publishes the event to Redpanda. A consumer module in `svc-echo` (`EchoProjector`) applies it once, deduplicated through `echo.inbox` (unique `message_id`, `INSERT … ON CONFLICT DO NOTHING`), and increments `echo.echo_stats.created_count`. One `POST` yields a count of +1 even when the relay re-sends. With Redpanda down, the row stays pending and is delivered once the broker is back. This slice creates `libs/server/kafka` (relay, producer, consumer, inbox helper).
   Gates: AC-8, AC-9. TDD entry seam: the relay's `sweepOnce()` and the consumer's inbox insert. First red test: publishing one outbox row twice yields one inbox row and `created_count` +1.
   Size: 2–3 d. Basis: a relay with `SKIP LOCKED`, the inbox dedup, a Kafka wrapper, four integration tests on Testcontainers Redpanda; the relay shape comes from an earlier project.

5. **Slice S4c: one trace across the path, plus log redaction.** Blocked by: S4b.
   Outcome: one `POST /v1/echo` returns a `traceparent` response header, and otel-lgtm holds one trace with that id. The trace has spans for edge HTTP, the gRPC client and server, the DB insert, the relay publish and the Kafka consume. Logs mask any phone number, OTP, ciphertext or key field. This slice creates `libs/server/observability`: SDK init, `traceparent` stored in the outbox row and carried in Kafka headers, and the redactor.
   Gates: AC-10, AC-11. TDD entry seam: the observability lib. First red test: after an outbox hop, the consumer span's trace id equals the producing request's trace id.
   Size: 1–2 d. Basis: SDK init, one manual propagation hop, a Tempo query in a test and redactor unit tests.

6. **Slice S5: service generator.** Blocked by: S4c.
   Outcome: `pnpm nx g @wisetalk/tools:service svc-foo` creates a service that boots, answers its gRPC health check and passes lint, test and build. The service is wired to kernel, gRPC, outbox, Kafka and OTel, has its own schema and role, and carries the tags `type:app,scope:server`.
   Gates: AC-12. TDD entry seam: the generator in `tools/`, tested with an Nx devkit `Tree`. First red test: generating `svc-foo` into an empty tree yields `apps/svc-foo/project.json` with the server tags.
   Size: 1–2 d. Basis: one generator copying the `svc-echo` template with name substitution, a tree test and one generate-build-boot run.

7. **Slice S6: Expo app shell.** Blocked by: S1.
   Outcome: `apps/mobile` uses Expo 57 Router with the New Architecture. It builds for web with `nx build mobile`, passes lint and a Jest render test, and includes the UIScene and arm64 config plugins, re-implemented. `expo prebuild` output carries the UIScene adoption, `ARCHS=arm64` on iOS, and `reactNativeArchitectures=arm64-v8a` on Android. The Metro port is 8107.
   Gates: AC-13, AC-14. TDD entry seam: the config plugins as pure functions over Expo config. First red test: applying `withArm64` to a base config sets the Gradle property `reactNativeArchitectures=arm64-v8a`.
   Size: 1–2 d. Basis: the @nx/expo app generator, two plugins ported from M0 and a prebuild check.

8. **Slice S7: GitHub repo and CI.** Blocked by: S1, R1.
   Outcome: a PR to `main` in the private repo runs three jobs: `nx` (affected lint, test and build), `license` and `gitleaks`. A PR that adds a cross-scope import goes red; the clean PR goes green. S7 also adds an `integration` job (Testcontainers) for the S4 slices merged so far. S4 slices that land after S7 extend that job.
   Gates: AC-15, AC-16. TDD entry seam: `.github/workflows/ci.yml`. First red test: a throwaway PR with a cross-scope import fails the `nx` job.
   Size: 0.5–1 d. Basis: one workflow with the Nx SHAs action, a pnpm cache and three or four jobs. An existing workflow of another project covers the setup.
   Note: the "local + CI" parts of AC-2 and AC-3 get their CI half proven here.

9. **Slice S8: workspace registration.** Blocked by: S1.
   Outcome: `wisetalk` appears in the workspace `projects.yaml` (path `mine/wisetalk`, `port` 3105 backend, Expo port 8107 noted). It has an `AGENTS.md` with stack, commands and a `## Delivery` section. `ws-doctor` and `ws-docs-lint` report no errors for it.
   Gates: AC-17. TDD entry seam: none; this is registry data, and the ws checks are the test.
   Size: 0.25–0.5 d. Basis: one registry entry and one AGENTS.md.

Size sum: S1 1–1.5 + S2 1–1.5 + S4a 2–3 + S4b 2–3 + S4c 1–2 + S5 1–2 + S6 1–2 + S7 0.5–1 + S8 0.25–0.5 = 9.75–16.5 d, with all 9 slices counted.

Waves:
- W1: S1, S2 (separate worktrees)
- W2: S4a, S6, S7 (after R1), S8
- W3: S4b
- W4: S4c
- W5: S5

## Gates

### AC-1 — Workspace builds, lints and tests from a fresh clone
- Kind:       structural
- Where:      local, fresh `git clone` of the branch into a temp dir
- Command:    `pnpm install --frozen-lockfile && pnpm nx run-many -t lint test build`
- Passes iff: exit 0, and the run output lists every project created so far (it never reports "no projects")
- Fails when: lockfile drift; an untracked file the build depends on; an empty project graph (false green: run-many over zero projects exits 0)
- Baseline:   2026-10-04: no `package.json` or `nx.json` in the repo
- Perturbation: delete one tracked lib file the build imports → exit non-zero
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-2 — Module boundaries are enforced
- Kind:       functional
- Where:      local (CI half proven in S7)
- Command:    `pnpm nx test tools-lint-boundaries`. A Vitest suite runs ESLint's Node API over `tools/lint-fixtures/{client-imports-server,app-imports-app}` and expects `@nx/enforce-module-boundaries` errors. The fixtures are excluded from every `lint` target.
- Passes iff: both fixtures produce boundary errors (test green), and `pnpm nx run-many -t lint` on the real projects exits 0 with zero boundary violations
- Fails when: tags are missing from a `project.json`; the rule is off or set to warn; a path alias hides the import; fixtures leak into the real `lint` target and make AC-1 red
- Baseline:   2026-10-04: no ESLint config exists
- Perturbation: set the rule to `warn` → the fixture test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-3 — License gate rejects licenses outside the allowlist
- Kind:       functional
- Where:      local (CI half proven in S7)
- Command:    `pnpm license:check`: license-checker-rseidelsohn 5.0.1 over production deps, allowlist from `specs/m0-spikes/plan.md:10`, exact SPDX ids, dual licenses split on `OR`
- Passes iff: exit 0 on the real tree, and a non-zero exit naming the package when the fixture `tools/license-fixtures/gpl` (declaring `GPL-3.0`) is included
- Fails when: the allowlist matches substrings (`GPL` inside `LGPL`); dual licenses are not split; dev deps are excluded without the script printing that it excluded them
- Baseline:   2026-10-04: no JS deps in the repo. The M0 spikes ran the checker by hand (`spikes/*/evidence/licenses.txt` on the spike branches)
- Perturbation: the GPL-3.0 fixture → non-zero exit
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-4 — Every stack service works, not just starts
- Kind:       functional
- Where:      local Docker (7.65 GiB VM)
- Command:    `pnpm stack:up && pnpm stack:smoke`
- Passes iff: smoke exits 0 after all of these checks:
  - Postgres answers `select 1`.
  - Valkey answers `PING` with `PONG`.
  - Redpanda: create a topic, produce a payload and consume the same payload.
  - SeaweedFS: a presigned PUT, then a presigned GET returns the same bytes.
  - LiveKit lists rooms with a token signed by the dev key.
  - The OTLP endpoint accepts a test span, and Tempo returns it by trace id.
- Fails when: a container reports healthy but the service is unusable (the healthcheck-only false green); presigning is unsupported; host ports are wrong; a required env var is missing (compose must fail fast with `:?`)
- Baseline:   2026-10-04: no compose file in the repo
- Perturbation: `docker compose stop seaweedfs` → smoke exits non-zero and names `s3`
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-5 — The stack fits the memory budget and binds to localhost
- Kind:       structural
- Where:      local Docker
- Command:    `docker stats --no-stream --format '{{.Name}} {{.MemUsage}}'` after smoke; `pnpm stack:ports-check`, which parses `docker compose config --format json` and fails on any published port whose `host_ip` is not `127.0.0.1` or which falls outside 4100-4119
- Passes iff: total stack memory ≤ 4 GiB, which leaves room for services and Testcontainers in the 7.65 GiB VM; ports-check exits 0
- Fails when: a service binds `0.0.0.0`; Redpanda runs with default memory and grabs most of the VM
- Baseline:   2026-10-04: VM 7.65 GiB, nothing running for wisetalk
- Perturbation: (a) change one port mapping to `4101:…` without `127.0.0.1` → ports-check non-zero; (b) set Redpanda `--memory 5G` → measured total > 4 GiB, gate red
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-6 — An echo request crosses edge → gRPC → service DB
- Kind:       functional
- Where:      local stack up; Testcontainers in tests
- Command:    `pnpm nx run-many -t test -p edge svc-echo`; `curl -s -XPOST localhost:3105/v1/echo -H 'content-type: application/json' -d '{"text":"WT-M1-SENTINEL"}'`; `pnpm nx run contracts-proto:generate && git diff --exit-code libs/contracts`
- Passes iff: the response carries an id; `select text from echo.echo where id=$id` returns the sentinel; edge has no DB connection configured; the codegen diff is empty
- Fails when: edge writes the DB directly; gRPC is stubbed in the tested path (false green); committed codegen output is stale
- Baseline:   2026-10-04: no services
- Perturbation: stop `svc-echo` → edge returns 503 / UNAVAILABLE, not 200
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-7 — Database-per-service isolation
- Kind:       functional
- Where:      Testcontainers Postgres
- Command:    an integration test using `libs/server/testing` that connects as role `svc_echo`
- Passes iff: `svc_echo` can read and write schema `echo`, and a `select` on a second fixture schema fails with permission denied
- Fails when: services connect as superuser, or as owner of all schemas
- Baseline:   2026-10-04: no DB
- Perturbation: grant `svc_echo` usage on the fixture schema → test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-8 — Outbox gives an exactly-once effect at the consumer
- Kind:       functional
- Where:      Testcontainers Postgres and Redpanda
- Command:    `pnpm nx test svc-echo --testPathPattern outbox` and `pnpm nx test server-kafka`
- Passes iff:
  - (a) The business row and the outbox row commit or roll back together: a forced error after the insert leaves neither.
  - (b) The relay publishing the same row twice yields one `echo.inbox` row and `created_count` +1.
  - (c) Two relay instances sweeping concurrently over 100 rows publish each `message_id` exactly once (the test counts consumed messages per id).
  - (d) One real `POST /v1/echo` through edge yields `created_count` +1 within 10 s.
- Fails when: the publish happens inside the DB transaction; dedup is keyed on the Kafka offset instead of `message_id`; the test uses a mocked producer (false green)
- Baseline:   2026-10-04: none
- Perturbation: (b) drop the inbox unique constraint, which makes `ON CONFLICT DO NOTHING` a no-op → count +2, test fails; (c) remove `SKIP LOCKED` / `FOR UPDATE` → duplicates counted, test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-9 — A broker outage does not lose events
- Kind:       functional
- Where:      Testcontainers Redpanda
- Command:    the outage test in the AC-8 suite
- Passes iff: with Redpanda paused, `POST` still commits and the outbox row stays unpublished; after unpause the consumer applies the event within 30 s
- Fails when: the relay marks rows as sent before the ack; the edge request fails because Kafka is down
- Baseline:   2026-10-04: none
- Perturbation: mark the row as sent before `await send()` → the event is lost and the test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-10 — One trace id across HTTP, gRPC, DB, outbox and Kafka
- Kind:       functional
- Where:      local stack (otel-lgtm)
- Command:    e2e test: `POST /v1/echo`, read the `traceparent` response header, query Tempo `/api/traces/<id>`
- Passes iff: the response has a `traceparent` header, and its trace contains spans from `edge`, `svc-echo` (gRPC server and DB), the relay publish and the consumer
- Fails when: the trace breaks at the outbox hop because the relay starts a new trace; spans go only to the console; the test reads only the edge's own span
- Baseline:   2026-10-04: none
- Perturbation: stop storing `traceparent` in the outbox row → the consumer span gets a different trace id and the test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-11 — Logs never carry phone numbers, OTPs, ciphertext or keys
- Kind:       functional
- Where:      unit tests in `libs/server/observability`; log capture during the AC-6 e2e run
- Command:    `pnpm nx test server-observability`; the AC-6 e2e run with logs captured to `.logs/m1-ac11.log`, then `grep -c WT-M1-SENTINEL .logs/m1-ac11.log`
- Passes iff: log calls with fields `phone`, `otp`, `ciphertext` or `key*`, and a `+380…` number inside free text, all come out redacted; the grep count is 0
- Fails when: redaction matches only top-level keys; the e2e run logs the request body
- Baseline:   2026-10-04: none
- Perturbation: (a) remove the free-text phone pattern → unit test fails; (b) add a debug log of the raw request body in edge → grep count > 0, gate red
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-12 — A generated service is complete, boots and passes all targets
- Kind:       functional
- Where:      local stack up
- Command:    `pnpm nx g @wisetalk/tools:service svc-gentest --no-interactive && pnpm nx run-many -t lint test build -p svc-gentest && pnpm nx serve svc-gentest` (background), then a gRPC health check on its port, then removal
- Passes iff: every command exits 0; the health check returns SERVING; the generated project carries the tags `type:app,scope:server`, its own schema/role migration, OTel init and an outbox table; the generator tree test passes
- Fails when: the generator output drifts from the `svc-echo` wiring; the generated test is empty (false green)
- Baseline:   2026-10-04: none
- Perturbation: drop the OTel import from the template → the generated-service test that asserts tracer init fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-13 — The Expo shell builds for web and tests
- Kind:       structural
- Where:      local (CI half proven in S7)
- Command:    `pnpm nx run-many -t lint test build -p mobile`
- Passes iff: exit 0, the web export directory is non-empty, and the Jest render test renders the root route
- Fails when: an Nx/Expo version mismatch; a test that renders nothing
- Baseline:   2026-10-04: none
- Perturbation: break an import in the root layout → build fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-14 — Prebuild carries UIScene and arm64
- Kind:       functional
- Where:      local
- Command:    `pnpm nx run mobile:prebuild --clean` into a temp copy, then grep the generated `ios/` for scene adoption (`UIApplicationSceneManifest` in Info.plist and the scene delegate in AppDelegate) and for `ARCHS = arm64`, and grep `android/gradle.properties` for `reactNativeArchitectures=arm64-v8a`
- Passes iff: all three are present and the plugin unit tests pass
- Fails when: the plugins are registered but do nothing on the current Expo template
- Baseline:   M0 used these plugins on `spike/sa-crypto` and `spike/sc-incoming`. The SA-4 clean-prebuild log is gitignored at `../wisetalk-wt/sa-crypto/spikes/sa-crypto/.logs/sa4-prebuild-clean.log`, cited in the sa-crypto GO-NO-GO §4.
- Perturbation: remove `withIosScene` from the app config → the scene grep fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-15 — CI runs on PRs and can go red
- Kind:       functional
- Where:      GitHub Actions, private repo
- Command:    `gh pr create` for the clean PR, then `gh pr checks --watch`; a throwaway PR with a cross-scope import, then `gh pr checks`
- Passes iff: the clean PR is green with the jobs `nx`, `license` and `gitleaks` (plus `integration` once S4a has merged), and the `nx` job log lists at least one affected project; the planted PR is red on `nx`
- Fails when: the `nx affected` base SHA is wrong, so no project is affected and the job goes green on nothing; jobs are skipped on PRs
- Baseline:   2026-10-04: no remote, no workflow
- Perturbation: the planted PR itself
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-16 — No secret in pushed history
- Kind:       functional
- Where:      local before the first push, then CI
- Command:    run `gitleaks detect --log-opts="--all"` in `mine/wisetalk` before pushing; run the same command once on a temp clone with a committed fake AWS-format key to prove the local scan can fail; CI's gitleaks job runs on every PR
- Passes iff: 0 findings on the real repo, ≥1 finding on the temp clone, and the CI job is red on a throwaway PR with a planted fake key
- Fails when: the scan covers only the current branch; `.env` or Firebase files are tracked
- Baseline:   2026-10-04: `.env` untracked (`git ls-files`); Firebase files live in `~/.config/wisetalk/`
- Perturbation: the temp clone and the planted PR above
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-17 — The workspace knows WiseTalk
- Kind:       structural
- Where:      workspace root
- Command:    `.workspace/bin/ws-doctor` and `.workspace/bin/ws-docs-lint` (flags per `workspace-playbooks`)
- Passes iff: `wisetalk` is listed with no errors from either tool; its `port` 3105 is unique; its AGENTS.md has `## Delivery`; the root commit contains only wisetalk changes
- Fails when: the port is duplicated; the Delivery section is missing; the commit sweeps in unrelated `projects.yaml` edits
- Baseline:   2026-10-04: not registered yet
- Perturbation: temporarily set `port: 3103` (taken) → `ws-doctor` reports a duplicate
- Grade:      EXEC | CODE | INFER
- Artifact:

## Handoff briefs

### Brief — Slice S1
Goal: an Nx 23 + pnpm workspace with module-boundary enforcement and a license gate. Gates AC-1, AC-2 and AC-3 must pass.
Where: worktree `../wisetalk-wt/m1-s1` on branch `m1/s1`. The orchestrator creates both off `m1/skeleton` before dispatch.
Context: read `specs/m1-skeleton/plan.md` § S1, AC-1 to AC-3 and the carry-over disposition table first; they are your requirements.
- Layout and tags: `specs/foundation/spec.md:37-63`.
- License allowlist: `specs/m0-spikes/plan.md:10`.
- Versions verified 2026-10-04: nx and @nx/* 23.2.1, node v24.13.1, pnpm 11.5.0, license-checker-rseidelsohn 5.0.1.
- `.gitignore`: add `google-services*.json` and `GoogleService-Info.plist`. Leave `.env.*` to S2.
- Move the pinned table from `specs/m0-spikes/plan.md:17-37` into `docs/versions.md`. Add `expo-task-manager` 57.0.21 (check its license with `npm view`), `ws` 8.22.0 (MIT) and `@noble/hashes` 2.4.0 (MIT).
- Do not touch `spikes/`, `.env`, `infra/` or other branches. Never commit to `main`. No Co-Authored-By trailers.
Skills to load: verified-implement, tdd-deep.
Done means: the AC-1 command exits 0 from a fresh clone of `m1/s1`; the AC-2 and AC-3 perturbations go red, then back to green; the work is committed on `m1/s1`.
Report: under 300 words to the orchestrator.
- Open with `stopped_because:`, one of `done` / `context_limit` / `blocked_on_user` / `blocked_on_dependency` / `error`.
- Terse: telegraphic findings, no narrative or hedging. Code, commands, errors and paths verbatim.
- Every factual claim carries `path:line` or the command run; otherwise tag it `INFER`.
- Files, not pasted text. Long output goes to a file under `.logs/`; return the path and a summary of at most 5 lines. Verification runs write their raw log there; report command, exit code and log path.
- Close with ONE self-critique block: weaknesses and assumptions only where they could change the verdict (or say none), then `Confidence: 0-100` and one sentence.

### Brief — Slice S2
Goal: `infra/docker-compose.yml` plus `pnpm stack:up`, `stack:smoke`, `stack:ports-check` and `stack:down`. Gates AC-4 and AC-5 must pass.
Where: worktree `../wisetalk-wt/m1-s2` on branch `m1/s2`, which the orchestrator creates off `m1/skeleton`. S1 runs in parallel, so there is no root `package.json` yet. Put the scripts under `infra/` as Node scripts with their own `infra/package.json`. The orchestrator wires pnpm aliases at merge.
Context: read `specs/m1-skeleton/plan.md` § S2, AC-4, AC-5 and the context digest's port block first.
- Images checked 2026-10-04: postgres 18.6, valkey/valkey 9.0.6, redpandadata/redpanda v26.2.3, livekit/livekit-server v1.13.7 (`--dev`), grafana/otel-lgtm 0.35.0.
- SeaweedFS (`chrislusf/seaweedfs`, Apache-2.0) S3 gateway replaces MinIO, which is archived and has no image. Pick a stable tag and record it.
- Docker VM: 7.65 GiB.
- Host ports: `127.0.0.1` only, within 4100-4119.
- Include healthchecks and `:?` required-env guards.
- Credentials come from `.env` (gitignored). Un-ignore `.env.example` in `.gitignore` (currently matched by `.env.*` on line 2) and commit placeholders. Never print `.env` values.
- Do not touch the workspace config files S1 owns.
Skills to load: verified-implement, tdd-deep, security-review.
Done means: AC-4 smoke exits 0, and the SeaweedFS-stopped perturbation exits non-zero naming `s3`; AC-5 memory is at most 4 GiB and both perturbations flip the gate; the work is committed on `m1/s2`.
Report: under 300 words to the orchestrator.
- Open with `stopped_because:`, one of `done` / `context_limit` / `blocked_on_user` / `blocked_on_dependency` / `error`.
- Terse: telegraphic findings, no narrative or hedging. Code, commands, errors and paths verbatim.
- Every factual claim carries `path:line` or the command run; otherwise tag it `INFER`.
- Files, not pasted text. Long output goes to a file under `.logs/`; return the path and a summary of at most 5 lines. Verification runs write their raw log there; report command, exit code and log path.
- Close with ONE self-critique block: weaknesses and assumptions only where they could change the verdict (or say none), then `Confidence: 0-100` and one sentence.

## Progress-board snippet
- [ ] **[M1 Platform skeleton](specs/m1-skeleton/plan.md)**: 9.75–16.5 d. Nx, Compose, service template (outbox/gRPC/OTel) and CI; unblocks M2/M3.

## Progress ledger

- 2026-10-04: plan drafted. Skeptic review: 12 findings, all folded in (ports, AC-1/AC-2 conflict, worktrees, `.env.example`, consumer owner, lib ownership, carry-over disposition, refs, perturbations, CI jobs, outcome/gate gaps, size calibration). Ratified by owner 2026-10-04 (plan only; R1 push still needs explicit owner OK at S7).
- 2026-10-04: S1 verified and merged into `m1/skeleton` (d897383, fd09d36). AC-1 rerun by orchestrator on a fresh clone, `--skip-nx-cache`, exit 0, 5 projects (`.workspace/logs/m1s1-verify2.log`). Review found SPDX `AND` bypass in the license gate; fixed test-first, rechecked. Open: `license:check` scans 0 production packages today (vacuous pass); owner to decide on CC0-1.0 in allowlist (`--all` fails on dev-only spdx data packages).
- 2026-10-04: S2 verified and merged into `m1/skeleton` (cf7409f, 7a58946). Code-reviewer plus security lens found a flaky LiveKit negative check and a `SMOKE_ONLY` false green; both fixed test-first. AC-4 smoke, ports-check, mem-check rerun by orchestrator on the merged branch, all exit 0, 1.13 GiB measured (`.workspace/logs/m1-merged-ac4b.log`). Root aliases `stack:install|up|smoke|ports-check|down` wired. CI (S7) needs `infra/.env` from `infra/.env.example`.
- 2026-10-05: S4b verified and merged into `m1/skeleton` (m1/s4b, 17 commits). AC-8/AC-9 suites rerun by orchestrator, exit 0 (svc-echo 6 tests, server-kafka 9); merged `run-many` exit 0 (`.logs/m1-merged-s4b.log`). Reviewer found a poison-message partition stall (missing/non-UUID `message-id`); fixed test-first (log+skip, bounded backoff on transient errors), no dead-letter topic. Open for S7 CI: linux-x64 prebuilt of `@confluentinc/kafka-javascript`; default `KAFKA_BROKERS` not run against `pnpm stack:up`.
- 2026-10-05: S4c verified and merged into `m1/skeleton` (m1/s4c, 18 commits). Verifier reran on the branch: `run-many` exit 0 (12 projects, `.logs/v2b.log`), `svc-echo:e2e-trace` exit 0 (AC-10, six spans in one Tempo trace), AC-11 sentinel grep 0 (`.logs/v-ac11.log`), license, gitleaks and security-check exit 0. Reviewer: no blockers; `RedactingLogger` could throw on pathological input, fixed test-first (`[UNREDACTABLE]`). Open: dependency audit REVIEW (22 vulns, all via `apps/mobile`, no baseline run); network layer not scanned; redactor matches key prefixes only (`userPhone`, `privateKeyPem` pass through); no test that edge ignores an inbound `traceparent`, and the span path is the raw URL; S5 generator must emit the outbox `traceparent` column (relay selects it unconditionally); no span flush on shutdown; svc-echo container start flakes unreproduced (`fileParallelism: false`); AC-11 redaction proof (count 2 without redaction) is the worker's, not rerun.
- 2026-10-05: S5 verified and merged into `m1/skeleton` (m1/s5, 11 commits). Independent verifier reran: `run-many` exit 0 (13 projects, `--skip-nx-cache`), tools vitest 38/38, AC-12 script exit 0 (health SERVING, `outbox.traceparent` present, tree and DB clean after), `svc-echo:e2e-trace` exit 0, license and security-check exit 0 (dependencies REVIEW: 22 vulns from `apps/mobile`, network SKIP). Perturbations red: OTel import dropped from template, drift line in `provision.ts`. Reviewer found the AC-12 script's cleanup could delete an existing service on the 'already exists' exit; fixed test-first (82c2d4f RED, 746f05b GREEN) and refuted by rerun with `svc-echo`, `pg-x`, `svc-Foo`, empty arg (exit 2, tree and `echo` schema intact). Generator also rejects `pg_*`, `public`, `information_schema` and schemas already declared in `apps/*`. Open: default gRPC port is a name hash with no collision check; generated services have relay and publisher but no consumer; `pnpm-lock.yaml` re-resolved `brace-expansion` 5.0.9→5.0.12; `tools/plugin/package.json` lacks `type: module`; generated migrations are proven only by the AC-12 serve run; svc-echo e2e needs `infra/.env` present in the worktree.
- 2026-10-05: S7 built and verified on PR #1 (`m1/s7` → `main`, not merged). R1 executed: private `ylevytskyy/wisetalk`, gitleaks over `spec/foundation` and `m1/skeleton` clean (the 3299 findings in `--all` are all `spikes/*` vectors, unpushed), owner pushed `main` = `spec/foundation`. Run 37268181697: `nx` (15 affected projects, base eb8b431), `license`, `gitleaks`, `integration` (svc-echo e2e-trace) all green; checked with `gh pr checks 1`. Red probe PR #2 (cross-scope import, closed, branch deleted): `nx` failed on `@nx/enforce-module-boundaries` (run 37268585932); a planted key made `gitleaks` fail (run 37268932796). AC-15 and AC-16 EXEC. Open: Testcontainers specs run in both `nx` and `integration`; docs-only PR leaves `nx affected` empty (warns, does not fail); dependency audit REVIEW and network scan still open; spike branches stay local.

## Machine-readable
```json
{
  "milestone": "M1",
  "size": "9.75-16.5 d",
  "slices": [
    {"id": "S1", "title": "Workspace + boundaries + license gate", "blockedBy": [], "gates": ["AC-1", "AC-2", "AC-3"], "size": "1-1.5 d", "seam": "enforce-module-boundaries fixture test + license script"},
    {"id": "S2", "title": "Local stack", "blockedBy": [], "gates": ["AC-4", "AC-5"], "size": "1-1.5 d", "seam": "infra/smoke"},
    {"id": "S4a", "title": "edge -> gRPC -> service DB", "blockedBy": ["S1", "S2"], "gates": ["AC-6", "AC-7"], "size": "2-3 d", "seam": "svc-echo gRPC handler"},
    {"id": "S4b", "title": "Outbox -> Kafka -> idempotent consumer", "blockedBy": ["S4a"], "gates": ["AC-8", "AC-9"], "size": "2-3 d", "seam": "relay sweepOnce + inbox insert"},
    {"id": "S4c", "title": "One trace + log redaction", "blockedBy": ["S4b"], "gates": ["AC-10", "AC-11"], "size": "1-2 d", "seam": "libs/server/observability"},
    {"id": "S5", "title": "Service generator", "blockedBy": ["S4c"], "gates": ["AC-12"], "size": "1-2 d", "seam": "tools service generator"},
    {"id": "S6", "title": "Expo app shell", "blockedBy": ["S1"], "gates": ["AC-13", "AC-14"], "size": "1-2 d", "seam": "config plugins"},
    {"id": "S7", "title": "GitHub repo + CI", "blockedBy": ["S1", "R1"], "gates": ["AC-15", "AC-16"], "size": "0.5-1 d", "seam": ".github/workflows/ci.yml"},
    {"id": "S8", "title": "Workspace registration", "blockedBy": ["S1"], "gates": ["AC-17"], "size": "0.25-0.5 d", "seam": "projects.yaml + ws-doctor/ws-docs-lint"}
  ],
  "gates": [
    {"id": "AC-1", "kind": "structural", "passesIff": "fresh clone install + run-many lint test build exit 0 over a non-empty graph"},
    {"id": "AC-2", "kind": "functional", "passesIff": "fixture test sees boundary errors; real lint has zero violations"},
    {"id": "AC-3", "kind": "functional", "passesIff": "license check exit 0 on tree, non-zero on GPL-3.0 fixture"},
    {"id": "AC-4", "kind": "functional", "passesIff": "smoke proves each of 6 services functionally"},
    {"id": "AC-5", "kind": "structural", "passesIff": "stack <= 4 GiB; all ports 127.0.0.1 within 4100-4119"},
    {"id": "AC-6", "kind": "functional", "passesIff": "POST /v1/echo id found in echo schema via gRPC; codegen diff empty"},
    {"id": "AC-7", "kind": "functional", "passesIff": "svc_echo role denied on other schema"},
    {"id": "AC-8", "kind": "functional", "passesIff": "atomic outbox; duplicate publish -> +1; concurrent relays publish once; real POST -> +1"},
    {"id": "AC-9", "kind": "functional", "passesIff": "broker paused -> event applied within 30 s after resume"},
    {"id": "AC-10", "kind": "functional", "passesIff": "traceparent header; one trace spans edge, gRPC, DB, relay, consumer"},
    {"id": "AC-11", "kind": "functional", "passesIff": "phone/otp/ciphertext/key redacted; sentinel count 0 in e2e logs"},
    {"id": "AC-12", "kind": "functional", "passesIff": "generated service passes lint test build, boots, health SERVING"},
    {"id": "AC-13", "kind": "structural", "passesIff": "mobile lint test web build exit 0"},
    {"id": "AC-14", "kind": "functional", "passesIff": "prebuild has UIScene, iOS ARCHS arm64, Android arm64-v8a"},
    {"id": "AC-15", "kind": "functional", "passesIff": "clean PR green with nx/license/gitleaks and non-empty affected; planted PR red"},
    {"id": "AC-16", "kind": "functional", "passesIff": "0 findings all history; scan flags planted key locally and in CI"},
    {"id": "AC-17", "kind": "structural", "passesIff": "ws-doctor and ws-docs-lint clean for wisetalk; port unique"}
  ],
  "openRulings": [
    {"id": "R1", "question": "First GitHub push and main's first commit", "blocks": ["S7"], "confidence": 75},
    {"id": "R2", "question": "Is OKE Basic control plane free?", "blocks": [], "confidence": 0}
  ]
}
```
