// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Round-26 mutation-audit fixtures for `read_rect_profile_2d`'s
//! `IfcArbitraryClosedProfileDef` (4-point polyline) path: the
//! adjacent-edge-perpendicularity tolerance (`dot.abs() > 0.01`) had never
//! been mutated because the surrounding pipeline is only exercised through
//! full-fixture integration tests. These build a minimal STEP snippet
//! (mirroring `geometry/src/profiles/tests.rs`) and call the private method
//! directly.

use super::*;
use ifc_lite_core::EntityDecoder;

/// A 4-point `IFCPOLYLINE` parallelogram: edge0 = (1,0), edge1 = (dot, y)
/// with `y = sqrt(1 - dot^2)` so `|edge1| == 1` and the normalized dot
/// product between edge0 and edge1 is exactly `dot`. p2 = p1+edge1,
/// p3 = p0+edge1 closes it as a parallelogram (opposite-edge-length check
/// is exact regardless of the perpendicularity tolerance under test).
fn parallelogram_step(dot: f64) -> String {
    let y = (1.0 - dot * dot).sqrt();
    let (p1x, p1y) = (1.0, 0.0);
    let (p2x, p2y) = (1.0 + dot, y);
    let (p3x, p3y) = (dot, y);
    format!(
        "#1=IFCCARTESIANPOINT((0.0,0.0));\n\
         #2=IFCCARTESIANPOINT(({p1x},{p1y}));\n\
         #3=IFCCARTESIANPOINT(({p2x},{p2y}));\n\
         #4=IFCCARTESIANPOINT(({p3x},{p3y}));\n\
         #5=IFCPOLYLINE((#1,#2,#3,#4));\n\
         #6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Test',#5);\n"
    )
}

#[test]
fn read_rect_profile_2d_accepts_parallelogram_just_inside_perp_tolerance() {
    // dot = 0.009 < 0.01 -> adjacent edges close enough to perpendicular ->
    // treated as a (slightly skewed) rectangle -> Some(...).
    let content = parallelogram_step(0.009);
    let mut decoder = EntityDecoder::new(&content);
    let profile_entity = decoder.decode_by_id(6).unwrap();
    let router = GeometryRouter::new();

    let result = router.read_rect_profile_2d(&profile_entity, &mut decoder);
    assert!(
        result.is_some(),
        "dot=0.009 is within the 0.01 perpendicularity tolerance and must be accepted"
    );
    let (xd, yd, ..) = result.unwrap();
    assert!((xd - 1.0).abs() < 1e-6, "xd should be ~1.0, got {xd}");
    assert!((yd - 1.0).abs() < 1e-6, "yd should be ~1.0, got {yd}");
}

#[test]
fn read_rect_profile_2d_rejects_parallelogram_just_outside_perp_tolerance() {
    // dot = 0.011 > 0.01 -> adjacent edges too far from perpendicular ->
    // NOT accepted as a rectangle -> None. A mutant that loosens the 0.01
    // bound (e.g. widens it towards 0.1) would incorrectly accept this.
    let content = parallelogram_step(0.011);
    let mut decoder = EntityDecoder::new(&content);
    let profile_entity = decoder.decode_by_id(6).unwrap();
    let router = GeometryRouter::new();

    let result = router.read_rect_profile_2d(&profile_entity, &mut decoder);
    assert!(
        result.is_none(),
        "dot=0.011 is outside the 0.01 perpendicularity tolerance and must be rejected, got {result:?}"
    );
}

/// #11423: straight-side admission is cyclic and excludes reversals and real notches.
#[test]
fn subdivision_at_the_start_of_the_ring_requires_a_straight_side() {
    let base = parallelogram_step(0.0);
    let probe = |extra: &str, ring: &str| {
        let source = base.replace("#5=IFCPOLYLINE((#1,#2,#3,#4));", &format!(
            "#7=IFCCARTESIANPOINT(({extra}));#5=IFCPOLYLINE(({ring}));"));
        let mut decoder = EntityDecoder::new(&source);
        let profile = decoder.decode_by_id(6).unwrap();
        GeometryRouter::new().read_rect_profile_2d(&profile, &mut decoder)
    };
    let split = probe("0.5,0.0", "#7,#2,#3,#4,#1,#7").unwrap();
    assert_eq!((split.0, split.1, split.2, split.3), (1.0, 1.0, 0.5, 0.5));
    assert!(probe("0.5,0.00001", "#1,#7,#2,#3,#4,#1").is_none());
    assert!(probe("-0.5,0.0", "#1,#7,#2,#3,#4,#1").is_none());
}

