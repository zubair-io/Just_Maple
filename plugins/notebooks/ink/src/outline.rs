//! What a stroke looks like: the shape every renderer fills, so a line is as
//! thick on the reMarkable, the desktop and the web (web `pressureDiscs`).
//!
//! A pen stroke with pressure, or one saved with `"pressure": "simulated"`, is
//! a chain of discs a fifth of its width apart; each disc and the band joining
//! it to the next are filled with one non-zero fill. Highlighter strokes,
//! shapes and older strokes are even lines of the stroke's width.

use crate::brush::MIN_PRESSURE;
use crate::stroke::{element_lines, is_highlighter, placed_points, read_shape, width, Point};
use serde_json::Value;

/// The spacing of the discs, as a share of the stroke's width.
const OUTLINE_SPACING: f64 = 0.2;
/// How much a pen stroke's path is smoothed: a Gaussian this many widths wide.
const PATH_SMOOTHING: f64 = 0.35;

/// A disc of a stroke's outline: its centre and radius, in placed units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Disc {
    pub x: f64,
    pub y: f64,
    pub r: f64,
}

/// How a renderer draws a stroke.
#[derive(Debug, Clone, PartialEq)]
pub enum Outline {
    /// Fill each disc and each [`band_between`] neighbours with one non-zero fill.
    Discs(Vec<Disc>),
    /// Stroke each polyline `width` wide, with round caps and joins.
    Lines { lines: Vec<Vec<Point>>, width: f64 },
}

/// Whether the stroke is drawn as a pressure outline: a pen stroke (not a shape,
/// not the highlighter) whose points carry pressure, or one saved with
/// `"pressure": "simulated"`. Every other stroke keeps its even line.
pub fn drawn_with_pressure(stroke: &Value) -> bool {
    if is_highlighter(stroke) || read_shape(stroke).is_some() {
        return false;
    }
    stroke.get("pressure").and_then(Value::as_str) == Some("simulated")
        || stroke
            .get("points")
            .and_then(Value::as_array)
            .is_some_and(|pts| {
                pts.iter()
                    .any(|p| p.as_array().is_some_and(|p| p.len() > 2))
            })
}

/// The outline of a stored stroke, in placed units (canvas px for a canvas stroke).
pub fn outline(stroke: &Value) -> Outline {
    let w = width(stroke);
    if drawn_with_pressure(stroke) {
        Outline::Discs(pressure_discs(&placed_points(stroke), w))
    } else {
        Outline::Lines {
            lines: element_lines(stroke),
            width: w,
        }
    }
}

/// The radius a pen of `width` draws with at `pressure` (None: a stroke without pressure).
pub fn pen_radius(width: f64, pressure: Option<f64>) -> f64 {
    let size = width * 1.15;
    match pressure {
        Some(p) => size * (std::f64::consts::FRAC_PI_2 * (0.5 - 0.45 * (0.5 - p))).sin(),
        None => size / 2.0,
    }
}

/// A pen stroke as discs a fifth of its width apart along its path: pressure
/// steadied and smoothed, the path smoothed a little, the ends kept where the
/// pen landed and lifted. Live or kept and thinned, the same points give the
/// same discs, so a stroke draws the same while it is drawn and after.
pub fn pressure_discs(points: &[Point], width: f64) -> Vec<Disc> {
    let real = points.iter().any(|p| p.p.is_some());
    let source: Vec<[f64; 3]> = if real {
        crate::stroke::steady_pressure(points)
            .iter()
            .map(|p| [p.x, p.y, p.p.unwrap_or(0.5)])
            .collect()
    } else {
        points.iter().map(|p| [p.x, p.y, 0.5]).collect()
    };
    let mut even = even_points(&source, width * OUTLINE_SPACING);
    if real {
        smooth_pressure(&mut even, 5);
    }
    smooth_path(&mut even, PATH_SMOOTHING / OUTLINE_SPACING);
    even.iter()
        .map(|&[x, y, p]| Disc {
            x,
            y,
            r: pen_radius(width, real.then_some(p)),
        })
        .collect()
}

/// The path through `points` (`[x, y, p]`) as points `spacing` apart along it,
/// pressure interpolated, always keeping the first and last point.
pub fn even_points(points: &[[f64; 3]], spacing: f64) -> Vec<[f64; 3]> {
    let Some(first) = points.first() else {
        return Vec::new();
    };
    let step = spacing.max(0.05);
    let mut out = vec![*first];
    let mut left = step;
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let len = (b[0] - a[0]).hypot(b[1] - a[1]);
        if len == 0.0 {
            continue;
        }
        let mut along = 0.0;
        while len - along >= left {
            along += left;
            let t = along / len;
            out.push([
                a[0] + (b[0] - a[0]) * t,
                a[1] + (b[1] - a[1]) * t,
                a[2] + (b[2] - a[2]) * t,
            ]);
            left = step;
        }
        left -= len - along;
    }
    let last = points[points.len() - 1];
    let end = out[out.len() - 1];
    if (last[0] - end[0]).hypot(last[1] - end[1]) > step * 0.01 {
        out.push(last);
    }
    out
}

