//! A page's ink as an editor holds it while the page is open: read from the
//! page's fence, changed by drawing and erasing, and written back in the page
//! editor's layout. Every key and element this crate does not know is written
//! back as it was read.

use crate::brush::{DEFAULT_COLUMN, INK_ORIGIN};
use crate::fence::{fence_ranges, write_ink_fence, FENCE_CLOSE, FENCE_OPEN};
use crate::stroke::{own_id, read_tombstones, with_tombstones};
use serde_json::{Map, Value};

/// Why a page's ink can't be edited; it is still shown when it can be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadOnly {
    SeveralFences,
    Unreadable,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PageInk {
    /// The fence's JSON as read, or None for a page without ink.
    data: Option<Map<String, Value>>,
    /// Every element of `strokes`, as read, plus the ones drawn since.
    pub strokes: Vec<Value>,
    /// Erased ids, oldest first.
    pub deleted: Vec<String>,
    /// The word marks, as read, with those made or removed since.
    pub marks: Vec<Value>,
    pub read_only: Option<ReadOnly>,
}

impl PageInk {
    pub fn read(content: &str) -> PageInk {
        let empty = PageInk {
            data: None,
            strokes: Vec::new(),
            deleted: Vec::new(),
            marks: Vec::new(),
            read_only: None,
        };
        let array = |data: &Map<String, Value>, key: &str| {
            data.get(key)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        match fence_ranges(content)[..] {
            [] => empty,
            [(start, end)] => match serde_json::from_str::<Value>(&content[start..end]) {
                Ok(Value::Object(data)) => PageInk {
                    strokes: array(&data, "strokes"),
                    deleted: read_tombstones(data.get("deleted")),
                    marks: array(&data, "marks"),
                    data: Some(data),
                    read_only: None,
                },
                _ => PageInk {
                    read_only: Some(ReadOnly::Unreadable),
                    ..empty
                },
            },
            [(start, end), ..] => PageInk {
                strokes: serde_json::from_str::<Value>(&content[start..end])
                    .ok()
                    .and_then(|v| v.get("strokes").and_then(Value::as_array).cloned())
                    .unwrap_or_default(),
                read_only: Some(ReadOnly::SeveralFences),
                ..empty
            },
        }
    }

    fn get(&self, key: &str) -> Option<&Value> {
        self.data.as_ref()?.get(key)
    }

    /// Whether canvas strokes are measured from the editor's top-left (a page
    /// without ink, or a fence saved by a current editor). Otherwise they are
    /// older, measured from the body's first character, and are converted once.
    pub fn editor_origin(&self) -> bool {
        self.data.is_none() || self.get("origin").and_then(Value::as_str) == Some(INK_ORIGIN)
    }

    /// The paper the fence names, if any.
    pub fn paper(&self) -> Option<&str> {
        self.get("paper")?.as_str()
    }

    /// The text width an older fence locked the page at, in CSS px (`lock.width`).
    pub fn locked_width(&self) -> Option<f64> {
        self.get("lock")?
            .get("width")?
            .as_f64()
            .filter(|w| w.is_finite() && *w > 0.0)
    }

    /// The text column's width in CSS px.
    pub fn column_width(&self) -> f64 {
        self.locked_width().unwrap_or(DEFAULT_COLUMN)
    }

    pub fn add(&mut self, stroke: Value) {
        self.strokes.push(stroke);
    }

    /// Removes the strokes at `indices`, remembering the erased ids. Returns
    /// what was removed, for [`PageInk::restore`].
    pub fn erase(&mut self, indices: &[usize]) -> Vec<(usize, Value)> {
        let mut sorted: Vec<usize> = indices
            .iter()
            .copied()
            .filter(|&i| i < self.strokes.len())
            .collect();
        sorted.sort_unstable();
        sorted.dedup();
        let removed: Vec<(usize, Value)> = sorted
            .iter()
            .rev()
            .map(|&i| (i, self.strokes.remove(i)))
            .collect();
        let ids: Vec<&str> = removed.iter().filter_map(|(_, s)| own_id(s)).collect();
        self.deleted = with_tombstones(&self.deleted, &ids);
        removed
    }

    /// Puts erased strokes back where they were (undo), and forgets their erase.
    pub fn restore(&mut self, mut removed: Vec<(usize, Value)>) {
        removed.sort_by_key(|(i, _)| *i);
        for (i, stroke) in removed {
            if let Some(id) = own_id(&stroke) {
                self.deleted.retain(|d| d != id);
            }
            let at = i.min(self.strokes.len());
            self.strokes.insert(at, stroke);
        }
    }

    /// The fence's JSON as the page editor writes it.
    pub fn fence_json(&self) -> String {
        let mut data = self.data.clone().unwrap_or_else(|| {
            let mut m = Map::new();
            m.insert("origin".into(), Value::from(INK_ORIGIN));
            m
        });
        let deleted = Value::from(self.deleted.clone());
        match (self.deleted.is_empty(), data.contains_key("deleted")) {
            (true, _) => {
                data.shift_remove("deleted");
            }
            (false, true) => {
                data.insert("deleted".into(), deleted);
            }
            (false, false) => {
                // An erase list is one of the keys the page editor keeps as it
                // finds them: after paper, lock and origin, before marks.
                let at = data.keys().position(|k| k == "marks").unwrap_or(data.len());
                data.shift_insert(at, "deleted".into(), deleted);
            }
        }
        if self.marks.is_empty() {
            data.shift_remove("marks");
        } else {
            data.insert("marks".into(), Value::Array(self.marks.clone()));
        }
        data.insert("strokes".into(), Value::Array(self.strokes.clone()));
        write_ink_fence(&data)
    }

    /// `content` with this ink written into its fence, or a new fence at the
    /// end. None when the ink can't be edited, or the page's fence has gone.
    pub fn write(&self, content: &str) -> Option<String> {
        if self.read_only.is_some() {
            return None;
        }
        let json = self.fence_json();
        match (&self.data, &fence_ranges(content)[..]) {
            (_, [(start, end)]) => Some(format!(
                "{}{}{}",
                &content[..*start],
                json,
                &content[*end..]
            )),
            (None, []) => {
                let body = content.trim_end_matches('\n');
                Some(format!("{body}\n\n{FENCE_OPEN}{json}{FENCE_CLOSE}\n"))
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stroke::{new_stroke, Ink, Point};

    const PAGE: &str = "---\nid: abc\n---\n# Sketch\n\nA page with ink.\n\n```maple:ink\n{\"paper\": \"lined\", \"lock\": {\"width\":640}, \"origin\": \"editor\", \"strokes\": [\n{\"id\":\"a\",\"color\":\"#222222\",\"width\":2.5,\"space\":\"canvas\",\"box\":{\"x\":10,\"y\":40,\"w\":30,\"h\":10},\"points\":[[0,0,0.4],[30,10,0.5]]},\n{\"color\":\"#d94e3b\",\"width\":2.5,\"points\":[[8,-6],[40,-9]],\"at\":5}\n]}\n```\n";

    fn pen() -> Ink {
        Ink {
            color: "#222222".into(),
            text_tone: true,
            width: 1.5,
            highlighter: false,
            recording: None,
        }
    }

    #[test]
    fn an_unchanged_page_is_written_byte_for_byte_in_the_editor_layout() {
        let ink = PageInk::read(PAGE);
        assert_eq!(ink.strokes.len(), 2);
        assert_eq!(ink.column_width(), 640.0);
        assert_eq!(ink.write(PAGE).unwrap(), PAGE);
    }

    #[test]
    fn a_page_without_ink_gets_a_fence_at_the_end() {
        let page = "---\nid: x\n---\n# Notes\n\nHello\n";
        let mut ink = PageInk::read(page);
        assert!(ink.editor_origin());
        ink.add(new_stroke(&pen(), &[Point::new(1.0, 2.0), Point::new(11.0, 12.0)]).unwrap());
        let out = ink.write(page).unwrap();
        assert!(out.starts_with("---\nid: x\n---\n# Notes\n\nHello\n\n```maple:ink\n{\"origin\": \"editor\", \"strokes\": [\n{\"id\":"));
        assert_eq!(PageInk::read(&out).strokes.len(), 1);
    }

    #[test]
    fn erasing_writes_the_erase_list_where_the_page_editor_does() {
        let mut ink = PageInk::read(PAGE);
        let removed = ink.erase(&[0]);
        let out = ink.write(PAGE).unwrap();
        assert!(
            out.contains("\"origin\": \"editor\", \"deleted\": [\"a\"], \"strokes\": ["),
            "{out}"
        );
        ink.restore(removed);
        assert_eq!(ink.write(PAGE).unwrap(), PAGE);
    }

    #[test]
    fn two_fences_are_read_only() {
        let twice = format!("{PAGE}\n```maple:ink\n{{\"strokes\": []}}\n```\n");
        let ink = PageInk::read(&twice);
        assert_eq!(ink.read_only, Some(ReadOnly::SeveralFences));
        assert!(ink.write(&twice).is_none());
    }
}
