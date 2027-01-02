use crate::brush::MAX_TOMBSTONES;
use serde_json::Value;

/// Tombstones as a fence lists them: the erased ids, oldest first.
pub fn read_tombstones(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty() && s.chars().count() <= 64)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// The tombstones after erasing `ids`: appended once each, the oldest dropped
/// past `MAX_TOMBSTONES`.
pub fn with_tombstones(list: &[String], ids: &[&str]) -> Vec<String> {
    let mut out = list.to_vec();
    for id in ids {
        if !id.starts_with('~') && !out.iter().any(|o| o == id) {
            out.push((*id).to_string());
        }
    }
    if out.len() > MAX_TOMBSTONES {
        out.drain(..out.len() - MAX_TOMBSTONES);
    }
    out
}
