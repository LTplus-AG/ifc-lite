// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IFC4x3 `IfcSectionedSolidHorizontal` whose `CrossSectionPositions` are
//! `IfcAxis2PlacementLinear` → `IfcPointByDistanceExpression` (the IFC4x3
//! replacement for IFC4x1's `IfcDistanceExpression`). Before the fix every
//! such solid failed to parse and was dropped — on the buildingSMART
//! "Viadotto Acerno" bridge that was all 638 of them, i.e. the entire
//! superstructure. Shape mirrors that file's precast deck beams: a 3D
//! `IfcPolyline` directrix at deck elevation, two stations at its ends.

use ifc_lite_core::{EntityDecoder, IfcType};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use nalgebra::Vector3;

const IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,55.));
#2=IFCCARTESIANPOINT((0.,20.,54.));
#3=IFCPOLYLINE((#1,#2));
#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,0.5);
#5=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#3);
#6=IFCAXIS2PLACEMENTLINEAR(#5,$,$);
#7=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(20.0249843945),$,$,$,#3);
#8=IFCAXIS2PLACEMENTLINEAR(#7,$,$);
#9=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#4,#4),(#6,#8));
#10=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),3.,$,$,#3);
#11=IFCAXIS2PLACEMENTLINEAR(#10,$,$);
#12=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(20.0249843945),3.,$,$,#3);
#13=IFCAXIS2PLACEMENTLINEAR(#12,$,$);
#14=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#4,#4),(#11,#13));
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCDIRECTION((1.,0.));
#22=IFCAXIS2PLACEMENT2D(#20,#21);
#23=IFCVECTOR(#21,1.);
#24=IFCLINE(#20,#23);
#25=IFCCIRCLE(#22,100.);
#26=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(157.0796326795),#25);
#27=IFCCARTESIANPOINT((100.,100.));
#28=IFCDIRECTION((0.,1.));
#29=IFCAXIS2PLACEMENT2D(#27,#28);
#30=IFCCURVESEGMENT(.DISCONTINUOUS.,#29,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#24);
#31=IFCCOMPOSITECURVE((#26,#30),.F.);
#32=IFCCARTESIANPOINT((0.,50.));
#33=IFCDIRECTION((1.,0.01));
#34=IFCAXIS2PLACEMENT2D(#32,#33);
#35=IFCCURVESEGMENT(.CONTINUOUS.,#34,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(157.08),#24);
#36=IFCCARTESIANPOINT((157.0796326795,51.570796326795));
#37=IFCAXIS2PLACEMENT2D(#36,#33);
#38=IFCCURVESEGMENT(.DISCONTINUOUS.,#37,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#24);
#39=IFCGRADIENTCURVE((#35,#38),.F.,#31,$);
#40=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#39);
#41=IFCAXIS2PLACEMENTLINEAR(#40,$,$);
#42=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(157.0796326795),$,$,$,#39);
#43=IFCAXIS2PLACEMENTLINEAR(#42,$,$);
#44=IFCSECTIONEDSOLIDHORIZONTAL(#39,(#4,#4),(#41,#43));
#50=IFCDISTANCEEXPRESSION(0.,3.,0.,0.,.T.);
#51=IFCDISTANCEEXPRESSION(20.,3.,0.,0.,.T.);
#52=IFCCARTESIANPOINT((0.,0.,0.));
#53=IFCCARTESIANPOINT((0.,20.,0.));
#54=IFCPOLYLINE((#52,#53));
#55=IFCSECTIONEDSOLIDHORIZONTAL(#54,(#4,#4),(#50,#51));
#60=IFCCARTESIANPOINT((0.,0.));
#61=IFCCARTESIANPOINT((0.,20.));
#62=IFCPOLYLINE((#60,#61));
#63=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#62);
#64=IFCAXIS2PLACEMENTLINEAR(#63,$,$);
#65=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(20.),$,$,$,#62);
#66=IFCAXIS2PLACEMENTLINEAR(#65,$,$);
#67=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#64,#66));
#70=IFCCARTESIANPOINT((0.,0.,0.));
#71=IFCCARTESIANPOINT((0.,100.,0.));
#72=IFCCARTESIANPOINT((0.,200.,50.));
#73=IFCPOLYLINE((#70,#71,#72));
#74=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#73);
#75=IFCAXIS2PLACEMENTLINEAR(#74,$,$);
#76=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(155.9016994375),$,$,$,#73);
#77=IFCAXIS2PLACEMENTLINEAR(#76,$,$);
#78=IFCSECTIONEDSOLIDHORIZONTAL(#73,(#4,#4),(#75,#77));
#80=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,2.,$,#3);
#81=IFCAXIS2PLACEMENTLINEAR(#80,$,$);
#82=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(20.0249843945),$,2.,$,#3);
#83=IFCAXIS2PLACEMENTLINEAR(#82,$,$);
#84=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#4,#4),(#81,#83));
#85=IFCDIRECTION((0.,0.70710678118,0.70710678118));
#86=IFCAXIS2PLACEMENTLINEAR(#63,#85,$);
#87=IFCAXIS2PLACEMENTLINEAR(#65,#85,$);
#88=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#86,#87));
#89=IFCPOINTBYDISTANCEEXPRESSION(IFCPARAMETERVALUE(20.),$,$,$,#62);
#90=IFCAXIS2PLACEMENTLINEAR(#89,$,$);
#91=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#64,#90));
#92=IFCDIRECTION((1.,0.2,0.));
#93=IFCAXIS2PLACEMENTLINEAR(#63,$,#92);
#94=IFCAXIS2PLACEMENTLINEAR(#65,$,#92);
#95=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#93,#94));
#100=IFCCARTESIANPOINT((0.,0.));
#101=IFCCARTESIANPOINT((2.,0.));
#102=IFCCARTESIANPOINT((2.,0.2));
#103=IFCCARTESIANPOINT((0.,0.5));
#104=IFCPOLYLINE((#100,#101,#102,#103,#100));
#105=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#104);
#106=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#105,#105),(#64,#66));
#107=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.T.);
#108=IFCDISTANCEEXPRESSION(20.,0.,0.,0.,.T.);
#109=IFCSECTIONEDSOLIDHORIZONTAL(#54,(#105,#105),(#107,#108));
#110=IFCDIRECTION((0.,1.));
#111=IFCAXIS2PLACEMENT2D(#20,#110);
#112=IFCCURVESEGMENT(.CONTINUOUS.,#111,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#24);
#113=IFCCARTESIANPOINT((0.,100.));
#114=IFCAXIS2PLACEMENT2D(#113,#110);
#115=IFCCURVESEGMENT(.DISCONTINUOUS.,#114,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#24);
#116=IFCCOMPOSITECURVE((#112,#115),.F.);
#117=IFCDIRECTION((2.,1.));
#118=IFCAXIS2PLACEMENT2D(#20,#117);
#119=IFCCURVESEGMENT(.CONTINUOUS.,#118,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(111.8033988750),#24);
#120=IFCCARTESIANPOINT((100.,50.));
#121=IFCAXIS2PLACEMENT2D(#120,#117);
#122=IFCCURVESEGMENT(.DISCONTINUOUS.,#121,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#24);
#123=IFCGRADIENTCURVE((#119,#122),.F.,#116,$);
#124=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#123);
#125=IFCAXIS2PLACEMENTLINEAR(#124,$,$);
#126=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(80.),$,$,$,#123);
#127=IFCAXIS2PLACEMENTLINEAR(#126,$,$);
#128=IFCSECTIONEDSOLIDHORIZONTAL(#123,(#4,#4),(#125,#127));
#129=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#86,#66));
#130=IFCDIRECTION((1.,0.,0.));
#131=IFCAXIS2PLACEMENTLINEAR(#63,#130,$);
#132=IFCSECTIONEDSOLIDHORIZONTAL(#62,(#4,#4),(#131,#66));
#140=IFCCARTESIANPOINT((0.,100.));
#141=IFCAXIS2PLACEMENT2D(#140,#21);
#142=IFCCIRCLE(#22,10.);
#143=IFCCURVESEGMENT(.CONTINUOUS.,#141,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(15.707963267948966),#142);
#144=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(10.),#24);
#145=IFCCOMPOSITECURVE((#144),.F.);
#146=IFCGRADIENTCURVE((#143),.F.,#145,$);
#147=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.F.);
#148=IFCDISTANCEEXPRESSION(15.707963267948966,0.,0.,0.,.F.);
#149=IFCSECTIONEDSOLIDHORIZONTAL(#146,(#4,#4),(#147,#148));
ENDSEC;
END-ISO-10303-21;
"#;