fn smooth_pressure(points: &mut [[f64; 3]], span: usize) {
    let half = span / 2;
    let p: Vec<f64> = points.iter().map(|q| q[2]).collect();
    for (i, point) in points.iter_mut().enumerate() {
        let window = &p[i.saturating_sub(half)..=(i + half).min(p.len() - 1)];
        point[2] = window.iter().sum::<f64>() / window.len() as f64;
    }
}

fn smooth_path(points: &mut [[f64; 3]], sigma: f64) {
    let reach = (sigma * 2.0).ceil() as usize;
    let weight: Vec<f64> = (0..=reach)
        .map(|k| (-((k * k) as f64) / (2.0 * sigma * sigma)).exp())
        .collect();
    let xs: Vec<f64> = points.iter().map(|q| q[0]).collect();
    let ys: Vec<f64> = points.iter().map(|q| q[1]).collect();
    let last = points.len().saturating_sub(1);
    for (i, point) in points.iter_mut().enumerate().take(last).skip(1) {
        let half = reach.min(i).min(last - i);
        let (mut sx, mut sy, mut sw) = (0.0, 0.0, 0.0);
        for k in 0..=2 * half {
            let at = i + k - half;
            let w = weight[k.abs_diff(half)];
            sx += xs[at] * w;
            sy += ys[at] * w;
            sw += w;
        }
        point[0] = sx / sw;
        point[1] = sy / sw;
    }
}

/// The four corners where two discs' outer tangents touch them, wound the way
/// a disc is (counter-clockwise in a y-down space); None when one disc holds the other.
pub fn band_between(a: Disc, b: Disc) -> Option<[(f64, f64); 4]> {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let d = dx.hypot(dy);
    if d <= (a.r - b.r).abs() + 1e-9 {
        return None;
    }
    let (ux, uy) = (dx / d, dy / d);
    let c = (a.r - b.r) / d;
    let s = (1.0 - c * c).sqrt();
    let n1 = (c * ux - s * uy, c * uy + s * ux);
    let n2 = (c * ux + s * uy, c * uy - s * ux);
    let at = |q: Disc, n: (f64, f64)| (q.x + q.r * n.0, q.y + q.r * n.1);
    let mut band = [at(a, n1), at(b, n1), at(b, n2), at(a, n2)];
    let area: f64 = (0..4)
        .map(|k| {
            let (p, q) = (band[k], band[(k + 1) % 4]);
            p.0 * q.1 - q.0 * p.1
        })
        .sum();
    if area < 0.0 {
        band.reverse();
    }
    Some(band)
}

/// How far `q` is inside (negative) or outside (positive) a stroke made of
/// `discs`, each pair of neighbours joined as a cone.
pub fn discs_distance(q: (f64, f64), discs: &[Disc]) -> f64 {
    let mut best = f64::INFINITY;
    for i in 0..discs.len() {
        let a = discs[i];
        let b = discs[(i + 1).min(discs.len() - 1)];
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let len2 = dx * dx + dy * dy;
        let t = if len2 == 0.0 {
            0.0
        } else {
            (((q.0 - a.x) * dx + (q.1 - a.y) * dy) / len2).clamp(0.0, 1.0)
        };
        let d = (q.0 - (a.x + dx * t)).hypot(q.1 - (a.y + dy * t)) - (a.r + (b.r - a.r) * t);
        best = best.min(d);
    }
    best
}

/// The radius the live stroke's newest sample is drawn with, while it is drawn.
pub fn live_radius(width: f64, pressure: Option<f64>) -> f64 {
    pen_radius(width, pressure.map(|p| p.clamp(MIN_PRESSURE, 1.0)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_simulated_stroke_is_as_wide_as_the_web_draws_it() {
        let s = json!({"width":1.5,"space":"canvas","pressure":"simulated","box":{"x":0,"y":0,"w":10,"h":0},"points":[[0,0],[10,0]]});
        let Outline::Discs(discs) = outline(&s) else {
            panic!("discs")
        };
        assert!(discs.iter().all(|d| (d.r - 1.5 * 1.15 / 2.0).abs() < 1e-12));
        assert_eq!(discs.len(), 35);
        assert_eq!((discs[0].x, discs[discs.len() - 1].x), (0.0, 10.0));
    }

    #[test]
    fn older_and_highlighter_strokes_are_even_lines() {
        let old = json!({"color":"#d94e3b","width":2.5,"points":[[8,-6],[40,-9]],"at":5});
        assert!(matches!(outline(&old), Outline::Lines { width, .. } if width == 2.5));
        let marker = json!({"tool":"highlighter","width":18,"space":"canvas","points":[[0,0,0.5],[9,9,0.5]]});
        assert!(!drawn_with_pressure(&marker));
    }

    #[test]
    fn bands_join_neighbouring_discs() {
        let band = band_between(
            Disc {
                x: 0.0,
                y: 0.0,
                r: 1.0,
            },
            Disc {
                x: 4.0,
                y: 0.0,
                r: 1.0,
            },
        )
        .unwrap();
        let ys: Vec<f64> = band.iter().map(|p| p.1.abs()).collect();
        assert!(ys.iter().all(|y| (y - 1.0).abs() < 1e-12));
        assert!(band_between(
            Disc {
                x: 0.0,
                y: 0.0,
                r: 5.0
            },
            Disc {
                x: 1.0,
                y: 0.0,
                r: 1.0
            }
        )
        .is_none());
    }
}
