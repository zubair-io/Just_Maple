//! Merging two copies of a page whose only difference is their canvas ink
//! (web and server `ink-merge.ts`, #90).
//!
//! 1. Every element has a key: its `id`, or, for an older stroke saved without
//!    one, its exact JSON.
//! 2. With the version both copies started from (the base), it is a three-way
//!    merge: what each side added stays, what one side removed goes, what one
//!    side changed is taken. A change on both sides to the same element, or a
//!    removal on one side of what the other changed, is a conflict.
//! 3. Without the base, it is a union by id: elements with ids from both sides
//!    stay unless the fence's `deleted` list names them. An older stroke that
//!    only one side has is a conflict.
//! 4. Erased ids are the union of both lists, the newest kept.
//! 5. The locked width (`lock`) may differ: the file's is kept, or this save's.
//!
//! A conflict never guesses, and nothing is dropped that cannot be accounted for.

use crate::brush::MAX_TOMBSTONES;
use crate::fence::{find_ink_fence, write_ink_fence};
use crate::json::stringify;
use crate::stroke::{own_id, read_tombstones};
use indexmap::IndexMap;
use serde_json::{Map, Value};
use std::collections::HashSet;

/// An element's key: `id:<id>`, or `json:<its JSON>` for an older stroke.
pub fn stroke_key(s: &Value) -> String {
    match own_id(s) {
        Some(id) => format!("id:{id}"),
        None => format!("json:{}", stringify(s)),
    }
}

