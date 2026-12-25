# svc-echo

M1 reference service: gRPC `wisetalk.echo.v1.EchoService/CreateEcho` writes a row to its own Postgres schema `echo` as role `svc_echo`. In the same transaction it writes an `echo.created.v1` row to `echo.outbox`; a relay (`libs/server/kafka`, `FOR UPDATE SKIP LOCKED`) publishes it to Redpanda, and `EchoProjector` applies it once (dedupe on `echo.inbox.message_id`) into `echo.echo_stats.created_count`. Env: `KAFKA_BROKERS` (default 127.0.0.1:4103), `KAFKA_GROUP_ID`, `RELAY_INTERVAL_MS` (default 500). Tests need Docker; the test target builds `edge` first.

Tracing (S4c): edge and svc-echo export spans over OTLP/HTTP to `OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://127.0.0.1:4106`, otel-lgtm). `traceparent` rides the gRPC metadata, `echo.outbox.traceparent` and the Kafka header, so one `POST /v1/echo` is one trace; edge answers with the `traceparent` header. Logs go through `RedactingLogger` (`phone*`, `otp*`, `ciphertext*`, `key*` fields and `+<digits>` numbers are masked). With the stack up: `pnpm nx run svc-echo:e2e-trace` reads the trace back from Tempo.

Local run (stack up first: `pnpm stack:up`; ports per `infra/docker-compose.yml`, svc-echo gRPC on 127.0.0.1:4110, edge on 3105):

```bash
set -a; . infra/.env; set +a
export ADMIN_DATABASE_URL="postgres://wisetalk:${POSTGRES_PASSWORD}@127.0.0.1:4101/wisetalk"
export SVC_ECHO_DB_PASSWORD=dev-only-svc-echo        # pick any dev value
pnpm nx run svc-echo:provision                       # admin step: role svc_echo + schema echo
export SVC_ECHO_DATABASE_URL="postgres://svc_echo:${SVC_ECHO_DB_PASSWORD}@127.0.0.1:4101/wisetalk"
pnpm nx run svc-echo:serve &                         # migrates schema echo as svc_echo, serves gRPC
pnpm nx run edge:serve &                             # POST http://127.0.0.1:3105/v1/echo
curl -s -XPOST localhost:3105/v1/echo -H 'content-type: application/json' -d '{"text":"hello"}'
```

Dev only: gRPC between edge and svc-echo is insecure (no auth, no mTLS) until M3. Edge accepts only `application/json` bodies (415 otherwise).

Schema changes: edit `src/schema.ts`, run `pnpm exec drizzle-kit generate` in this directory, then delete the `CREATE SCHEMA` line from the new migration (the service role has no CREATE on the database; `provisionServiceSchema` makes the schema).
