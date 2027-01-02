#!/usr/bin/env bash
# Builds the ink library for JavaScript into pkg/: jm_ink_wasm_bg.wasm plus its
# ES module glue (jm_ink_wasm.js, .d.ts). The same pkg/ serves the browser,
# Bun on the server (initSync with the file's bytes) and the Apple web view.
#
# Reproducible: the toolchain is pinned in rust-toolchain.toml, the crates in
# Cargo.lock (--locked), and the wasm-bindgen CLI to the exact version the
# crate's wasm-bindgen dependency is pinned to (installed under target/ on first
# use). Paths are remapped so the output doesn't depend on where it was built.
set -euo pipefail
cd "$(dirname "$0")"

BINDGEN_VERSION=$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' Cargo.toml)
TOOLS="$PWD/target/tools"
BINDGEN="$TOOLS/bin/wasm-bindgen"
if ! { [ -x "$BINDGEN" ] && "$BINDGEN" --version | grep -q " $BINDGEN_VERSION\$"; }; then
  echo "[ink-wasm] installing wasm-bindgen-cli $BINDGEN_VERSION"
  cargo install --quiet --locked --root "$TOOLS" wasm-bindgen-cli --version "$BINDGEN_VERSION"
fi

INK="$(cd .. && pwd -P)" # as cargo names it: "$PWD/.." would never match
export RUSTFLAGS="--remap-path-prefix=$INK=/ink --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$(rustc --print sysroot)=/rust"
cargo build --locked --release --target wasm32-unknown-unknown
rm -rf pkg
# __wbg_reset_state starts a fresh instance after a crash (ink-library.ts); the wasm is the same with it.
"$BINDGEN" --target web --remove-name-section --remove-producers-section --experimental-reset-state-function --out-dir pkg target/wasm32-unknown-unknown/release/jm_ink_wasm.wasm

raw=$(wc -c < pkg/jm_ink_wasm_bg.wasm | tr -d ' ')
gz=$(gzip -9 -n -c pkg/jm_ink_wasm_bg.wasm | wc -c | tr -d ' ')
echo "[ink-wasm] pkg/jm_ink_wasm_bg.wasm: $raw bytes, $gz gzipped"
