# Notebook plugin · ink engine import

The `ink/` Rust crate and `ink/wasm/` wrapper are copied from the owner-provided Japanese Maple source at `b40d32660`. Zubair authorized the copy into the public Just_Maple project. Their existing `Proprietary` package declarations and third-party notices are preserved. The source was formatted and `stroke.rs` was split into geometry, tombstone and test modules to satisfy this repository's file-size rule; behavior is checked against the frozen web parity fixtures.

The engine owns ink identities, geometry, pressure, erasure, tombstones and merging. It has no account, Space, document, file or UI authority. The current fence helpers remain for reading legacy Japanese Maple pages and migration tests. The multiplayer Notebook plugin will store versioned ProseMirror JSON and place the engine's structured ink values in its page format; it must not round-trip new pages through Markdown to edit ink. Bun will authorize page reads and writes, and the eventual editor will use the WebAssembly wrapper inside the browser and Apple WebView.

This import does not replace the current Draft 3 document UI or grant a plugin permission. Those are tracked in [multiplayer Notebooks](https://github.com/zubair-io/Just_Maple/issues/149).

Run the same core checks as CI:

```sh
cargo +1.98.1 fmt --manifest-path plugins/notebooks/ink/Cargo.toml --check
cargo +1.98.1 fmt --manifest-path plugins/notebooks/ink/wasm/Cargo.toml --check
cargo +1.98.1 test --locked --manifest-path plugins/notebooks/ink/Cargo.toml
cargo +1.98.1 test --locked --manifest-path plugins/notebooks/ink/wasm/Cargo.toml
cargo +1.98.1 build --locked --manifest-path plugins/notebooks/ink/wasm/Cargo.toml --target wasm32-unknown-unknown
```
