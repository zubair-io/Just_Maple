use super::*;
use crate::json::stringify;
use serde_json::json;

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
fn a_new_stroke_is_boxed_thinned_and_keyed_as_the_web_keys_it() {
    let samples: Vec<Point> = (0..50)
        .map(|i| Point::new(100.0 + f64::from(i), 200.0))
        .collect();
    let s = new_stroke(&pen(), &samples).unwrap();
    let text = stringify(&s);
    let after_id = &text[text.find(",\"color\"").unwrap()..];
    assert_eq!(
        after_id,
        r##","color":"#222222","tone":"text","width":1.5,"space":"canvas","box":{"x":100,"y":200,"w":49,"h":0},"points":[[0,0],[49,0]],"pressure":"simulated"}"##
    );
    assert_eq!(own_id(&s).unwrap().len(), 10);
}

#[test]
fn pressure_is_steadied_and_its_swell_survives_thinning() {
    let samples: Vec<Point> = (0..21)
        .map(|i| Point::pressed(f64::from(i), 0.0, if i == 10 { 0.9 } else { 0.3 }))
        .collect();
    let s = new_stroke(&pen(), &samples).unwrap();
    let pts = stored_points(&s);
    assert!(pts.iter().any(|p| p.p == Some(0.9)), "{pts:?}");
    assert!(s.get("pressure").is_none());
}

#[test]
fn a_turn_is_placed_about_the_box_centre() {
    let turned = json!({"space":"canvas","box":{"x":0,"y":0,"w":10,"h":0},"xf":{"r":90},"points":[[0,0],[10,0]]});
    let p = placed_points(&turned);
    assert!((p[0].x - 5.0).abs() < 1e-9 && (p[0].y + 5.0).abs() < 1e-9);
}

#[test]
fn moving_changes_only_the_box() {
    let s =
        json!({"id":"a","space":"canvas","box":{"x":1,"y":2,"w":3,"h":4},"points":[[0,0],[3,4]]});
    assert_eq!(
        stringify(&moved(&s, 10.0, 0.5)),
        r#"{"id":"a","space":"canvas","box":{"x":11,"y":2.5,"w":3,"h":4},"points":[[0,0],[3,4]]}"#
    );
}
