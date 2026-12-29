// SPDX-License-Identifier: MPL-2.0
//! Decoder-free sectioned construction and admission invariants.
use super::SectionedPlan;
use crate::processors::SectionedSolidHorizontalProcessor;
use crate::{Mesh, TessellationQuality};
use ifc_lite_core::{EntityDecoder, IfcSchema};

const DATA: &str = "#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#3=IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,#2,2.,1.,0.25,$,$);
#40=IFCCARTESIANPOINT((0.,0.,0.));
#41=IFCCARTESIANPOINT((0.,20.,0.));
#42=IFCPOLYLINE((#40,#41));
#43=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.T.);
#44=IFCDISTANCEEXPRESSION(20.,0.,0.,0.,.T.);";

fn lower(source: &str) -> crate::Result<SectionedPlan> {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(45)?;
    SectionedSolidHorizontalProcessor::new(IfcSchema::new()).lower(
        &entity,
        &mut decoder,
        TessellationQuality::Medium,
    )
}

// #15022: a 3 m lateral offset makes choosing the wrong edge at a corner
// observable even when the two stations round to the same f32.
#[test]
fn polyline_knot_side_agrees_for_axis_placement_and_section() {
    const LINE: &str = "#7=IFCPOLYLINE((#4,#5,#6));";
    const WRAPPED: &str = "#70=IFCPOLYLINE((#4,#5,#6));
#71=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#70);
#7=IFCCOMPOSITECURVE((#71),.F.);";
    for (basis, start, horizontal, spatial, tangent, offset) in [
        (LINE, "0.,0.,0.", 0.9999999995, 0.9999999995, [1., 0., 0.], [0.9999999995, 3., 0.]),
        (LINE, "0.,0.,0.", 1., 1., [1., 0., 0.], [1., 3., 0.]),
        (LINE, "0.,0.,0.", 1.0000000005, 1.000000000625, [0., 0.8, 0.6], [-2., 5e-10, 3.75e-10]),
        // The sloped incoming edge is exactly 5 m long. Inverting its
        // integrated grade after removing a station epsilon can overshoot.
        (LINE, "-2.,0.,-4.", 3., 5., [0.6, 0., 0.8], [1., 3., 0.]),
        (WRAPPED, "-2.,0.,-4.", 3., 5., [0.6, 0., 0.8], [1., 3., 0.]),
    ] {
        let source = format!(
            "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#4=IFCCARTESIANPOINT(({start}));
#5=IFCCARTESIANPOINT((1.,0.,0.));
#6=IFCCARTESIANPOINT((1.,4.,3.));
{basis}
#8=IFCSHAPEREPRESENTATION($,'Axis',$,(#7));
#9=IFCPRODUCTDEFINITIONSHAPE($,$,(#8));
#10=IFCALIGNMENT('0000000000000000000002',$,'A',$,$,$,#9,$);
#11=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),3.,$,$,#7);
#12=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({spatial:?}),3.,$,$,#7);
#13=IFCAXIS2PLACEMENTLINEAR(#11,$,$);
#14=IFCAXIS2PLACEMENTLINEAR(#12,$,$);
#15=IFCLINEARPLACEMENT($,#14,$);
#16=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.1,0.1);
#45=IFCSECTIONEDSOLIDHORIZONTAL(#7,(#16,#16),(#13,#14));
ENDSEC;END-ISO-10303-21;"
        );
        let axis = crate::AlignmentAxis::from_content(&source, 10).unwrap();
        let point = axis.evaluate(horizontal).unwrap();
        let mut decoder = EntityDecoder::new(&source);
        let placement = decoder.decode_by_id(15).unwrap();
        let matrix = crate::GeometryRouter::new()
            .resolve_linear_placement_local_strict(&placement, &mut decoder)
            .unwrap();
        let plan = lower(&source).unwrap();
        let end = plan.frames.last().unwrap();
        for i in 0..3 {
            let check = |actual: f64, expected: f64| {
                assert!((actual - expected).abs() < 1e-12, "{basis} s={horizontal} axis {i}: {actual} vs {expected}");
            };
            check(matrix[12 + i], offset[i]);
            check(end.origin[i], offset[i]);
            check(matrix[i], tangent[i]);
            check(end.tangent[i], tangent[i]);
            check(point.tangent[i], tangent[i]);
        }
    }
}

fn volume(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|triangle| {
            let point = |index: u32| {
                let i = index as usize * 3;
                nalgebra::Vector3::new(
                    mesh.positions[i] as f64,
                    mesh.positions[i + 1] as f64,
                    mesh.positions[i + 2] as f64,
                )
            };
            point(triangle[0]).dot(&point(triangle[1]).cross(&point(triangle[2]))) / 6.
        })
        .sum::<f64>()
}

