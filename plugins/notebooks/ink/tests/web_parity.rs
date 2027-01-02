//! The library against what the web page editor's own code answered for generated
//! strokes, fences and merges, recorded in `web-parity.json` and
//! `../parity/web-rules.json` before that code was removed (#152).

use jm_ink::brush::brush_color;
use jm_ink::fence::write_ink_fence;
use jm_ink::json::stringify;
use jm_ink::merge::{merge_page_ink, merge_strokes, OnConflict, StrokeMergeInput};
use jm_ink::outline::pressure_discs;
use jm_ink::stroke::{
    constrain_shape, distance_to_element, element_bounds, element_lines, finish_stroke,
    lasso_takes, moved, new_shape, placed_points, steady_pressure, thin, width, with_tombstones,
    Ink, Point, Shape,
};
use serde_json::Value;

fn cases() -> Value {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/web-parity.json"
    ))
    .unwrap();
    serde_json::from_str(&text).unwrap()
}

fn points(v: &Value) -> Vec<Point> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|p| {
            let p = p.as_array().unwrap();
            Point {
                x: p[0].as_f64().unwrap(),
                y: p[1].as_f64().unwrap(),
                p: p.get(2).and_then(Value::as_f64),
            }
        })
        .collect()
}

fn same(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.abs().max(1.0)
}

fn same_points(ours: &[Point], web: &Value, what: &str) {
    let web = points(web);
    assert_eq!(ours.len(), web.len(), "{what}: point count");
    for (o, w) in ours.iter().zip(&web) {
        assert!(same(o.x, w.x) && same(o.y, w.y), "{what}: {o:?} vs {w:?}");
        match (o.p, w.p) {
            (Some(a), Some(b)) => assert!(same(a, b), "{what}: pressure {a} vs {b}"),
            (None, None) => {}
            _ => panic!("{what}: pressure kept on one side only: {o:?} vs {w:?}"),
        }
    }
}

#[test]
fn geometry_matches_the_web() {
    let all = cases();
    for (i, c) in all["geometry"].as_array().unwrap().iter().enumerate() {
        let s = &c["stroke"];
        let what = format!("geometry {i}");
        same_points(&placed_points(s), &c["placed"], &what);
        let lines = element_lines(s);
        let web_lines = c["lines"].as_array().unwrap();
        assert_eq!(lines.len(), web_lines.len(), "{what}: lines");
        for (l, w) in lines.iter().zip(web_lines) {
            same_points(
                &l.iter().map(|p| Point::new(p.x, p.y)).collect::<Vec<_>>(),
                &Value::Array(
                    w.as_array()
                        .unwrap()
                        .iter()
                        .map(|p| Value::Array(p.as_array().unwrap()[..2].to_vec()))
                        .collect(),
                ),
                &what,
            );
        }
        match (element_bounds(s), c["bounds"].as_object()) {
            (Some(b), Some(w)) => assert!(
                same(b.left, w["left"].as_f64().unwrap())
                    && same(b.top, w["top"].as_f64().unwrap())
                    && same(b.right, w["right"].as_f64().unwrap())
                    && same(b.bottom, w["bottom"].as_f64().unwrap()),
                "{what}: bounds"
            ),
            (None, None) => {}
            other => panic!("{what}: bounds {other:?}"),
        }
        let probe = (
            c["probe"][0].as_f64().unwrap(),
            c["probe"][1].as_f64().unwrap(),
        );
        let d = distance_to_element(s, probe);
        match c["distance"].as_f64() {
            Some(w) => assert!(same(d, w), "{what}: distance {d} vs {w}"),
            None => assert!(d.is_infinite(), "{what}: distance"),
        }
        let lasso: Vec<(f64, f64)> = c["lasso"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p[0].as_f64().unwrap(), p[1].as_f64().unwrap()))
            .collect();
        assert_eq!(
            lasso_takes(s, &lasso),
            c["lassoTakes"].as_bool().unwrap(),
            "{what}: lasso"
        );
        let discs = pressure_discs(&placed_points(s), width(s));
        let web_discs = c["discs"].as_array().unwrap();
        assert_eq!(discs.len(), web_discs.len(), "{what}: discs");
        for (d, w) in discs.iter().zip(web_discs) {
            let w: Vec<f64> = w
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_f64().unwrap())
                .collect();
            assert!(
                (d.x - w[0]).abs() < 1e-6 && (d.y - w[1]).abs() < 1e-6 && (d.r - w[2]).abs() < 1e-9,
                "{what}: disc {d:?} vs {w:?}"
            );
        }
    }
}

