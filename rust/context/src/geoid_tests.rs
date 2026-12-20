// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use serde_json::Value;

fn craft_raw_ifcg(header: &GeoidGridHeader, values: &[f32]) -> Vec<u8> {
    let json = serde_json::to_vec(header).unwrap();
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    for &v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[test]
fn binary_geoid_grid_roundtrips_interpolates_and_refuses_nodata_or_tamper() {
    let header = GeoidGridHeader {
        grid_id: "chgeo2004-test".into(),
        source_vertical_crs: "EPSG:3855".into(),
        target_vertical_crs: "EPSG:5728".into(),
        bounds: [7.0, 46.0, 9.0, 48.0],
        cols: 3,
        rows: 3,
        nodata: -9999.0,
        accuracy_metres: 0.02,
        attribution: "Synthetic geoid test grid".into(),
    };
    // Row 0 (lat=46): 1.0, 2.0, 3.0; Row 1 (lat=47): 2.0, 3.0, 4.0; Row 2 (lat=48): 3.0, 4.0, nodata
    let values = vec![1.0, 2.0, 3.0, 2.0, 3.0, 4.0, 3.0, 4.0, -9999.0];
    let (bytes, sha) = encode_geoid_grid(&header, &values).unwrap();
    // #14197: the TypeScript reader carries this exact IFCG v1 fixture.
    assert_eq!(sha, "8be742c1b2f115ce82e50f27a80e916309f3443d721515914f18a580d867c226");
    let grid = decode_geoid_grid(&bytes, Some(&sha)).unwrap();

    // Centre of lower-left cell (lon=7.5, lat=46.5): average of 1, 2, 2, 3 = 2.0
    assert!((grid.evaluate(7.5, 46.5).unwrap() - 2.0).abs() < 1e-6);
    // Upper-right cell touches nodata -> must refuse (None), never interpolate!
    assert!(grid.evaluate(8.5, 47.5).is_none());
    // Outside bounds -> None
    assert!(grid.evaluate(6.5, 46.5).is_none());
    // Wrong SHA-256 pin -> refused
    assert!(decode_geoid_grid(&bytes, Some(&"0".repeat(64))).is_err());

    // Verify flat JSON evaluation payload shape matches TS GeoidGridEvaluationResult.
    let json_str = evaluate_geoid_grid_points_json(&bytes, Some(&sha), "[[7.5, 46.5], [8.5, 47.5]]").unwrap();
    let doc: Value = serde_json::from_str(&json_str).unwrap();
    assert_eq!(doc["grid_id"], "chgeo2004-test");
    assert_eq!(doc["source_vertical_crs"], "EPSG:3855");
    assert_eq!(doc["target_vertical_crs"], "EPSG:5728");
    assert!((doc["accuracy_metres"].as_f64().unwrap() - 0.02).abs() < 1e-12);
    assert_eq!(doc["sha256"], sha);
    assert!((doc["shifts"][0].as_f64().unwrap() - 2.0).abs() < 1e-6);
    assert!(doc["shifts"][1].is_null());
}

#[test]
fn decode_geoid_grid_rejects_degenerate_bounds_and_negative_accuracy() {
    let base = GeoidGridHeader {
        grid_id: "bad-grid".into(),
        source_vertical_crs: "EPSG:3855".into(),
        target_vertical_crs: "EPSG:5728".into(),
        bounds: [7.0, 46.0, 7.0, 48.0], // w == e -> would cause 0/0 NaN in evaluate!
        cols: 2,
        rows: 2,
        nodata: -9999.0,
        accuracy_metres: 0.01,
        attribution: "bad".into(),
    };
    let vals = vec![1.0, 2.0, 3.0, 4.0];
    assert!(decode_geoid_grid(&craft_raw_ifcg(&base, &vals), None).is_err());

    let mut inverted = base.clone();
    inverted.bounds = [7.0, 48.0, 9.0, 46.0]; // s > n
    assert!(decode_geoid_grid(&craft_raw_ifcg(&inverted, &vals), None).is_err());

    let mut neg_acc = base;
    neg_acc.bounds = [7.0, 46.0, 9.0, 48.0];
    neg_acc.accuracy_metres = -0.5;
    assert!(decode_geoid_grid(&craft_raw_ifcg(&neg_acc, &vals), None).is_err());
}

#[test]
fn certifies_control_points_and_emits_deterministic_receipt_sensitive_to_tolerances() {
    let req = ControlCertificationRequest {
        horizontal_crs: "EPSG:2056".into(),
        vertical_crs: Some("EPSG:5728".into()),
        horizontal_tolerance_m: 0.05,
        vertical_tolerance_m: 0.03,
        grid_digests: vec!["sha256:abcd".into()],
        controls: vec![
            ControlPointInput { id: "CP-1".into(), expected_xyz_m: [2_683_000.0, 1_248_000.0, 408.0], observed_xyz_m: [2_683_000.03, 1_248_000.04, 408.01] },
            ControlPointInput { id: "CP-2".into(), expected_xyz_m: [2_683_100.0, 1_248_000.0, 410.0], observed_xyz_m: [2_683_100.0, 1_248_000.0, 409.98] },
        ],
    };
    let r1 = certify_control_points(&req).unwrap();
    let r2 = certify_control_points(&req).unwrap();
    assert_eq!(r1.receipt_sha256, r2.receipt_sha256);
    assert!(r1.passed);
    assert!((r1.max_horizontal_error_m - 0.05).abs() < 1e-6);
    assert!((r1.max_vertical_error_m - 0.02).abs() < 1e-6);

    // Changing tolerance (even when all control points still pass!) must change receipt_sha256.
    let mut looser_h = req.clone();
    looser_h.horizontal_tolerance_m = 0.10;
    let r_looser_h = certify_control_points(&looser_h).unwrap();
    assert!(r_looser_h.passed);
    assert_ne!(r1.receipt_sha256, r_looser_h.receipt_sha256);

    let mut looser_v = req.clone();
    looser_v.vertical_tolerance_m = 0.05;
    let r_looser_v = certify_control_points(&looser_v).unwrap();
    assert!(r_looser_v.passed);
    assert_ne!(r1.receipt_sha256, r_looser_v.receipt_sha256);

    let mut failing = req;
    failing.vertical_tolerance_m = 0.005;
    assert!(!certify_control_points(&failing).unwrap().passed);
}
