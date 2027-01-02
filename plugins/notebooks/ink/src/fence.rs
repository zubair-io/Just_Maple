//! The page's ```` ```maple:ink ```` fence: where its JSON is, and that JSON
//! laid out as the page editor writes it (web `ink-merge.ts` `findInkFence`
//! and `writeInkFence`, `document-to-markdown.ts`). The server's merge refuses
//! a fence in any other layout, so every editor writes this one.

use crate::json::stringify;
use serde_json::{Map, Value};

pub const FENCE_OPEN: &str = "```maple:ink\n";
pub const FENCE_CLOSE: &str = "\n```";

/// The byte ranges of every fence's JSON, as `/```maple:ink\n([\s\S]*?)\n```/g` finds them.
pub fn fence_ranges(markdown: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = markdown[from..].find(FENCE_OPEN) {
        let start = from + at + FENCE_OPEN.len();
        let Some(close) = markdown[start..].find(FENCE_CLOSE) else {
            break;
        };
        let end = start + close;
        found.push((start, end));
        from = end + FENCE_CLOSE.len();
    }
    found
}

/// A fence's JSON: where it is in the page and what it says.
#[derive(Debug, Clone, PartialEq)]
pub struct Fence {
    pub start: usize,
    pub end: usize,
    pub data: Map<String, Value>,
}

/// The page's one fence, or None when there is not exactly one or its JSON is not an object.
pub fn find_ink_fence(markdown: &str) -> Option<Fence> {
    let [(start, end)] = fence_ranges(markdown)[..] else {
        return None;
    };
    match serde_json::from_str::<Value>(&markdown[start..end]).ok()? {
        Value::Object(data) => Some(Fence { start, end, data }),
        _ => None,
    }
}

fn list(items: &[Value]) -> String {
    if items.is_empty() {
        return "[]".to_string();
    }
    let lines: Vec<String> = items.iter().map(stringify).collect();
    format!("[\n{}\n]", lines.join(",\n"))
}

/// The fence's JSON as the page editor writes it: `"key": value, ` in order,
/// `marks` (when there are any) and `strokes` one element a line, `strokes` last.
pub fn write_ink_fence(data: &Map<String, Value>) -> String {
    let mut out = String::from("{");
    for (k, v) in data {
        if k == "strokes" {
            continue;
        }
        if k == "marks" {
            if let Value::Array(marks) = v {
                if !marks.is_empty() {
                    out.push_str(&format!("\"marks\": {}, ", list(marks)));
                }
                continue;
            }
        }
        out.push_str(&format!(
            "{}: {}, ",
            stringify(&Value::from(k.as_str())),
            stringify(v)
        ));
    }
    let strokes = data
        .get("strokes")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    out.push_str(&format!("\"strokes\": {}}}", list(strokes)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "# Sketch\n\n```maple:ink\n{\"paper\": \"lined\", \"origin\": \"editor\", \"strokes\": [\n{\"id\":\"a\",\"width\":1.5,\"points\":[[0,0],[3,4]]}\n]}\n```\n";

    #[test]
    fn the_editor_layout_reads_and_writes_byte_for_byte() {
        let fence = find_ink_fence(PAGE).unwrap();
        assert_eq!(write_ink_fence(&fence.data), PAGE[fence.start..fence.end]);
    }

    #[test]
    fn only_one_fence_is_a_fence() {
        let twice = format!("{PAGE}\n```maple:ink\n{{\"strokes\": []}}\n```\n");
        assert!(find_ink_fence(&twice).is_none());
        assert!(find_ink_fence("```maple:ink-review\n{}\n```").is_none());
    }
}