#[test]
fn thinning_and_new_strokes_match_the_web() {
    let all = cases();
    for (i, c) in all["thinning"].as_array().unwrap().iter().enumerate() {
        let what = format!("thinning {i}");
        let input = &c["input"];
        let pts = points(&input["points"]);
        let tolerance = c["tolerance"].as_f64().unwrap();
        same_points(&thin(&pts, tolerance), &c["thinned"], &what);
        same_points(&steady_pressure(&pts), &c["steady"], &what);
        let ink = Ink {
            color: input["color"].as_str().unwrap().into(),
            text_tone: input.get("tone").is_some(),
            width: input["width"].as_f64().unwrap(),
            highlighter: input.get("tool").is_some(),
            recording: None,
        };
        let mut ours = finish_stroke(&ink, &pts, tolerance).unwrap();
        ours.as_object_mut().unwrap().shift_remove("id");
        assert_eq!(stringify(&ours), stringify(&c["finished"]), "{what}");
    }
}

#[test]
fn shapes_numbers_colours_and_tombstones_match_the_web() {
    let all = cases();
    for c in all["shapes"].as_array().unwrap() {
        let shape = Shape::from_name(c["shape"].as_str().unwrap()).unwrap();
        let p = |v: &Value| (v[0].as_f64().unwrap(), v[1].as_f64().unwrap());
        let (x, y) = constrain_shape(shape, p(&c["from"]), p(&c["to"]));
        let (wx, wy) = p(&c["constrained"]);
        assert!(same(x, wx) && same(y, wy), "{c}");
    }
    for c in all["numbers"].as_array().unwrap() {
        assert_eq!(stringify(&c["n"]), c["text"].as_str().unwrap());
    }
    for c in all["colours"].as_array().unwrap() {
        if let Some(out) = c["out"].as_str() {
            assert_eq!(
                brush_color(
                    c["color"].as_str().unwrap(),
                    c["opacity"].as_u64().unwrap() as u8
                ),
                out,
                "{c}"
            );
        }
    }
    for c in all["tombstones"].as_array().unwrap() {
        let list: Vec<String> = serde_json::from_value(c["list"].clone()).unwrap();
        let ids: Vec<String> = serde_json::from_value(c["ids"].clone()).unwrap();
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        assert_eq!(Value::from(with_tombstones(&list, &ids)), c["out"]);
    }
}

#[test]
fn fences_are_written_byte_for_byte() {
    for c in cases()["fenceData"].as_array().unwrap() {
        assert_eq!(
            write_ink_fence(c["data"].as_object().unwrap()),
            c["json"].as_str().unwrap()
        );
    }
}

