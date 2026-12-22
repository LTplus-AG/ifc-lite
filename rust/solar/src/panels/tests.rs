// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde_json::{json, Value};

use super::layout;

fn rectangle(x: f64, y: f64, w: f64, h: f64) -> [f64; 12] {
    [x, y, x + w, y, x + w, y + h, x, y, x + w, y + h, x, y + h]
}

fn roof(key: &str, width: f64, height: f64, ac: &[f64]) -> Value {
    json!({
        "key": key, "width": width, "height": height,
        "triangles": rectangle(0.0, 0.0, width, height),
        "nx": ac.len(), "ny": 1, "values": { "ac": ac }
    })
}

fn spec() -> Value {
    json!({ "count": 2, "width": 2.0, "height": 1.0, "watts": 430, "margin": 0.0, "gap": 0.0 })
}

fn placement(key: &str, x: f64, y: f64, width: f64, height: f64, energy: f64) -> Value {
    json!({ "key": key, "x": x, "y": y, "width": width, "height": height, "energy": energy })
}

// Cases mirror the viewer's panel layout tests.
#[test]
fn fixed_footprint_clips_against_holes_and_checks_setbacks() {
    let mut face = roof("roof", 4.0, 2.0, &[100.0]);
    face["triangles"] = json!([
        rectangle(0.0, 0.0, 4.0, 0.8),
        rectangle(0.0, 1.2, 4.0, 0.8),
        rectangle(0.0, 0.8, 1.9, 0.4),
        rectangle(2.1, 0.8, 1.9, 0.4),
    ]
    .concat());
    let mut input = json!({
        "faces": [face], "spec": spec(),
        "fixed": [placement("roof", 1.0, 0.5, 2.0, 1.0, 100.0)]
    });
    assert!(layout(&input).unwrap_err().contains("footprint"));

    input["spec"]["width"] = json!(1.0);
    input["spec"]["height"] = json!(0.8);
    input["fixed"] = json!([placement("roof", 0.85, 0.6, 1.0, 0.8, -1.0)]);
    let energy = layout(&input).unwrap()[0]["energy"].as_f64().unwrap();
    assert!((energy - 100.0).abs() < 1e-12);
    input["spec"]["margin"] = json!(0.1);
    assert!(layout(&input).unwrap_err().contains("footprint"));
}

#[test]
fn fixed_layout_rescores_clipped_final_cells_at_the_requested_rating() {
    let mut face = roof("roof", 1.5, 1.0, &[100.0, 400.0]);
    face["cellSize"] = json!(1.0);
    let mut input = json!({
        "faces": [face], "spec": spec(), "excluded": ["roof"],
        "fixed": [placement("roof", 0.5, 0.0, 1.0, 1.0, -1.0)]
    });
    input["spec"]["width"] = json!(1.0);
    input["spec"]["watts"] = json!(860.0);
    assert_eq!(
        layout(&input).unwrap(),
        json!([placement("roof", 0.5, 0.0, 1.0, 1.0, 500.0)])
    );
    input["fixed"] = json!([]);
    assert_eq!(layout(&input).unwrap(), json!([]));
}

#[test]
fn rotation_exclusion_pin_order_and_spacing_match_the_viewer() {
    let mut input = json!({
        "faces": [roof("excluded", 10.0, 10.0, &[1000.0]), roof("narrow", 1.2, 4.4, &[100.0])],
        "excluded": ["excluded"], "spec": spec(),
        "pinned": [placement("narrow", 0.1, 0.1, 1.0, 2.0, -1.0)]
    });
    input["spec"]["gap"] = json!(0.2);
    input["spec"]["margin"] = json!(0.1);
    let result = layout(&input).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 2);
    assert_eq!(result[0], placement("narrow", 0.1, 0.1, 1.0, 2.0, 100.0));
    assert!((result[1]["y"].as_f64().unwrap() - 2.3).abs() < 1e-12);
    let mut second = result[1].clone();
    second["y"] = result[0]["y"].clone();
    assert_eq!(second, result[0]);

    input["fixed"] = result.clone();
    assert_eq!(layout(&input).unwrap(), result);
    input["fixed"][1]["y"] = json!(2.2);
    assert!(layout(&input).unwrap_err().contains("gap"));
    input.as_object_mut().unwrap().remove("fixed");
    input["excluded"] = json!(["narrow"]);
    assert!(layout(&input).unwrap_err().contains("unavailable"));
}