/// A 4-point `IFCPOLYLINE` profile through the given corners.
fn quad_step(points: [(&str, &str); 4]) -> String {
    let [a, b, c, d] = points.map(|(x, y)| format!("{x},{y}"));
    format!(
        "#1=IFCCARTESIANPOINT(({a}));\n\
         #2=IFCCARTESIANPOINT(({b}));\n\
         #3=IFCCARTESIANPOINT(({c}));\n\
         #4=IFCCARTESIANPOINT(({d}));\n\
         #5=IFCPOLYLINE((#1,#2,#3,#4));\n\
         #6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Test',#5);\n"
    )
}

fn read_quad(points: [(&str, &str); 4]) -> Option<(f64, f64, f64, f64, f64, f64)> {
    let content = quad_step(points);
    let mut decoder = EntityDecoder::new(&content);
    let profile = decoder.decode_by_id(6).unwrap();
    GeometryRouter::new().read_rect_profile_2d(&profile, &mut decoder)
}

/// Perpendicular first edges and an equal-length third edge do not make a
/// rectangle: the third edge must run back along the first. A right triangle
/// with a vertex at the midpoint of its leg, and a bowtie whose third edge
/// repeats the first, both passed and were cut as a unit square.
#[test]
fn four_point_admission_requires_opposite_edges_to_run_back() {
    assert!(read_quad([("0.0", "0.0"), ("1.0", "0.0"), ("1.0", "1.0"), ("0.0", "1.0")]).is_some());
    assert_eq!(
        read_quad([("0.0", "0.0"), ("1.0", "0.0"), ("1.0", "1.0"), ("1.0", "2.0")]),
        None,
        "a right triangle (midpoint on the vertical leg) is not a rectangle"
    );
    assert_eq!(
        read_quad([("0.0", "0.0"), ("1.0", "0.0"), ("1.0", "1.0"), ("2.0", "1.0")]),
        None,
        "a bowtie whose third edge repeats the first is not a rectangle"
    );
    // Overflowing corners make every later edge test NaN, which no `>` refuses.
    assert_eq!(
        read_quad([("0.0", "0.0"), ("1.0", "0.0"), ("1.E999", "1.0"), ("1.E999", "1.0")]),
        None,
        "a non-finite corner has no box"
    );
}

/// #16018: the corner limit is metres, so it is measured through the mapped
/// item's scale. The fourth corner is `slant` off along X; the box misses it by
/// three quarters of that. The limit is 1/65536 m.
#[test]
fn the_corner_limit_of_a_cut_follows_the_mapped_scale() {
    let admits = |slant: &str, scale_x: &str, scale_y: &str| {
        let content = quad_step([("0.0", "0.0"), ("1.0", "0.0"), ("1.0", "1.0"), (slant, "1.0")])
            + &format!(
                "#10=IFCEXTRUDEDAREASOLID(#6,$,#11,1.);\n\
                 #11=IFCDIRECTION((0.,0.,1.));\n\
                 #12=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #13=IFCAXIS2PLACEMENT3D(#12,$,$);\n\
                 #14=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#10));\n\
                 #15=IFCREPRESENTATIONMAP(#13,#14);\n\
                 #16=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#12,{scale_x},$,{scale_y},1.);\n\
                 #17=IFCMAPPEDITEM(#15,#16);\n"
            );
        let mut decoder = EntityDecoder::new(&content);
        let item = decoder.decode_by_id(17).unwrap();
        GeometryRouter::new().rect_param_from_item(item, &Matrix4::identity(), &mut decoder).is_some()
    };
    assert!(admits("0.0", "1000.", "1000."), "an exact rectangle has no miss to enlarge");
    assert!(admits("0.00001", "1.", "1."), "0.0075 mm is within the grid");
    assert!(!admits("0.00001", "1000.", "1000."), "the same drawing is 7.5 mm off in the model");
    assert!(admits("0.00001", "1.", "1000."), "the miss runs along X, so Scale2 does not enlarge it");
    assert!(!admits("0.001", "1.", "1."), "0.75 mm is past the grid");
    assert!(admits("0.001", "0.001", "0.001"), "drawn in millimetres, the same corner is 0.00075 mm off");
}
