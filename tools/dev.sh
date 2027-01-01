#!/bin/bash
# Disposable loopback development only. A pilot requires an independently operated home.
set -euo pipefail
umask 077
export PORT=${PORT:-4381}
export JM_ORIGIN="http://localhost:$PORT"
export JM_DATA=${JM_DATA:-"$PWD/.local/development"}
export JM_TEMPORAL=127.0.0.1:17233
mkdir -p "$JM_DATA"
temporal_bin=${TEMPORAL_BIN:-temporal}
if [[ -x .local/temporal ]]; then temporal_bin=.local/temporal; fi
if ! command -v "$temporal_bin" >/dev/null; then echo "Install the Temporal CLI first."; exit 1; fi
npm run build
# shellcheck disable=SC2329
cleanup() {
  for child in "${worker:-}" "${server:-}" "${service:-}"; do
    if [[ -n "$child" ]]; then kill "$child" 2>/dev/null || true; fi
  done
}
trap cleanup EXIT
"$temporal_bin" server start-dev --port 17233 --headless --db-filename "$JM_DATA/temporal.db" >"$JM_DATA/temporal.log" 2>&1 &
service=$!
for _ in {1..40}; do
  kill -0 "$service"
  if "$temporal_bin" operator cluster health --address "$JM_TEMPORAL" >/dev/null 2>&1; then break; fi
  sleep .3
done
kill -0 "$service"
setup=$(uuidgen)
JM_SETUP=$setup bun src/server/main.ts &
server=$!
for _ in {1..40}; do
  if [[ -f "$JM_DATA/worker.json" ]] && curl --fail --silent "$JM_ORIGIN/" >/dev/null; then break; fi
  sleep .25
done
kill -0 "$server"
node src/worker/main.mjs >"$JM_DATA/worker.log" 2>&1 &
worker=$!
echo "Open $JM_ORIGIN. First enrollment only, host setup key $setup"
while kill -0 "$server" && kill -0 "$service" && kill -0 "$worker"; do sleep 2; done
echo "Service stopped. Inspect logs in $JM_DATA" >&2
exit 1