#[test]
fn missing_ac_is_skipped_and_candidate_generation_is_bounded() {
    let mut missing = roof("missing", 4.0, 2.0, &[100.0]);
    missing["values"] = json!({});
    let mut input = json!({ "faces": [missing], "spec": spec() });
    assert_eq!(layout(&input).unwrap(), json!([]));
    input["fixed"] = json!([placement("missing", 0.0, 0.0, 2.0, 1.0, 0.0)]);
    assert!(layout(&input).unwrap_err().contains("no usable AC data"));
    input.as_object_mut().unwrap().remove("fixed");
    input["faces"] = json!([roof("huge", 10000.0, 10000.0, &[20.0])]);
    assert!(layout(&input).unwrap_err().contains("candidate budget"));
}

#[test]
fn invalid_cell_spacing_is_rejected_before_scoring_13852() {
    for step in [0.0, -1.0, 0.5, 3.0] {
        let mut face = roof("r", 2.0, 1.0, &[100.0, 100.0]);
        face["cellSize"] = json!(step);
        let mut input = json!({"faces":[face],"spec":spec()});
        assert!(layout(&input).is_err());
        input["fixed"] = json!([placement("r", 0.0, 0.0, 2.0, 1.0, 0.0)]);
        assert!(layout(&input).is_err());
    }
}

// #13852: zero-slack bounding boxes still contain off-grid placements.
#[test]
fn offsets_follow_valid_cells_and_footprint_edges() {
    let mut face = roof("r", 4., 1., &[100.; 4]);
    face["values"]["ac"] = json!([null, 100, 100, null]);
    let solve = |f: &Value| layout(&json!({"faces":[f], "spec":spec()})).unwrap();
    assert_eq!(solve(&face)[0]["x"], 1.);
    face["values"]["ac"] = json!([100, 100, 100, 100]);
    face["triangles"] = json!([
        rectangle(0., 0., 0.5, 0.5),
        rectangle(0.5, 0., 2., 1.),
        rectangle(2.5, 0., 1.5, 0.5)
    ]
    .concat());
    assert_eq!(solve(&face)[0]["x"], 0.5);
}

#[test]
fn fills_spaces_between_offset_pins() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(5);
    let pins = [0.5, 2.5, 4.5].map(|x| placement("r", x, 0., 1., 1., 100.));
    let result =
        layout(&json!({"faces":[roof("r",6.,1.,&[100.])],"spec":settings,"pinned":pins})).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 5);
    assert_eq!(result[3]["x"], 1.5);
    assert_eq!(result[4]["x"], 3.5);
}

#[test]
fn full_height_rectangle_between_triangular_wings() {
    // #13852
    let mut face = roof("r", 4., 1., &[100.; 4]);
    face["triangles"] = json!([
        rectangle(1., 0., 2., 1.).to_vec(),
        vec![0., 0.5, 1., 0., 1., 1., 3., 0., 4., 0.5, 3., 1.]
    ]
    .concat());
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    assert_eq!(result[0]["x"], 1.);
}

#[test]
fn optimises_across_finite_energy_transitions_13852() {
    let mut settings = spec();
    settings["width"] = json!(1.);
    settings["count"] = json!(1);
    let face = roof("r", 3., 1., &[0., 100., 100., 0., 0., 0.]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(result[0]["x"], 0.5);
    assert_eq!(result[0]["energy"], 100.);
}

#[test]
fn interior_peak_does_not_strand_two_panels_13852() {
    let face = roof("r", 4., 1., &[0., 100., 100., 0.]);
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 2);
}

