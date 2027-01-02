use super::*;

/// A shape's lines in placed units: the line, the arrow's head, the
/// rectangle's sides, the ellipse as 64 segments.
pub fn shape_lines(stroke: &Value) -> Vec<Vec<Point>> {
    let Some(shape) = read_shape(stroke) else {
        return Vec::new();
    };
    let pts = placed_points(stroke);
    if pts.len() < 2 {
        return Vec::new();
    }
    let (a, b) = (pts[0], pts[pts.len() - 1]);
    let plain = |p: Point| Point::new(p.x, p.y);
    match shape {
        Shape::Line => vec![vec![plain(a), plain(b)]],
        Shape::Arrow => {
            let w = as_number(stroke.get("width"))
                .filter(|w| *w != 0.0)
                .unwrap_or(2.0);
            let len = (b.x - a.x).hypot(b.y - a.y);
            let head = (len * 0.5).min(10f64.max(w * 4.0));
            let angle = (b.y - a.y).atan2(b.x - a.x);
            let wing = |turn: f64| {
                Point::new(
                    b.x - head * (angle + turn).cos(),
                    b.y - head * (angle + turn).sin(),
                )
            };
            vec![
                vec![plain(a), plain(b)],
                vec![wing(0.5), plain(b), wing(-0.5)],
            ]
        }
        Shape::Rect | Shape::Ellipse => {
            let corners: Vec<Point> = match read_box(stroke) {
                None => {
                    let (x0, x1, y0, y1) = (a.x.min(b.x), a.x.max(b.x), a.y.min(b.y), a.y.max(b.y));
                    vec![
                        Point::new(x0, y0),
                        Point::new(x1, y0),
                        Point::new(x1, y1),
                        Point::new(x0, y1),
                    ]
                }
                Some(bx) => place(
                    stroke,
                    &[
                        Point::new(0.0, 0.0),
                        Point::new(bx.w, 0.0),
                        Point::new(bx.w, bx.h),
                        Point::new(0.0, bx.h),
                    ],
                ),
            };
            let (tl, tr, br, bl) = (corners[0], corners[1], corners[2], corners[3]);
            if shape == Shape::Rect {
                return vec![vec![tl, tr, br, bl, tl]];
            }
            let (cx, cy) = ((tl.x + br.x) / 2.0, (tl.y + br.y) / 2.0);
            let ux = ((tr.x - tl.x) / 2.0, (tr.y - tl.y) / 2.0);
            let uy = ((bl.x - tl.x) / 2.0, (bl.y - tl.y) / 2.0);
            let ring = (0..=64)
                .map(|i| {
                    let t = (f64::from(i) / 64.0) * std::f64::consts::PI * 2.0;
                    Point::new(
                        cx + ux.0 * t.cos() + uy.0 * t.sin(),
                        cy + ux.1 * t.cos() + uy.1 * t.sin(),
                    )
                })
                .collect();
            vec![ring]
        }
    }
}

/// The element's lines as drawn: a shape's sides, or the stroke's own path.
pub fn element_lines(stroke: &Value) -> Vec<Vec<Point>> {
    if read_shape(stroke).is_some() {
        shape_lines(stroke)
    } else {
        vec![placed_points(stroke)]
    }
}

/// The distance from `p` to the segment `a`–`b`.
pub fn segment_distance(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len = dx * dx + dy * dy;
    let t = if len == 0.0 {
        0.0
    } else {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / len).clamp(0.0, 1.0)
    };
    (p.0 - (a.0 + t * dx)).hypot(p.1 - (a.1 + t * dy))
}

/// How far `p` is from the element's lines.
pub fn distance_to_element(stroke: &Value, p: (f64, f64)) -> f64 {
    let mut best = f64::INFINITY;
    for line in element_lines(stroke) {
        if line.len() == 1 {
            best = best.min((p.0 - line[0].x).hypot(p.1 - line[0].y));
        }
        for w in line.windows(2) {
            best = best.min(segment_distance(p, (w[0].x, w[0].y), (w[1].x, w[1].y)));
        }
    }
    best
}

/// Whether `p` is inside the closed polygon `ring` (even-odd).
pub fn inside_polygon(p: (f64, f64), ring: &[(f64, f64)]) -> bool {
    let mut inside = false;
    let mut j = ring.len().wrapping_sub(1);
    for i in 0..ring.len() {
        let (a, b) = (ring[i], ring[j]);
        if (a.1 > p.1) != (b.1 > p.1) && p.0 < ((b.0 - a.0) * (p.1 - a.1)) / (b.1 - a.1) + a.0 {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Whether a lasso takes the element: at least half of its points are inside.
pub fn lasso_takes(stroke: &Value, lasso: &[(f64, f64)]) -> bool {
    let pts: Vec<Point> = element_lines(stroke).into_iter().flatten().collect();
    if pts.is_empty() || lasso.len() < 3 {
        return false;
    }
    let inside = pts
        .iter()
        .filter(|p| inside_polygon((p.x, p.y), lasso))
        .count();
    inside * 2 >= pts.len()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// The box around the element's lines, with half its width on every side.
pub fn element_bounds(stroke: &Value) -> Option<Bounds> {
    let pts: Vec<Point> = element_lines(stroke).into_iter().flatten().collect();
    if pts.is_empty() {
        return None;
    }
    let half = as_number(stroke.get("width"))
        .filter(|w| *w != 0.0)
        .unwrap_or(2.0)
        / 2.0;
    let mut b = Bounds {
        left: f64::INFINITY,
        top: f64::INFINITY,
        right: f64::NEG_INFINITY,
        bottom: f64::NEG_INFINITY,
    };
    for p in pts {
        b.left = b.left.min(p.x);
        b.right = b.right.max(p.x);
        b.top = b.top.min(p.y);
        b.bottom = b.bottom.max(p.y);
    }
    Some(Bounds {
        left: b.left - half,
        top: b.top - half,
        right: b.right + half,
        bottom: b.bottom + half,
    })
}

/// The element moved by `dx`, `dy` canvas px. A boxed element moves its box and
/// keeps every point; an older stroke without a box is boxed now (with a new id
/// if it had none), so later moves never rewrite its points.
pub fn moved(stroke: &Value, dx: f64, dy: f64) -> Value {
    let mut out = stroke.clone();
    if let Some(b) = read_box(stroke) {
        let mut nb = stroke["box"].as_object().cloned().unwrap_or_default();
        nb.insert("x".into(), number(round1(b.x + dx)));
        nb.insert("y".into(), number(round1(b.y + dy)));
        out["box"] = Value::Object(nb);
        return out;
    }
    let placed: Vec<Point> = placed_points(stroke)
        .into_iter()
        .map(|p| Point {
            x: p.x + dx,
            y: p.y + dy,
            p: p.p,
        })
        .collect();
    let (b, rel) = boxed(&placed);
    let obj = out.as_object_mut().expect("a stroke is an object");
    let id = own_id(stroke).map(str::to_string).unwrap_or_else(new_id);
    obj.insert("id".into(), Value::from(id));
    obj.insert("box".into(), b.json());
    obj.insert(
        "points".into(),
        Value::Array(rel.iter().map(Point::json).collect()),
    );
    out
}
