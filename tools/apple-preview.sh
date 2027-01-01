#!/bin/bash
# Build a local preview. No device registration, upload or notarization.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
platform=${1:?Use mac, mac-local or simulator}
configuration=Release
if [[ "$platform" == mac-local ]]; then
  configuration=Debug
  home=http://localhost:4381
else
home=${2:?Supply the fixed HTTPS origin}
node -e '
const home = new URL(process.argv[1])
if (home.protocol!=="https:" || home.origin!==process.argv[1] || home.port==="0" || !/^[a-z0-9.-]+$/.test(home.hostname))
  throw Error("Use a canonical HTTPS origin without credentials, path or trailing slash")
' "$home"
fi
bundle=app.justmaple.blackmaple.preview
dir="$PWD/.local/apple-preview/$platform"
case "$platform" in
  mac|mac-local)
    destination="platform=macOS,arch=$(uname -m)"
    output="$dir/Build/Products/$configuration/Just Maple Preview.app"
    plist="$output/Contents/Info.plist"
    signing=(CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=${JM_MAC_SIGN_IDENTITY:--}")
    ;;
  simulator)
    destination='generic/platform=iOS Simulator'
    output="$dir/Build/Products/Release-iphonesimulator/Just Maple Preview.app"
    plist="$output/Info.plist"
    signing=(CODE_SIGNING_ALLOWED=YES)
    ;;
  *) echo 'Use mac, mac-local or simulator' >&2; exit 2 ;;
esac
mkdir -p "$dir"
xcodebuild -project src/apple/JustMaple.xcodeproj -scheme JustMaple -configuration "$configuration" \
  -derivedDataPath "$dir" -destination "$destination" -quiet \
  "JM_HOME_ORIGIN=$home" "PRODUCT_BUNDLE_IDENTIFIER=$bundle" \
  'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) JM_PREVIEW' \
  'PRODUCT_NAME=Just Maple Preview' "${signing[@]}" build
test "$(plutil -extract JMHome raw "$plist")" = "$home"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = "$bundle"
test "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$plist")" = "$bundle"
codesign --verify --strict --deep "$output"
echo "$output"