#[test]
fn packs_from_off_grid_roof_edges_13852() {
    let mut face = roof("r", 7., 1., &[100.; 7]);
    face["triangles"] = json!([
        rectangle(0.1, 0., 6., 1.),
        rectangle(0., 0., 0.1, 0.5),
        rectangle(6.1, 0., 0.9, 0.5)
    ]
    .concat());
    let mut settings = spec();
    settings["count"] = json!(3);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    let mut xs: Vec<_> = result
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["x"].as_f64().unwrap())
        .collect();
    xs.sort_by(f64::total_cmp);
    assert_eq!(xs.len(), 3);
    for (x, expected) in xs.iter().zip([0.1, 2.1, 4.1]) {
        assert!((x - expected).abs() < 1e-10);
    }
}

#[test]
fn packs_two_modules_on_the_high_yield_plateau_13852() {
    let face = roof("r", 6., 1., &[0., 100., 100., 100., 100., 0.]);
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    let panels = result.as_array().unwrap();
    assert_eq!(panels.len(), 2);
    assert_eq!(
        panels
            .iter()
            .map(|p| p["energy"].as_f64().unwrap())
            .sum::<f64>(),
        200.
    );
}

#[test]
fn compare_full_packing_orders_13852() {
    let faces = [
        roof("a", 4., 1., &[50., 100., 100., 0.]),
        roof("b", 2., 1., &[10.]),
    ];
    let result = layout(&json!({"faces":faces,"spec":spec()})).unwrap();
    assert_eq!(
        result
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["energy"].as_f64().unwrap())
            .sum::<f64>(),
        125.
    );
}

#[test]
fn rounded_cell_contact_13852() {
    let mut face = roof("a", 0.6, 1., &[100., 0.]);
    face["values"]["ac"][1] = Value::Null;
    face["cellSize"] = json!(0.3);
    face["height"] = json!(0.3);
    let mut settings = spec();
    settings["width"] = json!(0.2);
    settings["height"] = json!(0.3);
    let panel = placement("a", 0.1, 0., 0.2, 0.3, 0.);
    let result = layout(&json!({"faces":[face],"spec":settings,"fixed":[panel]})).unwrap();
    assert!((result[0]["energy"].as_f64().unwrap() - 100.).abs() < 1e-10);
}

#[test]
fn fills_strides_between_ac_boundaries_13852() {
    let mut face = roof("r", 5.6, 1.2, &[0.; 28]);
    face["cellSize"] = json!(0.2);
    face["ny"] = json!(6);
    face["values"]["ac"] = json!((0..168)
        .map(|i| (5..23).contains(&(i % 28)).then_some(100.))
        .collect::<Vec<_>>());
    let settings = json!({"width":1.2,"height":1.2,"count":3,"watts":430,"margin":0,"gap":0});
    let modules = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(modules.as_array().unwrap().len(), 3);
    assert!(modules
        .as_array()
        .unwrap()
        .iter()
        .any(|m| (m["x"].as_f64().unwrap() - 2.2).abs() < 1e-9));
}

#[test]
fn narrow_triangular_roofs_allow_off_grid_placements_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(1);
    for apex in [6., 9.] {
        let mut face = roof("r", 12., 1.1, &[100.; 12]);
        face["triangles"] = json!([0., 0., 12., 0., apex, 1.1]);
        let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
        assert_eq!(result.as_array().unwrap().len(), 1);
        let x = result[0]["x"].as_f64().unwrap();
        // Both upper corners must fit between the slopes at y = 1.
        assert!(x >= apex / 1.1 - 1e-9 && x + 1. <= 12. - (12. - apex) / 1.1 + 1e-9);
    }
}

#[test]
fn two_shoulders_outscore_the_centre_peak_13852() {
    let face = roof("r", 6., 1., &[0., 60., 100., 100., 60., 0.]);
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    let panels = result.as_array().unwrap();
    assert_eq!(panels.iter().map(|p| p["energy"].as_f64().unwrap()).sum::<f64>(), 160.);
    assert_eq!(panels.len(), 2);
    for x in [1., 3.] {
        assert!(panels.iter().any(|p| p["x"] == x));
    }
}

#[test]
fn peak_search_respects_pinned_centre_13852() {
    let face = roof("r", 6., 1., &[0., 60., 100., 100., 60., 0.]);
    let pin = placement("r", 2., 0., 2., 1., 0.);
    let result = layout(&json!({"faces":[face],"spec":spec(),"pinned":[pin]})).unwrap();
    let panels = result.as_array().unwrap();
    assert_eq!(panels.len(), 2);
    assert_eq!(panels[0]["x"], 2.);
    assert_eq!(panels[1]["energy"], 30.);
}