struct Bbox {
    min: [f32; 3],
    max: [f32; 3],
}

fn mesh(id: u32) -> Mesh {
    let index = ifc_lite_core::build_entity_index(IFC);
    let mut decoder = EntityDecoder::with_index(IFC, index);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(id).expect("decode");
    assert_eq!(entity.ifc_type, IfcType::IfcSectionedSolidHorizontal);
    let mesh = router
        .process_representation_item(&entity, &mut decoder)
        .expect("IFC4x3 linear cross-section positions must loft, not error");
    assert!(!mesh.positions.is_empty(), "#{id} produced an empty mesh");
    mesh
}

fn signed_volume(mesh: &Mesh) -> f64 {
    let p = |i: u32| {
        let k = i as usize * 3;
        Vector3::new(mesh.positions[k] as f64, mesh.positions[k + 1] as f64, mesh.positions[k + 2] as f64)
    };
    mesh.indices.chunks_exact(3).map(|t| p(t[0]).dot(&p(t[1]).cross(&p(t[2]))) / 6.0).sum()
}

fn bbox(id: u32) -> Bbox {
    let mesh = mesh(id);
    let mut b = Bbox { min: [f32::INFINITY; 3], max: [f32::NEG_INFINITY; 3] };
    for p in mesh.positions.chunks_exact(3) {
        for a in 0..3 {
            b.min[a] = b.min[a].min(p[a]);
            b.max[a] = b.max[a].max(p[a]);
        }
    }
    b
}