#[test]
fn hollow_sectioned_plan_replays_after_source_disposal_and_sorts_stations() {
    let plan = {
        let source = format!("{DATA}\n#45=IFCSECTIONEDSOLIDHORIZONTAL(#42,(#3,#3),(#44,#43));");
        lower(&source).unwrap()
    };
    let mesh = plan.evaluate().unwrap();
    // The 2x1 outer rectangle minus its 1.5x0.5 void, along twenty file units.
    assert!((volume(&mesh) - 25.).abs() < 1e-10);
    assert_eq!(plan.sections.len(), 2);
    assert_eq!(plan.sections[0][0].holes.len(), 1);
    let replay = plan.clone().evaluate().unwrap();
    assert_eq!(mesh.positions, replay.positions);
    assert_eq!(mesh.indices, replay.indices);
    assert_eq!(mesh.normals, replay.normals);
}

#[test]
fn section_list_mismatch_is_refused_before_dangling_directrix() {
    let source = "#45=IFCSECTIONEDSOLIDHORIZONTAL(#999,(#3,#3),(#43));";
    let error = lower(source).unwrap_err().to_string();
    assert!(error.contains("must have equal length"), "{error}");
}

// #15022: comparing only the scalar station misses a sweep along an invented +Y axis.
#[test]
fn parameter_and_length_put_the_end_ring_at_the_linear_placement() {
    let quarter = std::f64::consts::FRAC_PI_2;
    for (curve, parameter, length, expected) in [
        ("IFCLINE(#1,#3)", 3.0, 15.0, [19., 7., 2.]),
        ("IFCCIRCLE(#4,10.)", quarter, 10. * quarter, [4., 17., 2.]),
    ] {
        for station in [
            format!("IFCPARAMETERVALUE({parameter:?})"),
            format!("IFCLENGTHMEASURE({length:?})"),
        ] {
            let source = format!(
                "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;
#1=IFCCARTESIANPOINT((4.,7.,2.));
#2=IFCDIRECTION((1.,0.,0.));
#3=IFCVECTOR(#2,5.);
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5={curve};
#6=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#5);
#7=IFCPOINTBYDISTANCEEXPRESSION({station},$,$,$,#5);
#8=IFCAXIS2PLACEMENTLINEAR(#6,$,$);
#9=IFCAXIS2PLACEMENTLINEAR(#7,$,$);
#10=IFCLINEARPLACEMENT($,#9,$);
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);
#45=IFCSECTIONEDSOLIDHORIZONTAL(#5,(#11,#11),(#8,#9));
ENDSEC;END-ISO-10303-21;"
            );
            let mut decoder = EntityDecoder::new(&source);
            let placement = decoder.decode_by_id(10).unwrap();
            let matrix = crate::GeometryRouter::new()
                .resolve_linear_placement_local_strict(&placement, &mut decoder)
                .unwrap();
            let plan = lower(&source).unwrap();
            let ring = &plan.rings_3d.last().unwrap()[0][0];
            assert_eq!(ring.len(), 4);
            for (i, want) in expected.into_iter().enumerate() {
                let centre = ring.iter().map(|p| p[i]).sum::<f64>() / 4.;
                assert!((matrix[12 + i] - want).abs() < 1e-9, "{curve} {station}");
                assert!((centre - want).abs() < 1e-9, "{curve} {station} {ring:?}");
            }
            if parameter == quarter {
                assert!(plan.frames.len() > 2, "quarter turn must follow the arc");
            }
        }
    }
}

// #15022: a 3-4-5 slope has a 4 m horizontal domain and a 5 m spatial domain.
#[test]
fn projected_station_cannot_borrow_the_longer_spatial_domain() {
    let source = |mode: &str| format!(
        "#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,3.)));
#2=IFCINDEXEDPOLYCURVE(#1,$,.F.);
#3=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);
#4=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,{mode});
#5=IFCDISTANCEEXPRESSION(5.,0.,0.,0.,{mode});
#45=IFCSECTIONEDSOLIDHORIZONTAL(#2,(#3,#3),(#4,#5));"
    );
    assert!(lower(&source(".T.")).is_err());
    let plan = lower(&source(".F.")).unwrap();
    let end = plan.frames.last().unwrap().origin;
    assert!((end.x - 4.).abs() < 1e-9 && (end.z - 3.).abs() < 1e-9);
}
