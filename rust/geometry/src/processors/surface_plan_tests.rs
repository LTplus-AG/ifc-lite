// SPDX-License-Identifier: MPL-2.0
//! Decoder-free open-strip construction and ordered admission invariants.
use super::LinearExtrusionSurfacePlan;
use crate::processors::SurfaceOfLinearExtrusionProcessor;
use ifc_lite_core::EntityDecoder;

const CURVE: &str = "#10=IFCCARTESIANPOINT((0.4,0.3));
#11=IFCCARTESIANPOINT((0.412,0.3));
#12=IFCPOLYLINE((#10,#11));
#13=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#12);
#14=IFCCARTESIANPOINT((2600000.,1200000.,0.));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCDIRECTION((0.,0.,1.));";

fn lower(source: &str, rtc: Option<(f64, f64, f64)>) -> crate::Result<LinearExtrusionSurfacePlan> {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(900)?;
    SurfaceOfLinearExtrusionProcessor::new().lower(&entity, &mut decoder, rtc)
}

#[test]
fn surface_plan_replays_survey_coordinates_with_f64_rtc_before_narrowing() {
    let plan = {
        let source = format!("{CURVE}\n#900=IFCSURFACEOFLINEAREXTRUSION(#13,#15,#16,0.005);");
        lower(&source, Some((2600000., 1200000., 0.))).unwrap()
    };
    let mesh = plan.evaluate();
    assert!(mesh.rtc_applied);
    assert_eq!(mesh.positions.len(), 12);
    assert_eq!(mesh.indices.len(), 6);
    let width = mesh.positions[3] - mesh.positions[0];
    let depth = mesh.positions[8] - mesh.positions[2];
    assert!((width as f64 - 0.012).abs() < 2e-8);
    assert!((depth as f64 - 0.005).abs() < 1e-9);
    assert!((width as f64 * depth as f64 - 0.00006).abs() < 2e-10);
    assert_eq!(mesh.positions, plan.clone().evaluate().positions);
}

#[test]
fn surface_depth_and_curve_admission_precede_zero_direction_refusal() {
    let base = format!("{CURVE}\n#17=IFCDIRECTION((0.,0.,0.));");
    let depth_error = lower(
        &format!("{base}\n#900=IFCSURFACEOFLINEAREXTRUSION(#13,#15,#17,0.);"),
        None,
    )
    .unwrap_err()
    .to_string();
    assert!(
        depth_error.contains("not a positive length"),
        "{depth_error}"
    );
    let direction_error = lower(
        &format!("{base}\n#900=IFCSURFACEOFLINEAREXTRUSION(#13,#15,#17,1.);"),
        None,
    )
    .unwrap_err()
    .to_string();
    assert!(direction_error.contains("zero length"), "{direction_error}");
    let curve_error = lower(&format!("{base}\n#18=IFCPOLYLINE((#10));\n#19=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#18);\n#900=IFCSURFACEOFLINEAREXTRUSION(#19,#15,#17,1.);"), None)
        .unwrap_err().to_string();
    assert!(curve_error.contains("has 1 point(s)"), "{curve_error}");
}

#[test]
fn a_missing_extruded_direction_is_refused_and_counted() {
    let run = |direction: &str| {
        let source = format!("{CURVE}\n#900=IFCSURFACEOFLINEAREXTRUSION(#13,#15,{direction},0.005);");
        let mut decoder = EntityDecoder::new(&source);
        let entity = decoder.decode_by_id(900).unwrap();
        let result = SurfaceOfLinearExtrusionProcessor::new().lower(&entity, &mut decoder, None);
        (result.map(|_| ()), decoder.refused_records())
    };
    let (control, refused) = run("#16");
    assert!(control.is_ok());
    assert_eq!(refused, 0);
    // Base and r1: `$` and `*` swept along +Z; a non-reference too.
    for direction in ["$", "*", "1."] {
        let (result, refused) = run(direction);
        assert!(result.is_err(), "{direction}: ExtrudedDirection is mandatory");
        assert_eq!(refused, 1, "{direction}");
    }
    let (result, _) = run("$");
    assert!(result.unwrap_err().to_string().contains("missing ExtrudedDirection"));
}

