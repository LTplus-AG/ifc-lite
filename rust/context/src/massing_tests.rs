// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::geom2d::cross_2d;
use serde_json::json;

fn roof_signed_area(mesh: &MassingMesh) -> f64 {
    let roof = mesh.parts.iter().find(|p| p.name == "roof").expect("roof part");
    let start = roof.first_index as usize;
    let end = start + roof.index_count as usize;
    let mut sum = 0.0;
    for t in mesh.indices[start..end].chunks_exact(3) {
        let p = |idx: u32| {
            let i = idx as usize * 3;
            [f64::from(mesh.positions[i]), f64::from(mesh.positions[i + 1])]
        };
        let cr = cross_2d(p(t[0]), p(t[1]), p(t[2]));
        assert!(cr > 0.0, "roof triangle must be CCW (positive area), got {cr}");
        sum += cr * 0.5;
    }
    sum
}

#[test]
fn extrudes_source_measured_and_estimated_prisms_with_holes_into_valid_glb() {
    let outer = vec![[100.0, 200.0], [120.0, 200.0], [120.0, 220.0], [100.0, 220.0], [100.0, 200.0]];
    let hole = vec![[105.0, 205.0], [105.0, 215.0], [115.0, 215.0], [115.0, 205.0], [105.0, 205.0]];

    let measured = extrude_footprint_massing(&MassingFeatureInput {
        id: "bldg-1".into(),
        rings: vec![outer.clone(), hole],
        height: MassingHeight::SourceAttribute { height_m: 18.0, min_height_m: 2.0 },
        source_wkb_hex: "0103000000".into(),
        attributes: json!({"source_height": 18.0}),
        base_elevation_m: 0.0,
        foundation_depth_m: 0.0,
    }).unwrap();
    assert!(!measured.estimated);
    assert_eq!(measured.height_provenance, "source-attribute-relative");
    assert_eq!(measured.origin, [100.0, 200.0, 0.0]);
    assert!(measured.indices.len() >= 18);
    assert_eq!(measured.parts.len(), 2);
    assert_eq!(measured.parts[0].name, "roof");
    assert_eq!(measured.parts[1].name, "wall");
    assert_eq!(
        measured.parts[0].index_count + measured.parts[1].index_count,
        measured.indices.len() as u32
    );
    // 20x20 outer - 10x10 courtyard hole = exact 300 m2 roof area, zero inverted triangles.
    assert!((roof_signed_area(&measured) - 300.0).abs() < 1e-4);

    let estimated = extrude_footprint_massing(&MassingFeatureInput {
        id: "bldg-2".into(),
        rings: vec![outer],
        height: MassingHeight::Estimated { height_m: 9.0 },
        source_wkb_hex: "0103000000".into(),
        attributes: json!({}),
        base_elevation_m: 0.0,
        foundation_depth_m: 0.0,
    }).unwrap();
    assert!(estimated.estimated);
    assert_eq!(estimated.height_provenance, "estimated-massing");

    let glb = encode_massing_glb(&[measured, estimated], json!({"artifact_kind": "context-massing-glb-v1"})).unwrap();
    assert_eq!(&glb[..4], b"glTF");
    assert_eq!(u32::from_le_bytes(glb[4..8].try_into().unwrap()), 2);
    assert_eq!(u32::from_le_bytes(glb[8..12].try_into().unwrap()) as usize, glb.len());
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let doc: Value = serde_json::from_slice(&glb[20..20 + json_len]).unwrap();
    assert_eq!(doc["nodes"][0]["extras"]["estimated"], json!(false));
    assert_eq!(doc["nodes"][1]["extras"]["estimated"], json!(true));
    assert_eq!(doc["nodes"][1]["extras"]["height_provenance"], json!("estimated-massing"));
}

#[test]
fn grounds_massing_on_base_elevation_with_foundation_skirt() {
    // Also verify serde defaults work when optional fields are omitted in JSON.
    let raw = json!({
        "id": "hillside-bldg",
        "rings": [[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]],
        "height": { "kind": "estimated", "height_m": 12.0 },
        "source_wkb_hex": "0103000000",
        "attributes": {},
        "base_elevation_m": 415.0,
        "foundation_depth_m": 3.5
    });
    let input: MassingFeatureInput = serde_json::from_value(raw).unwrap();
    let mesh = extrude_footprint_massing(&input).unwrap();
    assert_eq!(mesh.origin, [0.0, 0.0, 415.0]);
    assert!((mesh.min_height_m - 411.5).abs() < 1e-6);
    assert!((mesh.height_m - 427.0).abs() < 1e-6);
    let min_z = mesh.positions.chunks_exact(3).map(|p| mesh.origin[2] + f64::from(p[2])).fold(f64::INFINITY, f64::min);
    let max_z = mesh.positions.chunks_exact(3).map(|p| mesh.origin[2] + f64::from(p[2])).fold(f64::NEG_INFINITY, f64::max);
    assert!((min_z - 411.5).abs() < 1e-4);
    assert!((max_z - 427.0).abs() < 1e-4);
}

