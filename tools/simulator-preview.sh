#!/bin/bash
# Always create an isolated simulator. Never install a test CA on the Mac or
# on a user's simulator. App state and private keys stay in the temporary home.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
export JM_ORIGIN=https://localhost:4498 PORT=4499
unset JM_RECOVERY_JOURNAL
JM_DATA=$(mktemp -d "$PWD/.local/trial.XXXXXX")
JM_SETUP=$(uuidgen)
export JM_DATA JM_SETUP
device=$(xcrun simctl create "Just Maple ephemeral preview" \
  "${JM_SIM_TYPE:-com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro}" \
  "${JM_SIM_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-27-0}")
cleanup(){
  if [[ -n ${proxy:-} ]]; then kill "$proxy" 2>/dev/null || true; fi
  if [[ -n ${api:-} ]]; then kill "$api" 2>/dev/null || true; fi
  xcrun simctl shutdown "$device" 2>/dev/null || true
  xcrun simctl delete "$device"
  rm -f "$JM_DATA"/{root,leaf}.key
}
trap cleanup EXIT
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" > "$JM_DATA/boot.log"
(
cd "$JM_DATA"
openssl req -x509 -newkey rsa:2048 -nodes -keyout root.key -out root.pem -days 1 \
  -subj '/CN=Just Maple disposable simulator' -addext 'basicConstraints=critical,CA:TRUE'
openssl req -new -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj '/CN=localhost'
printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > extensions
openssl x509 -req -in leaf.csr -CA root.pem -CAkey root.key -CAcreateserial -days 1 \
  -out leaf.pem -extfile extensions
) >"$JM_DATA/openssl.log" 2>&1
xcrun simctl keychain "$device" add-root-cert "$JM_DATA/root.pem"
bun src/server/main.ts >"$JM_DATA/api.log" 2>&1 &
api=$!
node tests/apple-tls.mjs >"$JM_DATA/requests.log" 2>&1 &
proxy=$!
for _ in {1..60}; do
  if curl -fs --cacert "$JM_DATA/root.pem" "$JM_ORIGIN/" >/dev/null; then break; fi
  sleep .25
done
kill -0 "$api" "$proxy"
app=".local/apple-preview/simulator/Build/Products/Release-iphonesimulator/Just Maple Preview.app"
xcrun simctl install "$device" "$app"
# A Release app must ignore process-level origin overrides.
SIMCTL_CHILD_JM_ORIGIN=http://localhost:1 xcrun simctl launch "$device" app.justmaple.blackmaple.preview
for _ in {1..100}; do
  if grep -qx 'POST /state' "$JM_DATA/requests.log"; then break; fi
  sleep .25
done
mkdir -p .local/evidence
sleep 1
xcrun simctl io "$device" screenshot .local/evidence/iphone-release.png
grep -qx 'POST /state' "$JM_DATA/requests.log"
echo 'Release WebView reached the pinned HTTPS home.'
