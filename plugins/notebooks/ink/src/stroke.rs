//! A canvas stroke: its identity, its box, its turn, its shape, thinning on
//! pen-up and the geometry the eraser and the lasso use (web `ink-stroke.ts`).
//!
//! - `id`: a short random name, so two devices' copies of a page merge stroke
//!   by stroke and an erase is remembered (`deleted` in the fence).
//! - `box`: `{x, y, w, h}` in canvas px. Points are relative to its top-left,
//!   so moving a stroke moves its box and never rewrites a point.
//! - `xf`: an optional turn and stretch about the box's centre, `{r, sx, sy}`.
//! - A point is `[x, y]` or `[x, y, p]`, `p` the pen's pressure from 0 to 1.
//! - `"kind": "shape"` with `"shape"`: a drawn line, arrow, rectangle or ellipse.
//!
//! Strokes are `serde_json::Value`s so every key this crate does not know is kept.

use crate::brush::{DEFAULT_WIDTH, MIN_PRESSURE, PRESSURE_TOLERANCE, SIMPLIFY_TOLERANCE};
use crate::json::{as_number, js_round, number, round1, round2};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    /// The pen's pressure, 0 to 1, when the sample has one.
    pub p: Option<f64>,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Point {
        Point { x, y, p: None }
    }

    pub fn pressed(x: f64, y: f64, p: f64) -> Point {
        Point { x, y, p: Some(p) }
    }

    fn json(&self) -> Value {
        let mut out = vec![number(self.x), number(self.y)];
        if let Some(p) = self.p {
            out.push(number(p));
        }
        Value::Array(out)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InkBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl InkBox {
    fn json(&self) -> Value {
        let mut m = Map::new();
        m.insert("x".into(), number(self.x));
        m.insert("y".into(), number(self.y));
        m.insert("w".into(), number(self.w));
        m.insert("h".into(), number(self.h));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform {
    /// Clockwise turn, in degrees.
    pub r: f64,
    pub sx: f64,
    pub sy: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    Line,
    Arrow,
    Rect,
    Ellipse,
}

impl Shape {
    pub fn name(self) -> &'static str {
        match self {
            Shape::Line => "line",
            Shape::Arrow => "arrow",
            Shape::Rect => "rect",
            Shape::Ellipse => "ellipse",
        }
    }

    pub fn from_name(name: &str) -> Option<Shape> {
        match name {
            "line" => Some(Shape::Line),
            "arrow" => Some(Shape::Arrow),
            "rect" => Some(Shape::Rect),
            "ellipse" => Some(Shape::Ellipse),
            _ => None,
        }
    }
}

fn finite(v: Option<&Value>) -> Option<f64> {
    v?.as_f64().filter(|n| n.is_finite())
}

/// A new stroke id: 10 base-36 characters (about 52 bits).
pub fn new_id() -> String {
    let mut bytes = [0u8; 10];
    getrandom::getrandom(&mut bytes).expect("the system has randomness");
    bytes
        .iter()
        .map(|b| char::from_digit(u32::from(b % 36), 36).expect("below 36"))
        .collect()
}

/// The stroke's own id, when it was saved with one.
pub fn own_id(stroke: &Value) -> Option<&str> {
    stroke
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.chars().count() <= 64)
}

/// Whether the stroke lies on the page's canvas (`"space": "canvas"`).
pub fn is_canvas(stroke: &Value) -> bool {
    stroke.get("space").and_then(Value::as_str) == Some("canvas")
}

pub fn is_highlighter(stroke: &Value) -> bool {
    stroke.get("tool").and_then(Value::as_str) == Some("highlighter")
}

/// The stroke's width in CSS px (`Number(width) || 2`).
pub fn width(stroke: &Value) -> f64 {
    as_number(stroke.get("width"))
        .filter(|w| *w != 0.0)
        .unwrap_or(DEFAULT_WIDTH)
}

/// The stroke's box, or None when it has none or it is malformed.
pub fn read_box(stroke: &Value) -> Option<InkBox> {
    let b = stroke.get("box")?.as_object()?;
    let (x, y, w, h) = (
        finite(b.get("x"))?,
        finite(b.get("y"))?,
        finite(b.get("w"))?,
        finite(b.get("h"))?,
    );
    Some(InkBox {
        x,
        y,
        w: w.max(0.0),
        h: h.max(0.0),
    })
}

/// The stroke's turn and stretch, or None when it has none (or none that changes anything).
pub fn read_transform(stroke: &Value) -> Option<Transform> {
    let t = stroke.get("xf")?.as_object()?;
    let num = |k: &str, d: f64| finite(t.get(k)).unwrap_or(d);
    let xf = Transform {
        r: num("r", 0.0),
        sx: num("sx", 1.0),
        sy: num("sy", 1.0),
    };
    (xf.r != 0.0 || xf.sx != 1.0 || xf.sy != 1.0).then_some(xf)
}

pub fn read_shape(stroke: &Value) -> Option<Shape> {
    if stroke.get("kind").and_then(Value::as_str) != Some("shape") {
        return None;
    }
    Shape::from_name(stroke.get("shape")?.as_str()?)
}

/// The stroke's points as stored: those with a finite x and y, pressure kept when finite.
pub fn stored_points(stroke: &Value) -> Vec<Point> {
    stroke
        .get("points")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|p| {
                    let p = p.as_array()?;
                    let x = finite(p.first())?;
                    let y = finite(p.get(1))?;
                    Some(Point {
                        x,
                        y,
                        p: finite(p.get(2)),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The stroke's points where they are drawn: its box and turn applied.
pub fn placed_points(stroke: &Value) -> Vec<Point> {
    place(stroke, &stored_points(stroke))
}

fn place(stroke: &Value, pts: &[Point]) -> Vec<Point> {
    let Some(b) = read_box(stroke) else {
        return pts.to_vec();
    };
    let moved = pts.iter().map(|p| Point {
        x: p.x + b.x,
        y: p.y + b.y,
        p: p.p,
    });
    let Some(xf) = read_transform(stroke) else {
        return moved.collect();
    };
    let (cx, cy) = (b.x + b.w / 2.0, b.y + b.h / 2.0);
    let a = xf.r * std::f64::consts::PI / 180.0;
    let (cos, sin) = (a.cos(), a.sin());
    moved
        .map(|p| {
            let dx = (p.x - cx) * xf.sx;
            let dy = (p.y - cy) * xf.sy;
            Point {
                x: cx + dx * cos - dy * sin,
                y: cy + dx * sin + dy * cos,
                p: p.p,
            }
        })
        .collect()
}

/// The box around points, its corner rounded down to tenths.
pub fn box_around(points: &[Point]) -> InkBox {
    if points.is_empty() {
        return InkBox {
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
        };
    }
    let (mut left, mut top, mut right, mut bottom) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for p in points {
        left = left.min(p.x);
        right = right.max(p.x);
        top = top.min(p.y);
        bottom = bottom.max(p.y);
    }
    let x = (left * 10.0).floor() / 10.0;
    let y = (top * 10.0).floor() / 10.0;
    InkBox {
        x,
        y,
        w: round1(right - x),
        h: round1(bottom - y),
    }
}

/// Absolute canvas points as a box and points relative to it (tenths; pressure to hundredths).
pub fn boxed(points: &[Point]) -> (InkBox, Vec<Point>) {
    let b = box_around(points);
    let rel = points
        .iter()
        .map(|p| Point {
            x: round1(p.x - b.x),
            y: round1(p.y - b.y),
            p: p.p.map(round2),
        })
        .collect();
    (b, rel)
}

fn sq_seg_dist(p: Point, a: Point, b: Point) -> f64 {
    let (mut x, mut y) = (a.x, a.y);
    let (mut dx, mut dy) = (b.x - x, b.y - y);
    if dx != 0.0 || dy != 0.0 {
        let t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
        if t > 1.0 {
            x = b.x;
            y = b.y;
        } else if t > 0.0 {
            x += dx * t;
            y += dy * t;
        }
    }
    dx = p.x - x;
    dy = p.y - y;
    dx * dx + dy * dy
}

/// simplify-js's Douglas–Peucker (BSD-2-Clause, ../THIRD_PARTY_LICENSES.txt): the indices it keeps.
fn douglas_peucker(points: &[Point], tolerance: f64) -> Vec<usize> {
    fn step(points: &[Point], first: usize, last: usize, sq_tolerance: f64, kept: &mut Vec<usize>) {
        let mut max = sq_tolerance;
        let mut index = 0;
        for (i, &p) in points.iter().enumerate().take(last).skip(first + 1) {
            let d = sq_seg_dist(p, points[first], points[last]);
            if d > max {
                index = i;
                max = d;
            }
        }
        if max > sq_tolerance {
            if index - first > 1 {
                step(points, first, index, sq_tolerance, kept);
            }
            kept.push(index);
            if last - index > 1 {
                step(points, index, last, sq_tolerance, kept);
            }
        }
    }
    if points.len() <= 2 {
        return (0..points.len()).collect();
    }
    let last = points.len() - 1;
    let mut kept = vec![0];
    step(points, 0, last, tolerance * tolerance, &mut kept);
    kept.push(last);
    kept
}

/// Thinning on pen-up: drops the samples a stroke does not need, keeping every
/// point within `tolerance` px of the path drawn. A point the path could drop
/// stays when the pressure there strays more than `PRESSURE_TOLERANCE` from a
/// straight ramp between its kept neighbours, so a pressed swell is kept.
pub fn thin(points: &[Point], tolerance: f64) -> Vec<Point> {
    if points.len() <= 2 {
        return points.to_vec();
    }
    let kept = douglas_peucker(points, tolerance);
    if !points.iter().any(|p| p.p.is_some()) {
        return kept.into_iter().map(|i| points[i]).collect();
    }
    let pressure = |i: usize| points[i].p.unwrap_or(0.5);
    let mut keep = kept.clone();
    fn ramp(from: usize, to: usize, pressure: &dyn Fn(usize) -> f64, keep: &mut Vec<usize>) {
        let mut worst = None;
        let mut most = PRESSURE_TOLERANCE;
        for i in from + 1..to {
            let t = (i - from) as f64 / (to - from) as f64;
            let off = (pressure(i) - (pressure(from) + (pressure(to) - pressure(from)) * t)).abs();
            if off > most {
                most = off;
                worst = Some(i);
            }
        }
        if let Some(worst) = worst {
            keep.push(worst);
            ramp(from, worst, pressure, keep);
            ramp(worst, to, pressure, keep);
        }
    }
    for pair in kept.windows(2) {
        ramp(pair[0], pair[1], &pressure, &mut keep);
    }
    keep.sort_unstable();
    keep.dedup();
    keep.into_iter().map(|i| points[i]).collect()
}

/// A pen's pressure, steadied: a sample without pressure (or 0) takes its
/// neighbour's, and every sample is at least `MIN_PRESSURE`. Running it twice
/// changes nothing.
pub fn steady_pressure(points: &[Point]) -> Vec<Point> {
    let raw: Vec<Option<f64>> = points
        .iter()
        .map(|p| p.p.filter(|v| *v > 0.0).map(|v| v.min(1.0)))
        .collect();
    let mut carry = raw.iter().flatten().next().copied().unwrap_or(0.5);
    points
        .iter()
        .zip(raw)
        .map(|(p, known)| {
            if let Some(k) = known {
                carry = k;
            }
            Point {
                x: p.x,
                y: p.y,
                p: Some(carry.max(MIN_PRESSURE)),
            }
        })
        .collect()
}

/// What a new pen or highlighter stroke is drawn with.
#[derive(Debug, Clone, PartialEq)]
pub struct Ink {
    pub color: String,
    /// Drawn in the page text's colour, which follows the theme (`"tone": "text"`).
    pub text_tone: bool,
    pub width: f64,
    pub highlighter: bool,
    /// Drawn while a recording ran: seconds into it, and the recording.
    pub recording: Option<(f64, String)>,
}

/// A drawn stroke as it is stored (web `finishStroke`): a pen's pressure
/// steadied, thinned by at most `tolerance` canvas px, on the canvas with a new
/// id and a box. `points` are absolute canvas px.
pub fn finish_stroke(ink: &Ink, points: &[Point], tolerance: f64) -> Option<Value> {
    if points.is_empty() {
        return None;
    }
    let steady: Vec<Point> = if points.iter().any(|p| p.p.is_some()) {
        steady_pressure(points)
            .into_iter()
            .map(|p| Point {
                p: p.p.map(|v| js_round(v * 1000.0) / 1000.0),
                ..p
            })
            .collect()
    } else {
        points.to_vec()
    };
    let (b, rel) = boxed(&thin(&steady, tolerance));
    let mut out = Map::new();
    out.insert("id".into(), Value::from(new_id()));
    out.insert("color".into(), Value::from(ink.color.clone()));
    if ink.text_tone {
        out.insert("tone".into(), Value::from("text"));
    }
    out.insert("width".into(), number(ink.width));
    out.insert("space".into(), Value::from("canvas"));
    out.insert("box".into(), b.json());
    let pressed = rel.iter().any(|p| p.p.is_some());
    out.insert(
        "points".into(),
        Value::Array(rel.iter().map(Point::json).collect()),
    );
    if ink.highlighter {
        out.insert("tool".into(), Value::from("highlighter"));
    } else if !pressed {
        out.insert("pressure".into(), Value::from("simulated"));
    }
    if let Some((t, rec)) = &ink.recording {
        out.insert("t".into(), number(js_round(t * 10.0) / 10.0));
        out.insert("rec".into(), Value::from(rec.clone()));
    }
    Some(Value::Object(out))
}

/// A pen or highlighter stroke through `points` (canvas px, pressure 0 to 1 when
/// the pen reports any), as the web page editor makes one: points to tenths and
/// pressure to hundredths as sampled, the width to tenths, then [`finish_stroke`].
pub fn new_stroke(ink: &Ink, points: &[Point]) -> Option<Value> {
    let sampled: Vec<Point> = points
        .iter()
        .map(|p| Point {
            x: round1(p.x),
            y: round1(p.y),
            p: p.p.map(round2),
        })
        .collect();
    let ink = Ink {
        width: round1(ink.width),
        ..ink.clone()
    };
    finish_stroke(&ink, &sampled, SIMPLIFY_TOLERANCE)
}

/// A new shape dragged from `from` to `to` (web `newShape` and `commitShape`).
pub fn new_shape(shape: Shape, from: (f64, f64), to: (f64, f64), ink: &Ink) -> Value {
    let b = box_around(&[Point::new(from.0, from.1), Point::new(to.0, to.1)]);
    let rel = |p: (f64, f64)| Point::new(round1(p.0 - b.x), round1(p.1 - b.y));
    let points = match shape {
        Shape::Line | Shape::Arrow => vec![rel(from), rel(to)],
        Shape::Rect | Shape::Ellipse => vec![Point::new(0.0, 0.0), Point::new(b.w, b.h)],
    };
    let mut out = Map::new();
    out.insert("id".into(), Value::from(new_id()));
    out.insert("kind".into(), Value::from("shape"));
    out.insert("shape".into(), Value::from(shape.name()));
    out.insert("color".into(), Value::from(ink.color.clone()));
    if ink.text_tone {
        out.insert("tone".into(), Value::from("text"));
    }
    out.insert("width".into(), number(round1(ink.width)));
    out.insert("space".into(), Value::from("canvas"));
    out.insert("box".into(), b.json());
    out.insert(
        "points".into(),
        Value::Array(points.iter().map(Point::json).collect()),
    );
    Value::Object(out)
}

/// A shape's drag held to 45° steps (lines) or squares and circles (boxes).
pub fn constrain_shape(shape: Shape, from: (f64, f64), to: (f64, f64)) -> (f64, f64) {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    match shape {
        Shape::Line | Shape::Arrow => {
            let len = dx.hypot(dy);
            let quarter = std::f64::consts::PI / 4.0;
            let step = js_round(dy.atan2(dx) / quarter) * quarter;
            (from.0 + len * step.cos(), from.1 + len * step.sin())
        }
        Shape::Rect | Shape::Ellipse => {
            let side = dx.abs().max(dy.abs());
            let sign = |d: f64| if d == 0.0 { 1.0 } else { d.signum() };
            (from.0 + sign(dx) * side, from.1 + sign(dy) * side)
        }
    }
}

mod geometry;
pub use crate::tombstones::{read_tombstones, with_tombstones};
pub use geometry::*;

#[cfg(test)]
mod tests;
