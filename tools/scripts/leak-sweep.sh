#!/usr/bin/env bash
# Leak sweep (plan S12, AC-M3-5): no clear-text phone, code, PIN or Device private key in service logs, a database dump or Valkey.
#
#   tools/scripts/leak-sweep.sh                  build, run a signup with sentinels against the real stack, sweep
#   LEAK_SWEEP_CANARY=1 tools/scripts/leak-sweep.sh   self-check: injects sentinels into a log and a DB row; must exit 1
#   LEAK_SWEEP_SKIP_BUILD=1 ...                  reuse dist/ (CI after signup-e2e, which builds it)
#
# Steps: apps/mobile/e2e/leak-sweep.spec.ts starts the stack (signup-stack.ts: edge, svc-identity, svc-keys, Postgres, Valkey,
# Redpanda in Testcontainers, DEV_OTP_SINK=1), signs up twice in Chromium with a fresh +380 number, the real code from the dev sink,
# a PIN set through the flow, a wrong code and a wrong PIN, captures the Device private keys where the browser seals them, and
# dumps every database and Valkey; tools/scripts/leak-sweep/sweep.mjs then searches logs and dumps for each sentinel in plain,
# percent-encoded, base64, base64url, hex and (phone) every formatting.
# Exit: 0 clean; 1 a hit (or, in canary mode, the expected canary hits); 2 the sweep could not run.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 2
STAMP="$(date +%Y%m%d-%H%M%S)"
[ "${LEAK_SWEEP_CANARY:-0}" = "1" ] && KIND=canary || KIND=run
OUT="${LEAK_SWEEP_OUT:-$ROOT/.workspace/logs/leak-sweep/$KIND-$STAMP}"
mkdir -p "$OUT" || exit 2
export LEAK_SWEEP_OUT="$OUT"

CHILD=""
cleanup() { [ -n "$CHILD" ] && kill "$CHILD" 2>/dev/null; }
trap 'cleanup; exit 2' INT TERM
trap cleanup EXIT

command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "leak-sweep: cannot run: docker is not available" >&2; exit 2; }

if [ "${LEAK_SWEEP_SKIP_BUILD:-0}" != "1" ]; then
  pnpm nx run-many -t build -p mobile edge svc-identity svc-keys >"$OUT/build.log" 2>&1 || { echo "leak-sweep: cannot run: build failed, see $OUT/build.log" >&2; tail -n 20 "$OUT/build.log" >&2; exit 2; }
fi

( cd apps/mobile && exec pnpm exec playwright test --config e2e/leak-sweep.config.ts ) >"$OUT/driver.log" 2>&1 &
CHILD=$!
wait "$CHILD"; DRIVER=$?
CHILD=""
if [ "$DRIVER" -ne 0 ] || [ ! -f "$OUT/sentinels.json" ]; then
  echo "leak-sweep: cannot run: the signup driver failed (exit $DRIVER), see $OUT/driver.log" >&2
  tail -n 30 "$OUT/driver.log" >&2
  exit 2
fi

node tools/scripts/leak-sweep/sweep.mjs "$OUT" 2>&1 | tee "$OUT/sweep.log"
RESULT=${PIPESTATUS[0]}
echo "leak-sweep exit: $RESULT; logs: $OUT"
exit "$RESULT"
