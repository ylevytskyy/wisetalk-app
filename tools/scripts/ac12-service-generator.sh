#!/usr/bin/env bash
# AC-12: generate a service, run its lint/test/build, boot it against the local stack, check gRPC health, remove it.
# Needs `pnpm stack:up` and infra/.env (override the path with ENV_FILE). Usage: tools/scripts/ac12-service-generator.sh [svc-name]
set -euo pipefail
cd "$(dirname "$0")/../.."
NAME="${1-svc-gentest}"
# Same rule as the generator (tools/plugin/src/generators/service/generator.ts); checked before anything is touched.
[[ "$NAME" =~ ^svc-[a-z][a-z0-9]*(-[a-z0-9]+)*$ && ${#NAME} -le 63 ]] || { echo "invalid service name: $NAME" >&2; exit 2; }
[ ! -e "apps/${NAME}" ] || { echo "apps/${NAME} already exists" >&2; exit 2; }
DOMAIN="${NAME#svc-}"; SCHEMA="${DOMAIN//-/_}"; ROLE="svc_${SCHEMA}"; PREFIX="SVC_$(echo "$SCHEMA" | tr a-z A-Z)"
mkdir -p .logs
SERVE_LOG=".logs/ac12-${NAME}-serve.log"
SERVE_PID=""
CREATED_APP=0
CREATED_DB=0

set -a; . "${ENV_FILE:-infra/.env}"; set +a
export ADMIN_DATABASE_URL="postgres://wisetalk:${POSTGRES_PASSWORD}@127.0.0.1:4101/wisetalk"
export "${PREFIX}_DB_PASSWORD=dev-only-${NAME}"
export "${PREFIX}_DATABASE_URL=postgres://${ROLE}:dev-only-${NAME}@127.0.0.1:4101/wisetalk"

admin_sql() { # admin_sql <sql> -> rows as JSON
  SQL="$1" node -e "
    const pg = require('pg'); const p = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    p.query(process.env.SQL).then((r) => { console.log(JSON.stringify(r.rows ?? [])); return p.end(); }).catch((e) => { console.error(e.message); process.exit(1); });"
}

cleanup() {
  status=$?
  [ -n "$SERVE_PID" ] && kill "$SERVE_PID" 2>/dev/null || true
  # Only what this run created: the guard above proved apps/${NAME} did not exist, and the DB check below that the schema and role did not.
  if [ "$CREATED_APP" = 1 ]; then
    pkill -f "dist/apps/${NAME}/main.mjs" 2>/dev/null || true
    rm -rf "apps/${NAME}" "dist/apps/${NAME}"
  fi
  if [ "$CREATED_DB" = 1 ]; then
    admin_sql "DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE" >/dev/null 2>&1 || true
    admin_sql "DROP ROLE IF EXISTS ${ROLE}" >/dev/null 2>&1 || true
  fi
  echo "ac12 cleanup done (exit ${status})"
  exit "$status"
}
trap cleanup EXIT

[ "$(admin_sql "select 1 from pg_namespace where nspname='${SCHEMA}' union all select 1 from pg_roles where rolname='${ROLE}'")" = "[]" ] \
  || { echo "schema ${SCHEMA} or role ${ROLE} already exists in the database" >&2; exit 2; }
CREATED_APP=1
CREATED_DB=1

echo "== generate"
pnpm nx g @wisetalk/tools:service "$NAME" --no-interactive

echo "== generated schema and snapshot agree (drizzle-kit sees no changes)"
CHECK="apps/${NAME}/migrations.check"
cp -R "apps/${NAME}/migrations" "$CHECK"
sed "s#out: './migrations'#out: './migrations.check'#" "apps/${NAME}/drizzle.config.ts" > "apps/${NAME}/drizzle.check.config.ts"
(cd "apps/${NAME}" && pnpm exec drizzle-kit generate --config drizzle.check.config.ts | tee ../../.logs/ac12-drizzle-check.txt)
rm -rf "apps/${NAME}/drizzle.check.config.ts" "$CHECK"
grep -q "No schema changes" .logs/ac12-drizzle-check.txt

echo "== lint test build"
pnpm nx run-many -t lint test build -p "$NAME"

echo "== provision and serve"
pnpm nx run "${NAME}:provision"
pnpm nx run "${NAME}:serve" > "$SERVE_LOG" 2>&1 &
SERVE_PID=$!
PORT="$(grep -o "127.0.0.1:[0-9]*" "apps/${NAME}/src/main.ts" | head -1 | cut -d: -f2)"

echo "== gRPC health on ${PORT}"
node tools/scripts/grpc-health.mjs "127.0.0.1:${PORT}" 60

echo "== own schema, role and outbox.traceparent"
admin_sql "select column_name from information_schema.columns where table_schema='${SCHEMA}' and table_name='outbox' and column_name='traceparent'" | grep -q traceparent
echo "ac12 OK"
