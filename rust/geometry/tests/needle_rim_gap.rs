// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A long steel member that is cut keeps its 0.46 mm wide face. The needle
//! filter used to drop both triangles of such a face while its neighbours kept all
//! four corners, which left a gap as long as the beam (#14623, found with #14475).
//!
//! `needle_gaps_tests.rs` has the cases below the IFC level.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{is_watertight, signed_volume};
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter, Mesh};
use ifc_lite_testkit::step_file;

mod voids_common;
use voids_common::production::build_void_index_like_production;

const BEAM: u32 = 50;

/// A 4.5 m bar of 100 x 50 mm with a 0.46 mm step along its upper side. A
/// half-space takes its far end off at 4.4 m, square (`slope` 0) or at a slope. It
/// has a boundary,
/// 2 x 2 m, because the kernel subtracts only a bounded one and consolidates the
/// result: a plain `IfcHalfSpaceSolid` clips triangle by triangle. The opening is
/// 30 mm wide and 1 m long and goes through the bar's lower half. `unit` is how
/// many file units make a metre.
fn beam_ifc(unit: f64, slope: f64, opening: bool) -> String {
    let n = |metres: f64| format!("{:.6}", metres * unit);
    let length_unit = if unit == 1.0 {
        "$,.METRE."
    } else {
        ".MILLI.,.METRE."
    };
    let mut lines = vec![
        "#1=IFCPROJECT('0NeedleRimGapProject00',$,'Needle rim gap',$,$,$,$,(#4),#2);".to_string(),
        "#2=IFCUNITASSIGNMENT((#3));".to_string(),
        format!("#3=IFCSIUNIT(*,.LENGTHUNIT.,{length_unit});"),
        "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);".to_string(),
        "#5=IFCAXIS2PLACEMENT3D(#6,$,$);".to_string(),
        "#6=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
        "#7=IFCDIRECTION((0.,0.,1.));".to_string(),
        "#8=IFCLOCALPLACEMENT($,#5);".to_string(),
    ];
    let section = [
        (0.0, 0.0),
        (0.1, 0.0),
        (0.1, 0.05),
        (0.05, 0.05),
        (0.05, 0.05046),
        (0.0, 0.05046),
    ];
    for (i, (x, y)) in section.into_iter().enumerate() {
        lines.push(format!(
            "#{}=IFCCARTESIANPOINT(({},{}));",
            10 + i,
            n(x),
            n(y)
        ));
    }
    lines.extend([
        "#20=IFCPOLYLINE((#10,#11,#12,#13,#14,#15,#10));".to_string(),
        "#21=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#20);".to_string(),
        format!("#22=IFCEXTRUDEDAREASOLID(#21,#5,#7,{});", n(4.5)),
        format!("#23=IFCCARTESIANPOINT((0.,0.,{}));", n(4.4)),
        format!("#24=IFCDIRECTION(({:.6},0.,1.));", -slope),
        "#25=IFCAXIS2PLACEMENT3D(#23,#24,$);".to_string(),
        "#26=IFCPLANE(#25);".to_string(),
        "#27=IFCPOLYGONALBOUNDEDHALFSPACE(#26,.F.,#5,#44);".to_string(),
        format!("#40=IFCCARTESIANPOINT(({},{}));", n(-1.0), n(-1.0)),
        format!("#41=IFCCARTESIANPOINT(({},{}));", n(1.0), n(-1.0)),
        format!("#42=IFCCARTESIANPOINT(({},{}));", n(1.0), n(1.0)),
        format!("#43=IFCCARTESIANPOINT(({},{}));", n(-1.0), n(1.0)),
        "#44=IFCPOLYLINE((#40,#41,#42,#43,#40));".to_string(),
        "#28=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#22,#27);".to_string(),
        "#29=IFCSHAPEREPRESENTATION(#4,'Body','Clipping',(#28));".to_string(),
        "#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#29));".to_string(),
        format!("#{BEAM}=IFCBEAM('0NeedleRimGapBeam00000',$,'Beam',$,$,#8,#30,$,.BEAM.);"),
    ]);
    if opening {
        lines.extend([
            format!(
                "#60=IFCCARTESIANPOINT(({},{},{}));",
                n(0.075),
                n(0.05),
                n(1.0)
            ),
            "#61=IFCAXIS2PLACEMENT3D(#60,$,$);".to_string(),
            format!(
                "#62=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{},{});",
                n(0.03),
                n(0.3)
            ),
            format!("#63=IFCEXTRUDEDAREASOLID(#62,#61,#7,{});", n(1.0)),
            "#64=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#63));".to_string(),
            "#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));".to_string(),
            "#66=IFCLOCALPLACEMENT(#8,#5);".to_string(),
            "#67=IFCOPENINGELEMENT('0NeedleRimGapOpening00',$,'Opening',$,$,#66,#65,$,.OPENING.);"
                .to_string(),
            format!("#68=IFCRELVOIDSELEMENT('0NeedleRimGapVoids0000',$,$,$,#{BEAM},#67);"),
        ]);
    }
    step_file("IFC4", &lines)
}

/// The beam as a load makes it, in metres.
fn load(unit: f64, slope: f64, opening: bool) -> Mesh {
    let content = beam_ifc(unit, slope, opening);
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let voids = build_void_index_like_production(&content);
    assert_eq!(voids.len(), usize::from(opening));
    let beam = decoder.decode_by_id(BEAM).expect("decode the beam");
    let mesh = router
        .process_element_with_voids(&beam, &mut decoder, &voids)
        .expect("mesh the beam");
    let failures = router.take_csg_failures();
    assert!(
        failures
            .values()
            .flatten()
            .all(|f| f.reason != BoolFailureReason::PolygonalBoundedHalfSpaceFallback),
        "the kernel makes the cut, not the plane clip: {failures:?}"
    );
    mesh
}

/// Metres and millimetres, each with a square cut, which leaves the gap without the
/// fix, and with a sloped one, which does not.
const CASES: [(f64, f64); 4] = [(1.0, 0.0), (1000.0, 0.0), (1.0, 0.2), (1000.0, 0.2)];

#[test]
fn a_cut_leaves_no_gap_in_a_narrow_face_in_metres_and_millimetres() {
    for (unit, slope) in CASES {
        let beam = load(unit, slope, false);
        assert!(is_watertight(&beam), "1 m = {unit} units, slope {slope}");
        // 50.23 cm2 of section over the mean length.
        let volume = signed_volume(&beam);
        assert!(
            (volume - 0.005023 * (4.4 + 0.05 * slope)).abs() < 1.0e-5,
            "1 m = {unit} units, slope {slope}: {volume} m3"
        );
    }
}

#[test]
fn an_opening_through_the_same_beam_stays_open() {
    for (unit, slope) in CASES {
        let beam = load(unit, slope, true);
        assert!(is_watertight(&beam), "1 m = {unit} units, slope {slope}");
        let removed = signed_volume(&load(unit, slope, false)) - signed_volume(&beam);
        // 30 x 50 x 1000 mm.
        assert!(
            (removed - 0.0015).abs() < 1.0e-5,
            "1 m = {unit} units, slope {slope}: {removed} m3"
        );
    }
}
