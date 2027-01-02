//! The pens, their widths and the limits every editor uses
//! (web `brush-style.ts`, `ink-stroke.ts`, `ink-layer.ts`).

/// The pen's widths in CSS px; the first is a new editor's pen.
pub const PEN_WIDTHS: [f64; 3] = [1.5, 2.5, 5.0];
/// The highlighter's widths in CSS px; the middle one is a new editor's.
pub const HIGHLIGHTER_WIDTHS: [f64; 3] = [10.0, 18.0, 28.0];
pub const PEN_WIDTH: f64 = PEN_WIDTHS[0];
pub const HIGHLIGHTER_WIDTH: f64 = HIGHLIGHTER_WIDTHS[1];
/// The opacities a brush can be set to, in percent.
pub const BRUSH_OPACITIES: [u8; 4] = [25, 50, 75, 100];

/// The pen's automatic ink as written for readers that don't know `"tone"`.
pub const PEN_COLOR: &str = "#222222";
pub const HIGHLIGHTER_COLOR: &str = "#f5c400";
/// How strongly a highlighter stroke is painted over light paper, and over dark.
pub const HIGHLIGHTER_OPACITY: f64 = 0.36;
pub const HIGHLIGHTER_OPACITY_DARK: f64 = 0.5;

/// A stroke's width when it has none (the web's `Number(width) || 2`).
pub const DEFAULT_WIDTH: f64 = 2.0;
/// How far from the eraser's path, in CSS px, a stroke is touched (plus half its width).
pub const ERASER_RADIUS: f64 = 10.0;
/// The lightest pressure a pen sample is drawn with, so a stroke never pinches to a point.
pub const MIN_PRESSURE: f64 = 0.15;
/// How far a thinned stroke may stray from what was drawn, in canvas px at 100 %.
pub const SIMPLIFY_TOLERANCE: f64 = 0.25;
/// How far a pen's pressure may stray from a straight ramp between kept points.
pub const PRESSURE_TOLERANCE: f64 = 0.08;
/// The most erased ids a fence remembers; the oldest go first.
pub const MAX_TOMBSTONES: usize = 512;

/// `"origin": "editor"`: canvas strokes measured from the editor's top-left.
pub const INK_ORIGIN: &str = "editor";
/// The page column's widest text, in CSS px.
pub const DEFAULT_COLUMN: f64 = 752.0;

/// A brush colour at `opacity` percent, as `#rrggbbaa` (web `brushColor`).
/// Colours that are not `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` are kept.
pub fn brush_color(color: &str, opacity: u8) -> String {
    if opacity >= 100 {
        return color.to_string();
    }
    let digits = match color.strip_prefix('#') {
        Some(d) if d.chars().all(|c| c.is_ascii_hexdigit()) => d.to_string(),
        _ => return color.to_string(),
    };
    let long = match digits.len() {
        3 | 4 => digits.chars().flat_map(|c| [c, c]).collect::<String>(),
        6 | 8 => digits,
        _ => return color.to_string(),
    };
    let alpha = if long.len() == 8 {
        u32::from_str_radix(&long[6..], 16).unwrap_or(255)
    } else {
        255
    };
    let scaled = crate::json::js_round(f64::from(alpha) * f64::from(opacity) / 100.0) as u32;
    format!("#{}{:02x}", &long[..6], scaled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brush_colours_carry_their_opacity() {
        assert_eq!(brush_color("#2f6fdf", 50), "#2f6fdf80");
        assert_eq!(brush_color("#2f6fdf", 100), "#2f6fdf");
        assert_eq!(brush_color("#abc", 25), "#aabbcc40");
        assert_eq!(brush_color("#2f6fdf80", 50), "#2f6fdf40");
    }
}