#[test]
fn extrusions_preserve_segment_direction_and_distinct_depths_13373() {
    use crate::processors::extrusion_params::ExtrusionParams;

    let data = "\
        #1=IFCCARTESIANPOINT((0.,0.));\
        #2=IFCCARTESIANPOINT((2.,0.));\
        #3=IFCCARTESIANPOINT((2.,1.));\
        #4=IFCPOLYLINE((#1,#2));\
        #5=IFCPOLYLINE((#3,#2));\
        #6=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4);\
        #7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#5);\
        #8=IFCCOMPOSITECURVE((#6,#7),.F.);\
        #9=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#8);\
        #10=IFCDIRECTION((0.,0.,3.));\
        #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\
        #12=IFCEXTRUDEDAREASOLIDTAPERED(#11,$,#10,5.,#11);\
        #900=IFCSURFACEOFLINEAREXTRUSION(#9,$,#10,4.);";
    let strip = lower(data, None).unwrap().evaluate();
    assert_eq!(strip.indices.len(), 12);
    assert_eq!(
        strip.positions,
        [
            0., 0., 0., 2., 0., 0., 2., 1., 0.,
            0., 0., 4., 2., 0., 4., 2., 1., 4.,
        ]
    );

    let mut decoder = EntityDecoder::new(data);
    let solid = decoder.decode_by_id(12).unwrap();
    let params = ExtrusionParams::decode(&solid, &mut decoder, "ExtrudedAreaSolidTapered").unwrap();
    assert_eq!(params.depth, 5.);
    assert_eq!(params.direction, crate::Vector3::new(0., 0., 3.));
    assert!(params.position.is_none());
}

#[test]
fn swept_parametric_curves_include_the_last_segment_and_position_13783() {
    for (shape, dims) in [("CIRCLE", "1."), ("RECTANGLE", "2.,2.")] {
        let data = format!("#1=IFCCARTESIANPOINT((4.,7.));\n#2=IFCAXIS2PLACEMENT2D(#1,$);\n\
            #3=IFC{shape}PROFILEDEF(.CURVE.,$,#2,{dims});\n#4=IFCDIRECTION((0.,0.,1.));\n\
            #900=IFCSURFACEOFLINEAREXTRUSION(#3,$,#4,2.);");
        let mesh = lower(&data, None).unwrap().evaluate();
        let n = mesh.positions.len() / 6;
        assert_eq!(mesh.indices.len(), 6 * (n - 1));
        assert_eq!(&mesh.positions[..3], &mesh.positions[3 * (n - 1)..3 * n]);
        assert_eq!(mesh.positions[3 * n + 2], 2.);
        if shape == "RECTANGLE" {
            assert_eq!(n, 5);
        } else {
            assert!(n > 5);
            for p in mesh.positions.chunks_exact(3) {
                assert!(((p[0] - 4.).hypot(p[1] - 7.) - 1.).abs() < 1e-5);
            }
        }
    }
}

#[test]
fn swept_circle_respects_requested_quality_13783() {
    use crate::{router::GeometryProcessor, TessellationQuality};
    use ifc_lite_core::IfcSchema;

    let data = "#1=IFCCIRCLEPROFILEDEF(.CURVE.,$,$,1.);
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCSURFACEOFLINEAREXTRUSION(#1,$,#2,2.);";
    let processor = SurfaceOfLinearExtrusionProcessor::new();
    let mut decoder = EntityDecoder::new(data);
    let entity = decoder.decode_by_id(3).unwrap();
    for (quality, segments) in [(TessellationQuality::Low, 16), (TessellationQuality::Medium, 36)] {
        let mesh = processor.process(&entity, &mut decoder, &IfcSchema::new(), quality).unwrap();
        assert_eq!(mesh.indices.len(), segments * 6);
        let owned = processor.lower_owned(&entity, &mut decoder, quality, None)
            .unwrap().unwrap().evaluate().unwrap();
        assert_eq!(owned.positions, mesh.positions);
        let rebased = processor.process_in_rtc_frame(
            &entity, &mut decoder, &IfcSchema::new(), quality, (1., 0., 0.),
        ).unwrap().unwrap();
        assert_eq!(rebased.indices, mesh.indices);
        assert_eq!(rebased.positions[0], 0.);
    }
}
