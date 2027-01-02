//! JSON written the way JavaScript's `JSON.stringify` writes it, so a fence
//! this crate writes is byte for byte what the web would write: `100`, not
//! `100.0`, and the shortest digits that read back as the same number.

use serde_json::ser::Formatter;
use serde_json::Value;
use std::io;

struct JsFormatter;

impl Formatter for JsFormatter {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        if !value.is_finite() {
            return writer.write_all(b"null");
        }
        writer.write_all(ryu_js::Buffer::new().format(value).as_bytes())
    }

    fn write_f32<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f32) -> io::Result<()> {
        self.write_f64(writer, f64::from(value))
    }
}

/// `JSON.stringify(value)`.
pub fn stringify(value: &Value) -> String {
    let mut out = Vec::new();
    let mut serializer = serde_json::Serializer::with_formatter(&mut out, JsFormatter);
    serde::Serialize::serialize(value, &mut serializer).expect("a JSON value always serialises");
    String::from_utf8(out).expect("serde_json writes UTF-8")
}

/// A number as JSON keeps it: an integer when it is one, so it is written
/// without a fraction.
pub fn number(n: f64) -> Value {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        let n = if n == 0.0 { 0.0 } else { n };
        Value::from(n as i64)
    } else {
        serde_json::Number::from_f64(n)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/// `Math.round`: halves go up, towards positive infinity.
pub fn js_round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// Rounded to tenths, as strokes store their coordinates.
pub fn round1(n: f64) -> f64 {
    js_round(n * 10.0) / 10.0
}

/// Rounded to hundredths, as strokes store pressure.
pub fn round2(n: f64) -> f64 {
    js_round(n * 100.0) / 100.0
}

/// A JSON value as JavaScript's `Number(v)` reads it, when it is finite.
pub fn as_number(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if s.trim().is_empty() => Some(0.0),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None,
    }
    .filter(|n| n.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        assert_eq!(
            stringify(&json!([100.0, 0.5, -0.0, 1e21, 1e-7, 0.1 + 0.2])),
            "[100,0.5,0,1e+21,1e-7,0.30000000000000004]"
        );
        assert_eq!(stringify(&number(12.0)), "12");
        assert_eq!(
            stringify(&json!({"a": "\u{1}\"\\/\n"})),
            r#"{"a":"\u0001\"\\/\n"}"#
        );
    }

    #[test]
    fn halves_round_up() {
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(round1(0.25), 0.3);
    }
}