fn close(actual: f32, expected: f32, what: &str) {
    assert!((actual - expected).abs() < 0.05, "{what}: expected ≈{expected}, got {actual}");
}

#[test]
fn lofts_along_3d_polyline_at_its_elevation() {
    let b = bbox(9);
    // Runs the full directrix length along +Y …
    close(b.min[1], 0.0, "start station y");
    close(b.max[1], 20.0, "end station y");
    // … centred on it laterally (2 m wide profile) …
    close(b.min[0], -1.0, "x min");
    close(b.max[0], 1.0, "x max");
    // … and at the directrix's own elevation (55 → 54 m, 0.5 m deep
    // profile), not dropped to z = 0 by a straight-line fallback.
    close(b.max[2], 55.25, "z max");
    close(b.min[2], 53.75, "z min");
}

#[test]
fn positive_offset_lateral_is_left_of_travel() {
    // Travel is +Y, so IFC4x3's left (local +Y of the placement) is −X.
    let b = bbox(14);
    close(b.min[0], -4.0, "x min");
    close(b.max[0], -2.0, "x max");
}

#[test]
fn lofts_along_gradient_curve_following_arc_and_grade() {
    // Quarter circle R = 100 (0,0) → (100,100) on a +1 % grade from 50 m:
    // the loft must bulge out to the arc (x reaches 100, y reaches 100),
    // not run straight along +Y at z = 0 as the old fallback did.
    let b = bbox(44);
    close(b.max[0], 101.0, "x max (arc end + half width)");
    close(b.max[1], 100.0, "y max");
    close(b.min[2], 49.75, "z min at start");
    close(b.max[2], 51.82, "z max at end");
}

#[test]
fn ifc4x1_distance_expression_keeps_right_positive_offset() {
    // The sign convention is keyed off the position entity actually parsed,
    // not the schema string: an IFC4x1 IfcDistanceExpression keeps
    // "positive OffsetLateral = right of travel". Travel +Y → right is +X.
    let b = bbox(55);
    close(b.min[0], 2.0, "x min");
    close(b.max[0], 4.0, "x max");
}

#[test]
fn flat_polyline_arc_length_equals_horizontal_station() {
    // DistanceAlong on a polyline directrix is 3D arc length; on a 2D (flat)
    // polyline in an IFC4x3 file that equals the horizontal station, so the
    // 20 m position lands exactly at the polyline's end.
    let b = bbox(67);
    close(b.min[1], 0.0, "start y");
    close(b.max[1], 20.0, "end y");
    close(b.min[2], -0.25, "z min (profile centred on z = 0)");
    close(b.max[2], 0.25, "z max");
}

#[test]
fn changing_grade_uses_cumulative_3d_length() {
    // #5327: 100 m level, then 50 m into a 50% grade. The section's
    // 3D distance is 100 + hypot(50, 25), hence horizontal station 150.
    let b = bbox(78);
    close(b.max[1], 150.0, "end y after grade transition");
    close(b.max[2], 25.25, "end elevation");
}

#[test]
fn vertical_offset_is_normal_to_graded_curve() {
    // #5327: grade -1/20. A +2 m normal offset moves slightly forward
    // horizontally as well as upward.
    let b = bbox(84);
    close(b.min[1], 0.0999, "normal offset y");
    close(b.max[2], 57.2475, "normal offset z");
}

#[test]
fn authored_axis_tilts_section_frame() {
    // #5327: Axis is local (0, sin45, cos45) relative to the basis curve.
    let b = bbox(88);
    close(b.max[2], 0.8839, "tilted top");
    close(b.min[2], -0.8839, "tilted bottom");
}

#[test]
fn authored_ref_direction_rotates_section_frame() {
    let b = bbox(95);
    close(b.min[1], -0.1961, "yawed start");
    close(b.max[1], 20.1961, "yawed end");
}