/// Both erase lists in one: the other side's order, then this side's new ids, oldest dropped.
pub fn union_deleted(theirs: &[String], mine: &[String]) -> Vec<String> {
    let mut out = theirs.to_vec();
    for id in mine {
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    if out.len() > MAX_TOMBSTONES {
        out.drain(..out.len() - MAX_TOMBSTONES);
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnConflict {
    /// Give up (the server).
    Fail,
    /// Keep this side's version (an editor taking in the server's answer).
    Mine,
}

pub struct StrokeMergeInput<'a> {
    pub base: Option<&'a [Value]>,
    pub mine: &'a [Value],
    pub theirs: &'a [Value],
    pub mine_deleted: &'a [String],
    pub theirs_deleted: &'a [String],
    pub on_conflict: OnConflict,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Merged {
    pub strokes: Vec<Value>,
    pub deleted: Vec<String>,
}

struct Entry<'a> {
    s: &'a Value,
    json: String,
}

fn index(list: &[Value]) -> Option<IndexMap<String, Entry<'_>>> {
    let mut map = IndexMap::new();
    for s in list {
        let key = stroke_key(s);
        if map.contains_key(&key) {
            return None;
        }
        map.insert(
            key,
            Entry {
                s,
                json: stringify(s),
            },
        );
    }
    Some(map)
}

pub fn merge_strokes(input: &StrokeMergeInput) -> Result<Merged, String> {
    let deleted = union_deleted(input.theirs_deleted, input.mine_deleted);
    let dead: HashSet<String> = deleted.iter().map(|id| format!("id:{id}")).collect();
    let base = match input.base {
        Some(b) => Some(index(b).ok_or("an element is listed twice")?),
        None => None,
    };
    let (Some(mine), Some(theirs)) = (index(input.mine), index(input.theirs)) else {
        return Err("an element is listed twice".into());
    };
    let mut out: Vec<Value> = Vec::new();
    let fail = input.on_conflict == OnConflict::Fail;
    let conflict =
        |reason: String, keep: Option<&Value>, out: &mut Vec<Value>| -> Result<(), String> {
            if fail {
                return Err(reason);
            }
            if let Some(k) = keep {
                out.push(k.clone());
            }
            Ok(())
        };

    for (key, t) in &theirs {
        if dead.contains(key) {
            continue;
        }
        let b = base.as_ref().and_then(|b| b.get(key));
        match (mine.get(key), &base) {
            (Some(m), _) if m.json == t.json => out.push(t.s.clone()),
            (Some(m), None) => {
                conflict(format!("{key} differs on both sides"), Some(m.s), &mut out)?
            }
            (Some(m), Some(_)) => match b {
                None => conflict(
                    format!("{key} was added differently on both sides"),
                    Some(m.s),
                    &mut out,
                )?,
                Some(b) if t.json == b.json => out.push(m.s.clone()),
                Some(b) if m.json == b.json => out.push(t.s.clone()),
                Some(_) => conflict(format!("{key} changed on both sides"), Some(m.s), &mut out)?,
            },
            (None, Some(_)) => match b {
                None => out.push(t.s.clone()),
                Some(b) if t.json != b.json => conflict(
                    format!("{key} was removed here and changed there"),
                    None,
                    &mut out,
                )?,
                Some(_) => {}
            },
            (None, None) if key.starts_with("id:") => out.push(t.s.clone()),
            (None, None) => conflict("an older stroke only one side has".into(), None, &mut out)?,
        }
    }
    for (key, m) in &mine {
        if theirs.contains_key(key) || dead.contains(key) {
            continue;
        }
        match &base {
            Some(base) => match base.get(key) {
                None => out.push(m.s.clone()),
                Some(b) if m.json != b.json => conflict(
                    format!("{key} was changed here and removed there"),
                    Some(m.s),
                    &mut out,
                )?,
                Some(_) => {}
            },
            None if key.starts_with("id:") => out.push(m.s.clone()),
            None => conflict(
                "an older stroke only one side has".into(),
                Some(m.s),
                &mut out,
            )?,
        }
    }
    Ok(Merged {
        strokes: out,
        deleted,
    })
}

fn settings(data: &Map<String, Value>) -> String {
    let mut rest: Vec<(&String, &Value)> = data
        .iter()
        .filter(|(k, _)| !matches!(k.as_str(), "strokes" | "deleted" | "lock"))
        .collect();
    rest.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let pairs: Vec<Value> = rest
        .into_iter()
        .map(|(k, v)| Value::Array(vec![Value::from(k.as_str()), v.clone()]))
        .collect();
    stringify(&Value::Array(pairs))
}

/// The page without its fence's JSON and without its frontmatter's `modified:` line.
fn text_of(markdown: &str, start: usize, end: usize) -> String {
    let text = format!("{}{}", &markdown[..start], &markdown[end..]);
    let Some(rest) = text.strip_prefix("---\n") else {
        return text;
    };
    let Some(close) = rest.find("\n---\n") else {
        return text;
    };
    let fm_end = 4 + close + 5;
    let fm = &text[..fm_end];
    let mut line_start = 0;
    let mut stripped = None;
    while line_start < fm.len() {
        let line_end = fm[line_start..].find('\n').map(|i| line_start + i);
        if fm[line_start..].starts_with("modified:") {
            if let Some(le) =
                line_end.filter(|&le| !fm[line_start..le].contains(['\r', '\u{2028}', '\u{2029}']))
            {
                stripped = Some(format!("{}{}", &fm[..line_start], &fm[le + 1..]));
                break;
            }
        }
        match line_end {
            Some(le) => line_start = le + 1,
            None => break,
        }
    }
    format!("{}{}", stripped.as_deref().unwrap_or(fm), &text[fm_end..])
}

/// A save (`mine`) over a file that changed since it was read (`theirs`), when
/// the two differ only in their canvas ink: `mine` with the strokes merged in.
/// `base` is the version `mine` was read at, when known. Anything else, and
/// any doubt, is an error, and the caller keeps its conflict copy.
pub fn merge_page_ink(base: Option<&str>, mine: &str, theirs: &str) -> Result<String, String> {
    let (Some(mf), Some(tf)) = (find_ink_fence(mine), find_ink_fence(theirs)) else {
        return Err("not exactly one ink block on each side".into());
    };
    if text_of(mine, mf.start, mf.end) != text_of(theirs, tf.start, tf.end) {
        return Err("the text differs".into());
    }
    if settings(&mf.data) != settings(&tf.data) {
        return Err(
            "the ink block differs past its strokes and width (paper, marks or origin)".into(),
        );
    }
    let (Some(ms), Some(ts)) = (
        mf.data.get("strokes").and_then(Value::as_array),
        tf.data.get("strokes").and_then(Value::as_array),
    ) else {
        return Err("an ink block without a stroke list".into());
    };
    if write_ink_fence(&mf.data) != mine[mf.start..mf.end] {
        return Err("the ink block is not in the page editor’s layout".into());
    }
    let base_fence = base.and_then(find_ink_fence);
    let base_strokes: Option<&Vec<Value>> = base_fence
        .as_ref()
        .filter(|bf| {
            bf.data.get("origin").unwrap_or(&Value::Null)
                == mf.data.get("origin").unwrap_or(&Value::Null)
        })
        .and_then(|bf| bf.data.get("strokes").and_then(Value::as_array));
    let merged = merge_strokes(&StrokeMergeInput {
        base: base_strokes.map(Vec::as_slice),
        mine: ms,
        theirs: ts,
        mine_deleted: &read_tombstones(mf.data.get("deleted")),
        theirs_deleted: &read_tombstones(tf.data.get("deleted")),
        on_conflict: OnConflict::Fail,
    })?;
    let kept: HashSet<String> = merged.strokes.iter().map(stroke_key).collect();
    let erased: HashSet<String> = merged.deleted.iter().map(|id| format!("id:{id}")).collect();
    let base_keys: HashSet<String> = base_strokes
        .map(|b| b.iter().map(stroke_key).collect())
        .unwrap_or_default();
    for s in ms.iter().chain(ts) {
        let k = stroke_key(s);
        if !kept.contains(&k) && !erased.contains(&k) && !base_keys.contains(&k) {
            return Err(format!("{k} would be lost"));
        }
    }
    let deleted_json = Value::from(merged.deleted.clone());
    let mut data = Map::new();
    for (k, v) in &mf.data {
        if k == "strokes" {
            continue;
        }
        if k == "marks" && !mf.data.contains_key("deleted") && !merged.deleted.is_empty() {
            data.insert("deleted".into(), deleted_json.clone());
        }
        data.insert(
            k.clone(),
            if k == "deleted" {
                deleted_json.clone()
            } else {
                v.clone()
            },
        );
    }
    if !data.contains_key("deleted") && !merged.deleted.is_empty() {
        data.insert("deleted".into(), deleted_json);
    }
    data.insert("strokes".into(), Value::Array(merged.strokes));
    let lock = match tf.data.get("lock") {
        Some(v) if !v.is_null() => Some(v),
        _ => mf.data.get("lock"),
    };
    let json = write_ink_fence(&with_lock(data, lock));
    Ok(format!("{}{}{}", &mine[..mf.start], json, &mine[mf.end..]))
}

fn with_lock(data: Map<String, Value>, lock: Option<&Value>) -> Map<String, Value> {
    let Some(lock) = lock else {
        return data;
    };
    let mut out = Map::new();
    let mut placed = false;
    for (k, v) in data {
        if k == "lock" {
            out.insert("lock".into(), lock.clone());
            placed = true;
            continue;
        }
        if !placed && k != "paper" {
            out.insert("lock".into(), lock.clone());
            placed = true;
        }
        out.insert(k, v);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(strokes: &[&str], deleted: Option<&str>) -> String {
        let del = deleted
            .map(|d| format!("\"deleted\": {d}, "))
            .unwrap_or_default();
        let list = if strokes.is_empty() {
            "[]".to_string()
        } else {
            format!("[\n{}\n]", strokes.join(",\n"))
        };
        format!("---\nid: p\nmodified: 1\n---\n# Page\n\n```maple:ink\n{{\"origin\": \"editor\", {del}\"strokes\": {list}}}\n```\n")
    }

    const A: &str = r#"{"id":"a","space":"canvas","points":[[0,0]]}"#;
    const B: &str = r#"{"id":"b","space":"canvas","points":[[1,1]]}"#;
    const C: &str = r#"{"id":"c","space":"canvas","points":[[2,2]]}"#;

    #[test]
    fn both_sides_additions_land() {
        let base = page(&[A], None);
        let merged = merge_page_ink(
            Some(&base),
            &page(&[A, B], None),
            &page(&[A, C], None).replace("modified: 1", "modified: 2"),
        )
        .unwrap();
        assert_eq!(merged, page(&[A, C, B], None));
    }

    #[test]
    fn an_erase_on_either_side_wins() {
        let base = page(&[A, B], None);
        let merged = merge_page_ink(
            Some(&base),
            &page(&[A, B, C], None),
            &page(&[B], Some(r#"["a"]"#)),
        )
        .unwrap();
        assert_eq!(merged, page(&[B, C], Some(r#"["a"]"#)));
    }

    #[test]
    fn different_text_is_not_merged() {
        let other = page(&[A], None).replace("# Page", "# Other");
        assert!(merge_page_ink(None, &page(&[A], None), &other).is_err());
    }

    #[test]
    fn a_fence_in_another_layout_is_refused() {
        let odd = page(&[A], None).replace("{\"origin\": \"editor\", ", "{\"origin\":\"editor\",");
        assert!(merge_page_ink(None, &odd, &page(&[A], None))
            .unwrap_err()
            .contains("layout"));
    }
}
