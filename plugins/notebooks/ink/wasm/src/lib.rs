//! The shared ink library (`jm_ink`) for JavaScript: the web page editor, the
//! server's ink merge under Bun, and the Apple apps' web view.
//!
//! The calling conventions, chosen so the pen's hot path makes no garbage:
//!
//! - **Points** are one flat `Float64Array`, three numbers a point: `x, y,
//!   pressure`. A point without pressure has `NaN` there. A stroke drawn
//!   without pressure has `NaN` on every point.
//! - **Discs** (a pressure outline) come back the same way: `x, y, r` a disc.
//! - **Rings and polylines** without pressure (a lasso) are `x, y` a point.
//! - **Strokes, ink settings and merge inputs** cross as JSON text, because
//!   they keep every key they were read with.
//! - **Positions in a page** (a fence's start and end) are JavaScript string
//!   indices (UTF-16 code units), not bytes.
//!
//! Function names are the web's own (`ink-stroke.ts`, `ink-merge.ts`), so a
//! caller changes its import, not its code.

use jm_ink::fence::{find_ink_fence, write_ink_fence};
use jm_ink::merge::{merge_page_ink, merge_strokes, OnConflict, StrokeMergeInput};
use jm_ink::outline::{discs_distance, drawn_with_pressure, even_points, pressure_discs, Disc};
use jm_ink::stroke::{self, Ink, Point, Shape};
use js_sys::{Array, Float64Array, Object, Reflect, Uint32Array};
use serde_json::{Map, Value};
use wasm_bindgen::prelude::*;

// ---- conversions --------------------------------------------------------------

fn points_in(flat: &[f64]) -> Vec<Point> {
    flat.as_chunks::<3>()
        .0
        .iter()
        .map(|c| Point {
            x: c[0],
            y: c[1],
            p: (!c[2].is_nan()).then_some(c[2]),
        })
        .collect()
}

fn points_out(points: &[Point]) -> Float64Array {
    let flat: Vec<f64> = points
        .iter()
        .flat_map(|p| [p.x, p.y, p.p.unwrap_or(f64::NAN)])
        .collect();
    Float64Array::from(flat.as_slice())
}

fn pairs_in(flat: &[f64]) -> Vec<(f64, f64)> {
    flat.as_chunks::<2>()
        .0
        .iter()
        .map(|c| (c[0], c[1]))
        .collect()
}

fn discs_in(flat: &[f64]) -> Vec<Disc> {
    flat.as_chunks::<3>()
        .0
        .iter()
        .map(|c| Disc {
            x: c[0],
            y: c[1],
            r: c[2],
        })
        .collect()
}