#[test]
fn unsupported_parameter_basis_reports_error() {
    // IFC4x3 DistanceAlong is IfcCurveMeasureSelect. A polyline has no
    // continuous parameter-to-length conversion, so treating 20 as 20 m
    // would silently misplace the section.
    let index = ifc_lite_core::build_entity_index(IFC);
    let mut decoder = EntityDecoder::with_index(IFC, index);
    let entity = decoder.decode_by_id(91).unwrap();
    let err = GeometryRouter::new().process_representation_item(&entity, &mut decoder).unwrap_err();
    assert!(err.to_string().contains("IfcParameterValue station"), "{err}");
}

#[test]
fn profile_x_points_left_of_travel() {
    // #7584: IFC4x3 places the profile in the placement's YZ plane, so
    // profile +X is local +Y, left of travel. Travel is +Y → left is −X.
    // A profile drawn at x ∈ [0, 2] must sit on the left, not mirrored right.
    let b = bbox(106);
    close(b.min[0], -2.0, "x min");
    close(b.max[0], 0.0, "x max");
    close(b.max[2], 0.5, "z max");
}

#[test]
fn ifc4x1_distance_expression_keeps_profile_x_right_of_travel() {
    let b = bbox(109);
    close(b.min[0], 0.0, "x min");
    close(b.max[0], 2.0, "x max");
}

#[test]
fn sweeps_are_wound_outward() {
    // Positive signed volume = outward faces, for both the IFC4x3 (proper)
    // and the IFC4x1 (mirrored) frame. 2 × 0.5 rectangle swept 20 m, or
    // along the 157 m arc; the asymmetric profile has area 0.7.
    for (id, expected) in [(9, 20.0), (44, 157.08), (67, 20.0), (88, 20.0), (95, 20.0), (55, 20.0), (106, 14.0), (109, 14.0)] {
        let volume = signed_volume(&mesh(id));
        assert!((volume - expected).abs() < 0.05 * expected, "#{id}: signed volume {volume}, expected ≈{expected}");
    }
    // #129 mixes an authored Axis (45° roll) with a defaulted one. Every
    // IFC4x3 frame is proper, so one winding holds for the whole sweep. One
    // ruled segment spans the twist, and its sections shrink towards the
    // middle: the ruled surfaces enclose (2 + cos 45°) / 3 of area × length.
    // Its walls must not take more, as split along one diagonal they did
    // (`sectioned_cross_fall.rs`).
    let ruled = 20.0 * (2.0 + std::f64::consts::FRAC_1_SQRT_2) / 3.0;
    let mixed = signed_volume(&mesh(129));
    assert!((mixed - ruled).abs() < 1e-3, "#129: signed volume {mixed}, ruled {ruled}");
}

#[test]
fn gradient_curve_distance_along_is_horizontal_station() {
    // #7584: an IfcGradientCurve is parameterised by its horizontal
    // BaseCurve, so DistanceAlong 80 on a 50 % grade is 80 m in plan (40 m
    // up), not 80 m of 3D length (71.6 m in plan).
    let b = bbox(128);
    close(b.max[1], 80.0, "end y");
    close(b.max[2], 40.25, "end elevation");
}


#[test]
fn distance_along_the_3d_curve_reaches_a_vertical_profile_end() {
    // PR #9969 review: #146 has a final circular profile of radius 10 m from
    // a level start, 5π m of arc, which ends vertical at station 10 and
    // 110 m. Its IFC4x1 DistanceAlong is 3D length (AlongHorizontal .F.), so
    // the section at 5π stands at x = 10, its 0.5 m depth centred on 110 m.
    // The cumulative 3D length overran that end (the sections stopped at
    // x = 9.01) before the arc-length map integrated it.
    let mesh = mesh(149);
    assert!(mesh.positions.iter().all(|c| c.is_finite()), "non-finite vertex");
    let b = bbox(149);
    assert!((b.max[0] - 10.0).abs() < 1e-3, "end station: {}", b.max[0]);
    assert!((b.max[2] - 110.25).abs() < 1e-3, "end top: {}", b.max[2]);
    assert!((b.min[2] - 99.75).abs() < 1e-3, "start bottom: {}", b.min[2]);
}

#[test]
fn axis_parallel_to_tangent_reports_error() {
    // Axis along the curve tangent with no RefDirection leaves the profile's
    // X axis undefined (and violates IfcAxis2PlacementLinear's rule that Axis
    // and RefDirection are not parallel): error rather than emit NaN rings.
    let index = ifc_lite_core::build_entity_index(IFC);
    let mut decoder = EntityDecoder::with_index(IFC, index);
    let entity = decoder.decode_by_id(132).unwrap();
    let err = GeometryRouter::new().process_representation_item(&entity, &mut decoder).unwrap_err();
    assert!(err.to_string().contains("Axis is parallel"), "{err}");
}