#[test]
fn broad_roof_peak_13852() {
    let mut ac = [0.; 200];
    ac[80..84].copy_from_slice(&[60., 100., 100., 60.]);
    let face = roof("r", 200., 1., &ac);
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    assert_eq!(result.as_array().unwrap().iter().map(|p| p["energy"].as_f64().unwrap()).sum::<f64>(), 160.);
}

#[test]
fn pack_from_slope_intercepts_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(3);
    let mut face = roof("r", 36., 1.1, &[100.; 36]);
    face["triangles"] = json!([0.,0.,36.,0.,18.,1.1]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 3);
}

#[test]
fn dense_central_peak_does_not_hide_the_best_pair_13852() {
    let mut ac = vec![0.; 600];
    ac[100..500].fill(60.);
    for pair in ac[200..400].chunks_exact_mut(2) {
        pair.copy_from_slice(&[100., 100.01]);
    }
    let face = roof("r", 6., 1., &ac);
    let result = layout(&json!({"faces":[face],"spec":spec()})).unwrap();
    let energy = result.as_array().unwrap().iter().map(|p| p["energy"].as_f64().unwrap()).sum::<f64>();
    assert!((energy - 160.005).abs() < 1e-8, "{energy}");

    let mut settings = spec();
    settings["count"] = json!(3);
    let pin = placement("other", 0., 0., 2., 1., 0.);
    let result = layout(&json!({"faces":[face,roof("other",2.,1.,&[0.])],
        "spec":settings,"pinned":[pin]})).unwrap();
    let rows = result.as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["key"], "other");
    let energy = rows.iter().map(|p| p["energy"].as_f64().unwrap()).sum::<f64>();
    assert!((energy - 160.005).abs() < 1e-8, "{energy}");

    let result = layout(&json!({"faces":[face,roof("other",2.,1.,&[10.])],
        "spec":settings})).unwrap();
    let rows = result.as_array().unwrap();
    assert_eq!(rows.len(), 3);
    let energy = rows.iter().map(|p| p["energy"].as_f64().unwrap()).sum::<f64>();
    assert!((energy - 170.005).abs() < 1e-8, "{energy}");
}

#[test]
fn pack_from_finite_ac_transition_13852() {
    let mut ac = [0.; 20];
    ac[3..15].fill(100.);
    let face = roof("r", 10., 1., &ac);
    let mut request = spec();
    request["count"] = json!(3);
    let rows = layout(&json!({"faces":[face],"spec":request})).unwrap();
    let energy: f64 = rows.as_array().unwrap().iter().map(|p| p["energy"].as_f64().unwrap()).sum();
    assert!((energy - 300.).abs() < 1e-8, "{energy}");
}

#[test]
fn centred_panel_touches_all_four_diamond_edges_13852() {
    let mut settings = spec();
    settings["height"] = json!(2);
    settings["count"] = json!(1);
    let mut face = roof("r", 4., 4., &[100.]);
    face["triangles"] = json!([0.,2.,2.,0.,4.,2., 0.,2.,4.,2.,2.,4.]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 1);
    assert_eq!(result[0]["x"], 1.);
    assert_eq!(result[0]["y"], 1.);
}

#[test]
fn inscribed_square_on_skew_parallelogram_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(1);
    let mut face = roof("r", 7./3., 5./3., &[100.]);
    face["triangles"] = json!([0.,1.,1.,0.,7./3.,2./3., 0.,1.,7./3.,2./3.,4./3.,5./3.]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(result.as_array().unwrap().len(), 1);
    assert!((result[0]["x"].as_f64().unwrap() - 2./3.).abs() < 1e-9);
    assert!((result[0]["y"].as_f64().unwrap() - 1./3.).abs() < 1e-9);
}

