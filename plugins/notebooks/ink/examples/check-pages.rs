//! Reads every page under the folders given and checks, without writing
//! anything, that the library leaves each one as it is: a page read and
//! written back unchanged is byte for byte the same, and a fence the page
//! editor wrote is in the layout the server's merge accepts.
//!
//!   cargo run --example check-pages -- <folder>...

use jm_ink::fence::{find_ink_fence, write_ink_fence};
use jm_ink::PageInk;
use std::path::Path;

fn pages(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            pages(&path, out);
        } else if path.extension().is_some_and(|e| e == "md") {
            out.push(path);
        }
    }
}

/// True when `out` is `text` with only its ink fence rewritten in the page
/// editor's layout, every value kept.
fn relaid_only(text: &str, out: &str) -> bool {
    let (Some(a), Some(b)) = (find_ink_fence(text), find_ink_fence(out)) else {
        return false;
    };
    text[..a.start] == out[..b.start]
        && text[a.end..] == out[b.end..]
        && out[b.start..b.end] == write_ink_fence(&a.data)
}

fn main() {
    let mut found = Vec::new();
    for dir in std::env::args().skip(1) {
        pages(Path::new(&dir), &mut found);
    }
    let (mut with_ink, mut strokes, mut other_layout, mut failed) = (0, 0, 0, 0);
    for path in &found {
        let Ok(text) = std::fs::read_to_string(path) else {
            continue;
        };
        let ink = PageInk::read(&text);
        if ink.strokes.is_empty() && ink.marks.is_empty() && find_ink_fence(&text).is_none() {
            continue;
        }
        with_ink += 1;
        strokes += ink.strokes.len();
        let editor_layout =
            find_ink_fence(&text).is_none_or(|f| write_ink_fence(&f.data) == text[f.start..f.end]);
        if !editor_layout {
            // Written by an older reMarkable build (`100.0`) or by hand: the next
            // save puts it in the editor's layout, with the same values.
            other_layout += 1;
            println!("not in the page editor's layout: {}", path.display());
        }
        match ink.write(&text) {
            Some(out) if out == text => {}
            // An older layout (`1.0`, `-0.0`) is rewritten in the editor's layout:
            // fine as long as that rewrite is the only change. (Comparing the
            // strokes themselves would flag it, since JSON keeps `1` and `1.0` apart.)
            Some(out) if !editor_layout && relaid_only(&text, &out) => {}
            None if ink.read_only.is_some() => {
                println!("read only ({:?}): {}", ink.read_only, path.display())
            }
            _ => {
                failed += 1;
                println!("CHANGED by an unchanged write: {}", path.display());
            }
        }
    }
    println!(
        "{} pages, {with_ink} with ink, {strokes} strokes: {failed} changed, {other_layout} in another layout",
        found.len()
    );
    if failed > 0 {
        std::process::exit(1);
    }
}
