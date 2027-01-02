//! The eraser (web `InkLayer.erase` and `eraseAway`): a stroke goes when the
//! eraser's path, sampled every few px, comes within the eraser's radius plus
//! half the stroke's width of any of its lines.

use crate::stroke::{element_lines, is_canvas, segment_distance, width};
use serde_json::Value;

/// The path with a point at least every `step` units, its own points kept.
pub fn densify(path: &[(f64, f64)], step: f64) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = path.first().copied().into_iter().collect();
    for pair in path.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let n = ((b.0 - a.0).hypot(b.1 - a.1) / step).ceil() as usize;
        for k in 1..=n {
            out.push((
                a.0 + ((b.0 - a.0) * k as f64) / n as f64,
                a.1 + ((b.1 - a.1) * k as f64) / n as f64,
            ));
        }
    }
    out
}

/// The indices of the canvas strokes an eraser dragged along `path` takes.
/// `path`, `radius` and `step` are in canvas px: at a zoom of `z`, pass the
/// screen's 10 px radius and 3 px step divided by `z`.
pub fn erased_by(strokes: &[Value], path: &[(f64, f64)], radius: f64, step: f64) -> Vec<usize> {
    if path.is_empty() {
        return Vec::new();
    }
    let pts = densify(path, step);
    strokes
        .iter()
        .enumerate()
        .filter(|(_, s)| is_canvas(s))
        .filter(|(_, s)| {
            let reach = radius + width(s) / 2.0;
            element_lines(s).iter().any(|line| {
                pts.iter().any(|&p| match line.as_slice() {
                    [one] => segment_distance(p, (one.x, one.y), (one.x, one.y)) <= reach,
                    _ => line
                        .windows(2)
                        .any(|w| segment_distance(p, (w[0].x, w[0].y), (w[1].x, w[1].y)) <= reach),
                })
            })
        })
        .map(|(i, _)| i)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_eraser_takes_what_it_passes_near() {
        let strokes = vec![
            json!({"id":"a","space":"canvas","width":2,"box":{"x":10,"y":40,"w":30,"h":10},"points":[[0,0],[30,10]]}),
            json!({"id":"b","space":"canvas","width":2,"box":{"x":500,"y":500,"w":1,"h":1},"points":[[0,0],[1,1]]}),
            json!({"color":"#d94e3b","width":2.5,"points":[[8,-6],[40,-9]],"at":5}),
        ];
        assert_eq!(
            erased_by(&strokes, &[(0.0, 30.0), (60.0, 30.0)], 10.0, 3.0),
            vec![0]
        );
        assert!(erased_by(&strokes, &[(0.0, 20.0)], 10.0, 3.0).is_empty());
    }
}
