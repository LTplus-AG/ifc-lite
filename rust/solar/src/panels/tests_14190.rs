// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #14190 follow-ups. The viewer's panels.test.ts mirrors each case.
use serde_json::{json, Value};

use super::layout;

fn rectangle(x: f64, y: f64, w: f64, h: f64) -> Vec<f64> {
    vec![x, y, x + w, y, x + w, y + h, x, y, x + w, y + h, x, y + h]
}

fn roof(width: f64, height: f64, ac: &[f64]) -> Value {
    json!({
        "key": "roof", "width": width, "height": height,
        "triangles": rectangle(0.0, 0.0, width, height),
        "nx": ac.len(), "ny": 1, "values": { "ac": ac }
    })
}

fn square(size: f64, count: u32) -> Value {
    json!({ "count": count, "width": size, "height": size, "watts": 430, "margin": 0.0, "gap": 0.0 })
}

fn placement(x: f64, y: f64, size: f64, energy: f64) -> Value {
    json!({ "key": "roof", "x": x, "y": y, "width": size, "height": size, "energy": energy })
}

#[test]
fn one_panel_on_an_oversized_uniform_roof_reaches_its_peak() {
    // 350 x 350 one-metre positions exceed the 100,000 candidate budget.
    let input = json!({ "faces": [roof(350.0, 350.0, &[100.0])], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement(0.0, 0.0, 1.0, 100.0)])
    );
    // With slack, the centred grid origin is probed first, as in the viewer.
    let input = json!({ "faces": [roof(350.5, 350.0, &[100.0])], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement(0.25, 0.0, 1.0, 100.0)])
    );
    // Smaller 250 x 250 uniform roof (exceeds budget only after diagonal offsets) also succeeds.
    let input = json!({ "faces": [roof(250.0, 250.0, &[100.0])], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement(0.0, 0.0, 1.0, 100.0)])
    );
    // Cumulative candidate overflow across roofs probes the second roof too, matching TS.
    let mut first = roof(150.0, 150.0, &[50.0, 100.0]);
    first["key"] = json!("first");
    let mut second = roof(200.0, 200.0, &[150.0]);
    second["key"] = json!("second");
    let input = json!({ "faces": [first, second], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([{ "key": "second", "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0, "energy": 150.0 }])
    );
    // Per-axis offset overflow: 40000 x 1 grid has 3 starts -> 120000 x offsets (> MAX_CANDIDATES).
    let input = json!({ "faces": [roof(40_000.5, 1.0, &[100.0])], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement(0.25, 0.0, 1.0, 100.0)])
    );
    // And along the Y axis too.
    let input = json!({ "faces": [roof(1.0, 40_000.5, &[100.0])], "spec": square(1.0, 1) });
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement(0.0, 0.25, 1.0, 100.0)])
    );
    // Non-square panel: portrait origin misses a cutout, rotated origin fits at peak.
    let mut notched = roof(500.0, 500.0, &[100.0]);
    let mut tris = rectangle(0.0, 0.0, 500.0, 1.5);
    tris.extend(rectangle(1.5, 1.5, 498.5, 498.5));
    notched["triangles"] = json!(tris);
    let rect_spec = json!({ "count": 1, "width": 1.0, "height": 2.0, "watts": 430, "margin": 0.0, "gap": 0.0 });
    assert_eq!(
        layout(&json!({ "faces": [notched], "spec": rect_spec })).unwrap(),
        json!([{ "key": "roof", "x": 0.0, "y": 0.0, "width": 2.0, "height": 1.0, "energy": 100.0 }])
    );
}

#[test]
fn oversized_roofs_without_a_peak_probe_keep_the_candidate_budget() {
    let budget = |face: Value, count| {
        let err = layout(&json!({ "faces": [face], "spec": square(1.0, count) })).unwrap_err();
        assert!(err.contains("candidate budget"), "{err}");
    };
    budget(roof(350.0, 350.0, &[100.0]), 2);
    // The origin lies in the weaker half.
    budget(roof(350.0, 350.0, &[50.0, 100.0]), 1);
    budget(roof(40_000.5, 1.0, &[50.0, 100.0]), 1);
    budget(roof(40_000.5, 1.0, &[100.0]), 2);
    // The origin is off the roof.
    let mut half = roof(350.0, 350.0, &[100.0]);
    half["triangles"] = json!(rectangle(175.0, 0.0, 175.0, 350.0));
    budget(half, 1);
}

#[test]
fn grid_validation_accepts_the_producers_rounded_column_count() {
    let check = |width: f64, nx: usize, step: f64| {
        let mut face = roof(width, 0.1, &vec![100.0; nx]);
        face["cellSize"] = json!(step);
        let fixed = [placement(0.0, 0.0, 0.1, 0.0)];
        layout(&json!({ "faces": [face], "spec": square(0.1, 1), "fixed": fixed }))
    };
    // 0.30000000000000004 / 0.1 rounds up to 3.0000000000000004, so nx = 4.
    let width = 0.1 + 0.2;
    assert_eq!((width / 0.1_f64).ceil(), 4.0);
    let energy = check(width, 4, 0.1).unwrap()[0]["energy"].as_f64().unwrap();
    assert!((energy - 100.0).abs() < 1e-9);
    assert!(check(width, 3, 0.1).unwrap_err().contains("Invalid grid"));
    assert!(check(0.3, 3, 0.1).is_ok());
    // A column past the face, or one short of it, stays invalid.
    assert!(check(1.0, 2, 1.0).unwrap_err().contains("Invalid grid"));
    assert!(check(1.5, 1, 1.0).unwrap_err().contains("Invalid grid"));
}

#[test]
fn an_overflowing_setback_area_never_fits_an_empty_face() {
    let mut face = roof(3e155, 3e155, &[100.0]);
    face["triangles"] = json!([]);
    let mut spec = square(1e141, 1);
    spec["margin"] = json!(1e155);
    let mut input =
        json!({ "faces": [face], "spec": spec, "fixed": [placement(1e155, 1e155, 1e141, 0.0)] });
    assert!(layout(&input).unwrap_err().contains("footprint"));
    input.as_object_mut().unwrap().remove("fixed");
    assert!(layout(&input).unwrap_err().contains("candidate budget"));
}
