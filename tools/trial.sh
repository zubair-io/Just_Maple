#!/bin/bash
set -euo pipefail
mkdir -p .local
export JM_DATA JM_SETUP
JM_DATA=$(mktemp -d "$PWD/.local/trial.XXXXXX")
JM_SETUP=$(uuidgen)
export PORT=${PORT:-4382}
export JM_ORIGIN="http://localhost:$PORT"
export JM_TEMPORAL=${JM_TEMPORAL:-127.0.0.1:17233}
echo "Disposable trial $JM_DATA"
cleanup() {
  if [[ -n ${worker:-} ]]; then kill "$worker" 2>/dev/null || true; fi
  kill "$server" 2>/dev/null || true
}
runtime=(bun)
if [[ ${JM_PUSH:-} == 1 ]]; then runtime+=(--preload ./tests/push-transport.ts); fi
if [[ ${JM_GRAPH:-} == 1 ]]; then runtime+=(--preload ./tests/graph-seed.ts); fi
if [[ ${JM_MONTH:-} == 1 ]]; then runtime+=(--preload ./tests/month-provider.ts); fi
if [[ ${JM_POPULATED:-} == 1 || ${JM_MONTH:-} == 1 ]]; then runtime+=(--preload ./tests/populated.ts); fi
if [[ ${JM_SPENDING:-} == 1 ]]; then runtime+=(--preload ./tests/spending-provider.ts); fi
if [[ ${JM_VIEWER:-} == 1 ]]; then runtime+=(--preload ./tests/viewer-provider.ts); fi
if [[ ${JM_CORRECT:-} == 1 ]]; then runtime+=(--preload ./tests/late-response.ts); fi
if [[ ${JM_SWITCH:-} == 1 ]]; then runtime+=(--preload ./tests/switch-provider.ts); fi
"${runtime[@]}" src/server/main.ts >"$JM_DATA/api.log" 2>&1 &
server=$!
trap cleanup EXIT
for _ in {1..60}; do
  if [[ -f "$JM_DATA/worker.json" ]] && kill -0 "$server" && curl --silent --fail "$JM_ORIGIN/" >/dev/null; then break; fi
  sleep .2
done
kill -0 "$server"
node_args=(node)
if [[ -n ${JM_CRASH:-} ]]; then node_args+=(--import ./tests/crash-hook.mjs); fi
"${node_args[@]}" src/worker/main.mjs >"$JM_DATA/worker.log" 2>&1 &
worker=$!
JM_RESTART=1 node tests/journey.mjs &
trial=$!
while kill -0 "$trial" 2>/dev/null; do
  if [[ -f "$JM_DATA/replace-worker" && ! -f "$JM_DATA/restarted" ]]; then
    kill -KILL "$worker"
    wait "$worker" 2>/dev/null || true
    node src/worker/main.mjs >>"$JM_DATA/worker.log" 2>&1 &
    worker=$!
    touch "$JM_DATA/restarted"
  fi
  if [[ -f "$JM_DATA/restart" && ! -f "$JM_DATA/restarted" ]]; then
    kill -KILL "$server"
    wait "$server" 2>/dev/null || true
    if [[ ${JM_LOSS:-} == 1 ]]; then
      while read -r scope; do
        echo 'Lost authenticators' | bun tools/declare-loss.ts "$scope" >"$JM_DATA/loss.log"
      done <"$JM_DATA/loss"
    fi
    bun src/server/main.ts >>"$JM_DATA/api.log" 2>&1 &
    server=$!
    for _ in {1..50}; do
      if curl --silent --fail "$JM_ORIGIN/" >/dev/null; then break; fi
      sleep .2
    done
    touch "$JM_DATA/restarted"
  fi
  sleep .3
done
wait "$trial"