#[test]
fn bridges_hole_in_concave_exterior_with_verified_line_of_sight() {
    // Concave exterior with a deep bay on the right at y in [6, 14]:
    // The naive nearest vertex with x >= hole_max_x sits behind the notch wall,
    // so line-of-sight verification must pick an unobstructed reflex/corner vertex.
    let outer = vec![
        [0.0, 0.0], [20.0, 0.0], [20.0, 6.0], [12.0, 6.0], [12.0, 14.0],
        [20.0, 14.0], [20.0, 20.0], [0.0, 20.0], [0.0, 0.0],
    ];
    let hole = vec![
        [3.0, 8.0], [3.0, 12.0], [8.0, 12.0], [8.0, 8.0], [3.0, 8.0],
    ];
    // Outer area = 400 - (8 * 8) = 336; hole area = 5 * 4 = 20; expected roof = 316 m2.
    let mesh = extrude_footprint_massing(&MassingFeatureInput {
        id: "concave-courtyard".into(),
        rings: vec![outer, hole],
        height: MassingHeight::Estimated { height_m: 10.0 },
        source_wkb_hex: "0103000000".into(),
        attributes: Value::Null,
        base_elevation_m: 0.0,
        foundation_depth_m: 0.0,
    }).unwrap();
    let area = roof_signed_area(&mesh);
    assert!((area - 316.0).abs() < 1e-3, "expected 316.0 m2 roof area, got {area}");
}

#[test]
fn refuses_invalid_heights_and_degenerate_rings() {
    let square = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]];
    assert!(extrude_footprint_massing(&MassingFeatureInput {
        id: "bad-h".into(), rings: vec![square.clone()],
        height: MassingHeight::SourceAttribute { height_m: 5.0, min_height_m: 5.0 },
        source_wkb_hex: "00".into(), attributes: Value::Null,
        base_elevation_m: 0.0, foundation_depth_m: 0.0,
    }).is_err());
    assert!(extrude_footprint_massing(&MassingFeatureInput {
        id: "bad-est".into(), rings: vec![square.clone()],
        height: MassingHeight::Estimated { height_m: -1.0 },
        source_wkb_hex: "00".into(), attributes: Value::Null,
        base_elevation_m: 0.0, foundation_depth_m: 0.0,
    }).is_err());
    assert!(extrude_footprint_massing(&MassingFeatureInput {
        id: "bad-foundation".into(), rings: vec![square],
        height: MassingHeight::Estimated { height_m: 10.0 },
        source_wkb_hex: "00".into(), attributes: Value::Null,
        base_elevation_m: 0.0, foundation_depth_m: -2.0,
    }).is_err());
    let degenerate = vec![[0.0, 0.0], [5.0, 0.0], [10.0, 0.0], [0.0, 0.0]];
    assert!(extrude_footprint_massing(&MassingFeatureInput {
        id: "flat".into(), rings: vec![degenerate],
        height: MassingHeight::Estimated { height_m: 10.0 },
        source_wkb_hex: "00".into(), attributes: Value::Null,
        base_elevation_m: 0.0, foundation_depth_m: 0.0,
    }).is_err());
}

fn massing(ring: Vec<[f64; 2]>) -> Result<MassingMesh, String> {
    extrude_footprint_massing(&MassingFeatureInput {
        id: "b".into(),
        rings: vec![ring],
        height: MassingHeight::Estimated { height_m: 10.0 },
        source_wkb_hex: "00".into(),
        attributes: Value::Null,
        base_elevation_m: 0.0,
        foundation_depth_m: 0.0,
    })
}

/// #14197: f32 closed a 28 micrometre bevel and left zero-area triangles; a
/// footprint 100 000 km across lost a whole side.
#[test]
fn f32_collapse_is_dropped_when_invisible_and_refused_when_not() {
    let bevel = [1000.0, 999.99998];
    let mesh = massing(vec![[0.0, 0.0], [1000.0, 0.0], bevel, [bevel[1], bevel[0]], [0.0, 1000.0], [0.0, 0.0]]).unwrap();
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
            let k = i as usize * 3;
            to_f64(&mesh.positions[k..k + 3])
        });
        let (u, v) = (sub(b, a), sub(c, a));
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        assert!(n.iter().any(|v| *v != 0.0), "zero-area triangle {t:?}");
    }
    assert!((roof_signed_area(&mesh) - 1_000_000.0).abs() < 0.1);
    let huge = vec![[0.0, 0.0], [100_000_001.0, 100_000_000.0], [100_000_000.0, 100_000_000.0], [0.0, 0.0]];
    assert!(massing(huge).unwrap_err().contains("f32"));
}
fn to_f64(p: &[f32]) -> [f64; 3] { [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])] }
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }

