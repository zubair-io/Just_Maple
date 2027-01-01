#!/bin/bash
# Disposable loopback development only. A pilot requires an independently operated home.
set -euo pipefail
umask 077
export PORT=${PORT:-4381}
export JM_ORIGIN="http://localhost:$PORT"
export JM_DATA=${JM_DATA:-"$PWD/.local/development"}
mkdir -p "$JM_DATA"
temporal_bin=${TEMPORAL_BIN:-temporal}
if [[ -z ${TEMPORAL_BIN:-} && -x .local/temporal ]]; then temporal_bin=.local/temporal; fi
if ! command -v "$temporal_bin" >/dev/null; then echo "Install the Temporal CLI first."; exit 1; fi
npm run build
exec python3 tools/supervise.py "$temporal_bin"