#[test]
fn simultaneous_slope_contacts_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(1);
    let mut face = roof("r",59./35.,64./35.,&[100.]);
    face["triangles"] = json!([38./35.,0.,59./35.,6./5.,3./7.,64./35.,
        38./35.,0.,3./7.,64./35.,0.,19./35.]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert_eq!(result.as_array().unwrap().len(),1);
    assert!((result[0]["x"].as_f64().unwrap()-2./7.).abs()<1e-9);
    assert!((result[0]["y"].as_f64().unwrap()-2./5.).abs()<1e-9);
}

#[test]
fn slope_contacts_compete_with_lower_yield_grid_fits_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(1);
    let mut face = roof("r",3.,64./35.,&[100.,100.,1.]);
    let mut triangles = vec![38./35.,0.,59./35.,6./5.,3./7.,64./35.,
        38./35.,0.,3./7.,64./35.,0.,19./35.];
    triangles.extend(rectangle(2.,0.,1.,1.));
    face["triangles"] = json!(triangles);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    assert!((result[0]["energy"].as_f64().unwrap()-100.).abs()<1e-8);
}

#[test]
fn dense_strip_contacts_stay_within_budget_13852() {
    let mut settings = spec();
    settings["width"] = json!(1);
    settings["count"] = json!(1);
    for transpose in [false, true] {
        let mut face = roof("strips", 2., 50., &[100.]);
        let mut triangles = Vec::new();
        for i in 0..500 {
            triangles.extend(rectangle(0., i as f64 / 10., 2., 0.1));
        }
        if transpose {
            face["width"] = json!(50);
            face["height"] = json!(2);
            for point in triangles.chunks_exact_mut(2) {
                point.swap(0, 1);
            }
        }
        // Exercise the contact search independently of the single-panel bound.
        let mut work = super::WorkBudget(10_000_000);
        face["triangles"] = json!(triangles);
        let surface = serde_json::from_value(face.clone()).unwrap();
        let candidate = super::CandidateFace::new(&surface, &mut work).unwrap();
        let panel = serde_json::from_value(settings.clone()).unwrap();
        super::contact::contacts(&candidate, 1., 1., &panel, &mut work).unwrap();
        let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
        assert_eq!(result.as_array().unwrap().len(), 1);
        assert!((result[0]["energy"].as_f64().unwrap() - 100.).abs() < 1e-8);
    }
}

#[test]
fn ambiguous_face_keys_are_rejected_before_layout_13852() {
    let large = roof("roof", 4., 1., &[100.]);
    let small = roof("roof", 1., 1., &[50.]);
    let mut input = json!({"faces": [large, small], "spec": spec()});
    assert!(layout(&input).unwrap_err().contains("Duplicate solar panel face key: roof"));

    input["faces"].as_array_mut().unwrap().reverse();
    input["fixed"] = json!([placement("roof", 0., 0., 2., 1., 0.)]);
    assert!(layout(&input).unwrap_err().contains("Duplicate solar panel face key: roof"));
}

#[test]
fn interior_peak_on_a_sloping_edge_13852() {
    let mut settings = spec();
    settings["count"] = json!(1);
    settings["width"] = json!(1);
    let mut ac = [0.; 20];
    ac[7..10].fill(100.);
    let mut face = roof("r", 5., 5., &ac);
    face["nx"] = json!(5);
    face["ny"] = json!(4);
    face["triangles"] = json!([0., 0., 5., 0., 0., 5.]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    // On x + y = 3 the illuminated area is (x - 1)(2.75 - x).
    assert!((result[0]["energy"].as_f64().unwrap() - 76.5625).abs() < 1e-8);
}

#[test]
fn sloping_edge_peak_between_half_metre_cells_13852() {
    let mut settings = spec();
    settings["count"] = json!(1);
    settings["width"] = json!(1);
    let mut ac = [0.; 49];
    for row in [2, 3] {
        ac[row * 7 + 2..row * 7 + 4].fill(100.);
    }
    let mut face = roof("r", 3.5, 3.5, &ac);
    face["nx"] = json!(7);
    face["ny"] = json!(7);
    face["triangles"] = json!([0., 0., 3.5, 0., 0., 3.5]);
    let result = layout(&json!({"faces":[face],"spec":settings})).unwrap();
    // At (0.75, 0.75) the illuminated area is 0.75 squared.
    assert!((result[0]["energy"].as_f64().unwrap() - 56.25).abs() < 1e-8);
}