#[test]
fn merges_match_the_web_and_the_server() {
    let all = cases();
    let (mut merged, mut refused) = (0, 0);
    for (i, c) in all["merges"].as_array().unwrap().iter().enumerate() {
        let ours = merge_page_ink(
            c["base"].as_str(),
            c["mine"].as_str().unwrap(),
            c["theirs"].as_str().unwrap(),
        );
        let web = &c["page"];
        if web["ok"].as_bool().unwrap() {
            merged += 1;
            assert_eq!(
                ours.as_ref().map(String::as_str).map_err(String::as_str),
                Ok(web["markdown"].as_str().unwrap()),
                "merge {i}"
            );
        } else {
            refused += 1;
            assert_eq!(
                ours.as_ref().map(String::as_str).map_err(String::as_str),
                Err(web["reason"].as_str().unwrap()),
                "merge {i}"
            );
        }

        let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
        let strokes = |page: &str| {
            jm_ink::fence::find_ink_fence(page)
                .and_then(|f| f.data.get("strokes").cloned())
                .map(|v| list(&v))
                .unwrap_or_default()
        };
        let deleted = |page: &str| {
            jm_ink::stroke::read_tombstones(
                jm_ink::fence::find_ink_fence(page)
                    .and_then(|f| f.data.get("deleted").cloned())
                    .as_ref(),
            )
        };
        let (mine, theirs) = (c["mine"].as_str().unwrap(), c["theirs"].as_str().unwrap());
        let base = c["base"].as_str().map(strokes);
        let result = merge_strokes(&StrokeMergeInput {
            base: base.as_deref(),
            mine: &strokes(mine),
            theirs: &strokes(theirs),
            mine_deleted: &deleted(mine),
            theirs_deleted: &deleted(theirs),
            on_conflict: if c["onConflict"] == "mine" {
                OnConflict::Mine
            } else {
                OnConflict::Fail
            },
        });
        let web = &c["strokes"];
        match result {
            Ok(m) => {
                assert!(web["ok"].as_bool().unwrap(), "strokes {i}: {web}");
                assert_eq!(Value::Array(m.strokes), web["strokes"], "strokes {i}");
                assert_eq!(Value::from(m.deleted), web["deleted"], "strokes {i}");
            }
            Err(reason) => assert_eq!(Some(reason.as_str()), web["reason"].as_str(), "strokes {i}"),
        }
    }
    assert!(
        merged > 20 && refused > 20,
        "the cases cover both: {merged} merged, {refused} refused"
    );
}

/// The cases of `web-rules.json` under `name`, one a line. Half a surrogate pair, which
/// some odd strokes hold, is not JSON to Rust: the web never hands those fields over.
fn rules(name: &str) -> Vec<Value> {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/parity/web-rules.json"
    ))
    .unwrap();
    text.lines()
        .skip_while(|l| *l != format!("\"{name}\": ["))
        .skip(1)
        .take_while(|l| !l.starts_with(']'))
        .filter(|l| !l.contains("\\ud800"))
        .map(|l| serde_json::from_str(l.trim_end_matches(',')).unwrap())
        .collect()
}

fn without_id(mut v: Value) -> Value {
    v["id"] = "".into();
    v
}

#[test]
fn moves_and_new_shapes_match_the_web() {
    let elements = rules("elements");
    assert!(elements.len() > 200);
    // Keys a box holds past its four are kept here; the web's move writes only the four.
    for (i, c) in elements
        .iter()
        .enumerate()
        .filter(|(_, c)| c["stroke"]["box"].get("note").is_none())
    {
        let ours = moved(
            &c["stroke"],
            c["by"][0].as_f64().unwrap(),
            c["by"][1].as_f64().unwrap(),
        );
        let ours = if c["moved"]["id"] == "" {
            without_id(ours)
        } else {
            ours
        };
        assert_eq!(stringify(&ours), stringify(&c["moved"]), "moved {i}");
    }
    let ink = Ink {
        color: String::new(),
        text_tone: false,
        width: 2.0,
        highlighter: false,
        recording: None,
    };
    for c in rules("shapes") {
        let p = |v: &Value| (v[0].as_f64().unwrap(), v[1].as_f64().unwrap());
        let ours = without_id(new_shape(
            Shape::from_name(c["shape"].as_str().unwrap()).unwrap(),
            p(&c["from"]),
            p(&c["to"]),
            &ink,
        ));
        for key in ["kind", "shape", "box", "points"] {
            assert_eq!(
                stringify(&ours[key]),
                stringify(&c["made"][key]),
                "{key} of {c}"
            );
        }
    }
}
