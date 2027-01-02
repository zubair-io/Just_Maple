# Japanese Maple ink (`src/ink`)

One set of ink rules for every page editor: the web and Apple page editors, the
reMarkable app (`src/remarkable`) and the desktop notes editor. Plain Rust, no UI
toolkit: it decides what a stroke is, how it is saved, what it looks like and how
two copies merge. Each app draws the outline it returns with its own renderer
(canvas, e-ink framebuffer, GPUI, Metal).

| Module | What it owns | Web source it came from |
| --- | --- | --- |
| `fence` | Finding the page's one ```` ```maple:ink ```` fence; writing its JSON in the page editor's layout | `ink-merge.ts` |
| `page` | A page's ink while it is open: read, add, erase (with `deleted`), undo, write back | `document-to-markdown.ts`, `keptAttrs` |
| `stroke` | Ids, `box`, `xf`, shapes, thinning, steadied pressure, new strokes and shapes, lasso, bounds, moving, tombstones | `ink-stroke.ts` |
| `outline` | What a stroke looks like: pressure discs and the bands between them, or even lines | `pressureDiscs`, `traceDiscs` |
| `erase` | Which strokes an eraser path takes | `InkLayer.erase`, `densify` |
| `merge` | Merging two copies of a page's ink, by id, with or without the base | `ink-merge.ts` |
| `brush` | Pen and highlighter widths, colours, opacities, radii and limits | `brush-style.ts`, `ink-layer.ts` |
| `json` | JSON written as `JSON.stringify` writes it (`100`, not `100.0`) | — |

The format itself is described in `docs/plans/memo-ink.md`. The rules this crate
keeps:

- Every key and element it does not know is written back exactly as it was read,
  so an unchanged page saves byte for byte.
- One board (Zubair, 2026-12-21/22): canvas strokes are CSS px from the editor's
  top-left and are never moved, scaled or re-flowed to follow text. Only word marks
  (`marks`) follow text; this crate keeps them as they are.
- New strokes are made the way the web makes them: points to tenths, pressure
  steadied and to hundredths, thinned on pen-up (Douglas–Peucker as simplify-js
  does it, keeping pressure swells), boxed, and `"pressure": "simulated"` when the
  pen reported none.

## Checked against the web

These rules were the web's TypeScript first. Its answers for generated strokes, fences
and merges are kept in `tests/web-parity.json`, `parity/web-rules.json` and
`src/api/src/documents/ink-merge.recorded.json`; the duplicates that gave them are gone
(#152). `tests/web_parity.rs`, `wasm/test`, the web's `ink-library.spec.ts` and the
server's `ink-merge.test.ts` check the crate still gives those answers, so pages save as
they always have. Those tests also compare it directly with what the web still has in
TypeScript: drawing stored ink before the library has loaded, and reading and merging a
page whose JSON Rust refuses.

The recordings are frozen. A failing case means saved pages would change: to change a rule
on purpose, edit the cases it touches in the same commit and say why.

## Builds

```sh
cargo test                                          # Linux, macOS
cargo build --target wasm32-unknown-unknown         # browsers (ids from crypto.getRandomValues)
cargo build --target aarch64-unknown-linux-musl     # reMarkable Paper Pro (rM2: armv7-unknown-linux-musleabihf)
cargo build --target aarch64-apple-ios              # iPhone and iPad
```

The reMarkable app and the desktop notes editor depend on it by path. The web page editor,
the Apple apps' editor (the same code, in a web view) and the server use the wasm build in
`wasm/`.