/// #14197: glTF is Y-up, so untransformed Z-up buildings lay on their side.
#[test]
fn glb_scene_is_y_up_and_indices_are_checked() {
    let mesh = massing(vec![[5.0, 7.0], [15.0, 7.0], [15.0, 17.0], [5.0, 17.0], [5.0, 7.0]]).unwrap();
    let glb = encode_massing_glb(std::slice::from_ref(&mesh), json!({})).unwrap();
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let doc: Value = serde_json::from_slice(&glb[20..20 + json_len]).unwrap();
    assert_eq!(doc["scenes"][0]["nodes"], json!([1]));
    assert_eq!(doc["nodes"][1]["children"], json!([0]));
    let m: Vec<f64> = doc["nodes"][1]["matrix"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let apply = |p: [f64; 3]| -> [f64; 3] { std::array::from_fn(|r| p[0] * m[r] + p[1] * m[4 + r] + p[2] * m[8 + r] + m[12 + r]) };
    assert_eq!(apply([0.0, 0.0, 1.0]), [0.0, 1.0, 0.0], "up stays up");
    assert_eq!(apply([1.0, 0.0, 0.0]), [1.0, 0.0, 0.0]);
    assert_eq!(apply([0.0, 1.0, 0.0]), [0.0, 0.0, -1.0], "and nothing is mirrored");
    let mut broken = mesh;
    broken.indices[0] = (broken.positions.len() / 3) as u32;
    assert!(encode_massing_glb(&[broken], json!({})).is_err());
}

/// #14197: every wall and cap triangle survived, yet the opening was gone.
#[test]
fn an_opening_that_f32_would_close_refuses_the_footprint() {
    let build = |width: f64, length: f64, hole: Vec<[f64; 2]>| {
        let outer = vec![[0.0, 0.0], [length, 0.0], [length, width], [0.0, width], [0.0, 0.0]];
        extrude_footprint_massing(&MassingFeatureInput {
            id: "b".into(),
            rings: vec![outer, hole],
            height: MassingHeight::Estimated { height_m: 10.0 },
            source_wkb_hex: "00".into(),
            attributes: Value::Null,
            base_elevation_m: 0.0,
            foundation_depth_m: 0.0,
        })
    };
    let diamond = |x: f64, y: f64, w: f64, h: f64| vec![[x, y - h], [x - w, y], [x, y + h], [x + w, y], [x, y - h]];
    assert!(build(10.0, 1_000_000.0, diamond(999_992.0, 5.0, 0.01, 4.0)).unwrap_err().contains("f32"));
    let err = build(1000.0, 1000.0, diamond(990.0, 990.0, 2e-5, 4.0)).unwrap_err();
    assert!(err.contains("f32"), "{err}");
    let mesh = build(1000.0, 1000.0, diamond(990.0, 990.0, 0.01, 4.0)).unwrap();
    assert!((roof_signed_area(&mesh) - 1_000_000.0 + 0.08).abs() < 1e-3);
}

/// Real outlines have corners that are almost straight. One such corner refused
/// the whole building.
#[test]
fn nearly_straight_corners_do_not_refuse_the_footprint() {
    for bend in [1e-12, 1e-9, 1e-7, 1e-6, 1e-5, 1e-3] {
        for sign in [1.0, -1.0] {
            let ring = vec![[0.0, 0.0], [213.7, sign * bend], [431.3, 0.0], [431.3, 80.1], [0.0, 80.1], [0.0, 0.0]];
            let mesh = massing(ring).unwrap_or_else(|e| panic!("bend {bend}: {e}"));
            assert!((roof_signed_area(&mesh) - 431.3 * 80.1).abs() < 1.0);
        }
    }
}

/// #14197: the skirt is measured from ground, independently of the source bottom.
#[test]
fn source_skirt_preserves_raised_floors_and_deeper_basements() {
    let mut input = MassingFeatureInput {
        id: "raised".into(),
        rings: vec![vec![[0., 0.], [1., 0.], [1., 1.], [0., 0.]]],
        height: MassingHeight::SourceAttribute { height_m: 10., min_height_m: 2. },
        source_wkb_hex: "00".into(),
        attributes: Value::Null,
        base_elevation_m: 415.,
        foundation_depth_m: 0.,
    };
    for (minimum, depth, expected) in [(2., 0., 417.), (2., 3.5, 411.5), (-5., 3.5, 410.)] {
        input.height = MassingHeight::SourceAttribute { height_m: 10., min_height_m: minimum };
        input.foundation_depth_m = depth;
        let mesh = extrude_footprint_massing(&input).unwrap();
        let bottom = mesh.positions.chunks_exact(3).map(|p| mesh.origin[2] + f64::from(p[2])).fold(f64::INFINITY, f64::min);
        assert_eq!(bottom, expected);
        assert_eq!(mesh.min_height_m, expected);
    }
    input.base_elevation_m = 1_000_000.;
    input.foundation_depth_m = 0.;
    input.height = MassingHeight::Estimated { height_m: 1e-12 };
    assert!(extrude_footprint_massing(&input).is_err());
}