fn json_in(text: &str) -> Result<Value, JsError> {
    serde_json::from_str(text).map_err(|e| JsError::new(&format!("not JSON: {e}")))
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn shape(kind: &str) -> Result<Shape, JsError> {
    Shape::from_name(kind).ok_or_else(|| JsError::new(&format!("not a shape: {kind}")))
}

/// What a new stroke is drawn with, from `{color, tone?: "text", width,
/// tool?: "highlighter", t?, rec?}` (the stored stroke's own keys).
fn ink_in(text: &str) -> Result<Ink, JsError> {
    let v = json_in(text)?;
    Ok(Ink {
        color: v
            .get("color")
            .and_then(Value::as_str)
            .unwrap_or("#222222")
            .to_string(),
        text_tone: v.get("tone").and_then(Value::as_str) == Some("text"),
        width: v.get("width").and_then(Value::as_f64).unwrap_or(2.5),
        highlighter: v.get("tool").and_then(Value::as_str) == Some("highlighter"),
        recording: match (
            v.get("t").and_then(Value::as_f64),
            v.get("rec").and_then(Value::as_str),
        ) {
            (Some(t), Some(rec)) => Some((t, rec.to_string())),
            _ => None,
        },
    })
}

/// A byte offset in `text` as a JavaScript string index.
fn utf16_index(text: &str, byte: usize) -> u32 {
    text[..byte].encode_utf16().count() as u32
}

fn set(obj: &Object, key: &str, value: JsValue) {
    let _ = Reflect::set(obj, &JsValue::from_str(key), &value);
}

// ---- strokes ------------------------------------------------------------------

/// A new stroke id, as the web makes one.
#[wasm_bindgen(js_name = newInkId)]
pub fn new_ink_id() -> String {
    stroke::new_id()
}

/// The stroke's points where they are drawn (box offset, transform applied).
#[wasm_bindgen(js_name = placedPoints)]
pub fn placed_points(stroke_json: &str) -> Result<Float64Array, JsError> {
    Ok(points_out(&stroke::placed_points(&json_in(stroke_json)?)))
}

/// `[x, y, w, h]` around the points.
#[wasm_bindgen(js_name = boxAround)]
pub fn box_around(points: &[f64]) -> Float64Array {
    let b = stroke::box_around(&points_in(points));
    Float64Array::from([b.x, b.y, b.w, b.h].as_slice())
}

/// The points thinned by at most `tolerance`, keeping pressure swells.
#[wasm_bindgen(js_name = thinStroke)]
pub fn thin_stroke(points: &[f64], tolerance: f64) -> Float64Array {
    points_out(&stroke::thin(&points_in(points), tolerance))
}

/// The pen's pressure, steadied.
#[wasm_bindgen(js_name = steadyPressure)]
pub fn steady_pressure(points: &[f64]) -> Float64Array {
    points_out(&stroke::steady_pressure(&points_in(points)))
}

/// A finished pen or highlighter stroke through `points` (canvas px), as the web
/// stores one; `undefined` for no points.
#[wasm_bindgen(js_name = newStroke)]
pub fn new_stroke(ink_json: &str, points: &[f64]) -> Result<Option<String>, JsError> {
    Ok(stroke::new_stroke(&ink_in(ink_json)?, &points_in(points))
        .map(|v| jm_ink::json::stringify(&v)))
}

/// [`newStroke`] from points already sampled, thinned by at most `tolerance`.
#[wasm_bindgen(js_name = finishStroke)]
pub fn finish_stroke(
    ink_json: &str,
    points: &[f64],
    tolerance: f64,
) -> Result<Option<String>, JsError> {
    Ok(
        stroke::finish_stroke(&ink_in(ink_json)?, &points_in(points), tolerance)
            .map(|v| jm_ink::json::stringify(&v)),
    )
}

/// A new shape dragged from one point to another.
#[wasm_bindgen(js_name = newShape)]
pub fn new_shape(
    kind: &str,
    fx: f64,
    fy: f64,
    tx: f64,
    ty: f64,
    ink_json: &str,
) -> Result<String, JsError> {
    let v = stroke::new_shape(shape(kind)?, (fx, fy), (tx, ty), &ink_in(ink_json)?);
    Ok(jm_ink::json::stringify(&v))
}

/// Where a shape's end goes when held to straight lines, squares and circles.
#[wasm_bindgen(js_name = constrainShape)]
pub fn constrain_shape(
    kind: &str,
    fx: f64,
    fy: f64,
    tx: f64,
    ty: f64,
) -> Result<Float64Array, JsError> {
    let (x, y) = stroke::constrain_shape(shape(kind)?, (fx, fy), (tx, ty));
    Ok(Float64Array::from([x, y].as_slice()))
}

/// The polylines an element is drawn with (a shape's outline, or its points).
#[wasm_bindgen(js_name = elementLines)]
pub fn element_lines(stroke_json: &str) -> Result<Array, JsError> {
    let v = json_in(stroke_json)?;
    Ok(stroke::element_lines(&v)
        .iter()
        .map(|l| JsValue::from(points_out(l)))
        .collect())
}

/// How far `x, y` is from the element's lines.
#[wasm_bindgen(js_name = distanceToElement)]
pub fn distance_to_element(stroke_json: &str, x: f64, y: f64) -> Result<f64, JsError> {
    Ok(stroke::distance_to_element(&json_in(stroke_json)?, (x, y)))
}

/// Indices of canvas strokes touched by an eraser path (`x, y` pairs).
#[wasm_bindgen(js_name = erasedBy)]
pub fn erased_by(
    strokes_json: &str,
    path: &[f64],
    radius: f64,
    step: f64,
) -> Result<Uint32Array, JsError> {
    if !radius.is_finite() || radius <= 0.0 || !step.is_finite() || step <= 0.0 {
        return Err(JsError::new("invalid eraser size"));
    }
    let strokes = json_in(strokes_json)?;
    let strokes = strokes
        .as_array()
        .ok_or_else(|| JsError::new("strokes must be an array"))?;
    let taken: Vec<u32> = jm_ink::erase::erased_by(strokes, &pairs_in(path), radius, step)
        .into_iter()
        .map(|index| index as u32)
        .collect();
    Ok(Uint32Array::from(taken.as_slice()))
}

/// Whether a lasso (`x, y` pairs) takes the element.
#[wasm_bindgen(js_name = lassoTakes)]
pub fn lasso_takes(stroke_json: &str, ring: &[f64]) -> Result<bool, JsError> {
    Ok(stroke::lasso_takes(&json_in(stroke_json)?, &pairs_in(ring)))
}

/// `[left, top, right, bottom]` around the element, or `undefined`.
#[wasm_bindgen(js_name = elementBounds)]
pub fn element_bounds(stroke_json: &str) -> Result<Option<Float64Array>, JsError> {
    Ok(stroke::element_bounds(&json_in(stroke_json)?)
        .map(|b| Float64Array::from([b.left, b.top, b.right, b.bottom].as_slice())))
}

/// The element moved by `dx, dy`.
#[wasm_bindgen(js_name = movedElement)]
pub fn moved_element(stroke_json: &str, dx: f64, dy: f64) -> Result<String, JsError> {
    Ok(jm_ink::json::stringify(&stroke::moved(
        &json_in(stroke_json)?,
        dx,
        dy,
    )))
}

/// The tombstone list with `ids` added, oldest dropped past the limit.
#[wasm_bindgen(js_name = withTombstones)]
pub fn with_tombstones(list: Vec<String>, ids: Vec<String>) -> Vec<String> {
    let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    stroke::with_tombstones(&list, &ids)
}

// ---- outlines (the pen's hot path) --------------------------------------------

/// Whether the stroke is drawn as a pressure outline rather than an even line.
#[wasm_bindgen(js_name = drawnWithPressure)]
pub fn drawn_with_pressure_js(stroke_json: &str) -> Result<bool, JsError> {
    Ok(drawn_with_pressure(&json_in(stroke_json)?))
}

/// The pressure outline through `points`: `x, y, r` a disc.
#[wasm_bindgen(js_name = pressureDiscs)]
pub fn pressure_discs_js(points: &[f64], width: f64) -> Float64Array {
    let discs = pressure_discs(&points_in(points), width);
    let flat: Vec<f64> = discs.iter().flat_map(|d| [d.x, d.y, d.r]).collect();
    Float64Array::from(flat.as_slice())
}

/// How far `x, y` is from an outline's discs.
#[wasm_bindgen(js_name = discsDistance)]
pub fn discs_distance_js(x: f64, y: f64, discs: &[f64]) -> f64 {
    discs_distance((x, y), &discs_in(discs))
}

/// The path as points `spacing` apart, pressure interpolated.
#[wasm_bindgen(js_name = evenPoints)]
pub fn even_points_js(points: &[f64], spacing: f64) -> Float64Array {
    let pts: Vec<[f64; 3]> = points.as_chunks::<3>().0.to_vec();
    let flat: Vec<f64> = even_points(&pts, spacing).into_iter().flatten().collect();
    Float64Array::from(flat.as_slice())
}

// ---- the fence and merging ----------------------------------------------------

/// The page's one ink fence: `{start, end, json}` (string indices), or `undefined`.
#[wasm_bindgen(js_name = findInkFence)]
pub fn find_ink_fence_js(markdown: &str) -> Option<Object> {
    let f = find_ink_fence(markdown)?;
    let out = Object::new();
    set(&out, "start", utf16_index(markdown, f.start).into());
    set(&out, "end", utf16_index(markdown, f.end).into());
    set(
        &out,
        "json",
        jm_ink::json::stringify(&Value::Object(f.data)).into(),
    );
    Some(out)
}

/// The fence for this data (a JSON object), in the page editor's layout.
#[wasm_bindgen(js_name = writeInkFence)]
pub fn write_ink_fence_js(data_json: &str) -> Result<String, JsError> {
    match json_in(data_json)? {
        Value::Object(map) => Ok(write_ink_fence(&map)),
        _ => Err(JsError::new("expected a JSON object")),
    }
}

/// Two copies of a page merged, ink by id: `{ok: true, markdown}` or
/// `{ok: false, reason}`. `base` is the copy both started from, when known.
#[wasm_bindgen(js_name = mergePageInk)]
pub fn merge_page_ink_js(base: Option<String>, mine: &str, theirs: &str) -> Object {
    let out = Object::new();
    match merge_page_ink(base.as_deref(), mine, theirs) {
        Ok(markdown) => {
            set(&out, "ok", true.into());
            set(&out, "markdown", markdown.into());
        }
        Err(reason) => {
            set(&out, "ok", false.into());
            set(&out, "reason", reason.into());
        }
    }
    out
}

/// Stroke lists merged by id. Input: `{base?, mine, theirs, mineDeleted,
/// theirsDeleted, onConflict: "fail" | "mine"}`. Output: `{ok: true, strokes,
/// deleted}` or `{ok: false, reason}`, as JSON text.
#[wasm_bindgen(js_name = mergeStrokes)]
pub fn merge_strokes_js(input_json: &str) -> Result<String, JsError> {
    let v = json_in(input_json)?;
    let list = |key: &str| -> Result<Vec<Value>, JsError> {
        match v.get(key) {
            Some(Value::Array(a)) => Ok(a.clone()),
            _ => Err(JsError::new(&format!("{key} must be an array"))),
        }
    };
    let base = match v.get("base") {
        Some(Value::Array(a)) => Some(a.clone()),
        _ => None,
    };
    let (mine, theirs) = (list("mine")?, list("theirs")?);
    let (mine_deleted, theirs_deleted) = (
        strings(v.get("mineDeleted")),
        strings(v.get("theirsDeleted")),
    );
    let on_conflict = match v.get("onConflict").and_then(Value::as_str) {
        Some("mine") => OnConflict::Mine,
        _ => OnConflict::Fail,
    };
    let merged = merge_strokes(&StrokeMergeInput {
        base: base.as_deref(),
        mine: &mine,
        theirs: &theirs,
        mine_deleted: &mine_deleted,
        theirs_deleted: &theirs_deleted,
        on_conflict,
    });
    let mut out = Map::new();
    match merged {
        Ok(m) => {
            out.insert("ok".into(), Value::Bool(true));
            out.insert("strokes".into(), Value::Array(m.strokes));
            out.insert(
                "deleted".into(),
                Value::Array(m.deleted.into_iter().map(Value::from).collect()),
            );
        }
        Err(reason) => {
            out.insert("ok".into(), Value::Bool(false));
            out.insert("reason".into(), Value::from(reason));
        }
    }
    Ok(jm_ink::json::stringify(&Value::Object(out)))
}

/// Whether a page's ink reads and writes back unchanged (for a caller that
/// wants proof before trusting the module with a save). A page without ink has
/// nothing to write, so it counts as unchanged.
#[wasm_bindgen(js_name = roundTrips)]
pub fn round_trips(markdown: &str) -> bool {
    let ink = jm_ink::PageInk::read(markdown);
    if ink.strokes.is_empty() && ink.marks.is_empty() && find_ink_fence(markdown).is_none() {
        return true;
    }
    ink.write(markdown).is_none_or(|out| out == markdown)
}
