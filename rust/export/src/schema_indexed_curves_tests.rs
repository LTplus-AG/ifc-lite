// SPDX-License-Identifier: MPL-2.0
//! #12611, as `schema-converter-indexed-curves.test.ts`: an indexed poly curve of straight segments reaches IFC2X3 as an IfcPolyline.
use crate::step::{export_step_with_diagnostics, StepOptions};

fn model(schema: &str, data: &str) -> String {
    format!("ISO-10303-21;HEADER;FILE_SCHEMA(('{schema}'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;")
}
fn to(schema: &str) -> StepOptions {
    StepOptions {
        schema: Some(schema.into()),
        ..StepOptions::default()
    }
}
fn convert(data: &str) -> Result<(String, Vec<String>), String> {
    export_step_with_diagnostics(model("IFC4", data).as_bytes(), &to("IFC2X3"))
        .map(|(o, _, w)| (o, w))
        .map_err(|e| e.to_string())
}
fn lines(out: &str) -> Vec<String> {
    out.lines()
        .filter(|l| l.starts_with('#'))
        .map(String::from)
        .collect()
}
fn record(out: &str, id: u32) -> String {
    lines(out)
        .into_iter()
        .find(|l| l.starts_with(&format!("#{id}=")))
        .unwrap_or_default()
}
fn of_type(out: &str, ty: &str) -> Vec<String> {
    lines(out)
        .into_iter()
        .filter(|l| l.contains(&format!("={ty}(")))
        .collect()
}
fn refs(line: &str) -> Vec<u32> {
    line.split('#')
        .skip(2)
        .map(|r| {
            r.chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse()
                .unwrap()
        })
        .collect()
}
/// The coordinates of the points a polyline names, in order.
fn through(out: &str, id: u32) -> Vec<String> {
    refs(&record(out, id))
        .into_iter()
        .map(|p| {
            let r = record(out, p);
            r[r.find("((").unwrap() + 2..r.rfind("))").unwrap()].to_string()
        })
        .collect()
}

const CONTEXT: &str = "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n#4=IFCCARTESIANPOINT((0.,0.,0.));";
const SQUARE: &str = "IFCCARTESIANPOINTLIST2D(((0.,0.),(2.,0.),(2.,1.),(0.,1.)))";
fn curve(list: &str, segments: &str) -> String {
    format!("{CONTEXT}\n#10={list};\n#11=IFCINDEXEDPOLYCURVE(#10,{segments},$);\n#12=IFCSHAPEREPRESENTATION(#2,'Axis','Curve2D',(#11));")
}

#[test]
fn a_curve_with_no_segments_is_a_polyline_through_the_whole_list() {
    let (out, warnings) = convert(&curve(SQUARE, "$")).unwrap();
    assert!(
        record(&out, 11).starts_with("#11=IFCPOLYLINE((#"),
        "{}",
        record(&out, 11)
    );
    assert_eq!(through(&out, 11), ["0.,0.", "2.,0.", "2.,1.", "0.,1."]);
    assert!(!out.contains("IFCINDEXEDPOLYCURVE") && !out.contains("IFCCARTESIANPOINTLIST2D"));
    assert_eq!(record(&out, 10), "");
    assert_eq!(
        record(&out, 12),
        "#12=IFCSHAPEREPRESENTATION(#2,'Axis','Curve2D',(#11));"
    );
    assert!(warnings
        .join("\n")
        .contains("1 IfcIndexedPolyCurve(s) were written as IfcPolyline"));
}

#[test]
fn a_line_index_run_is_one_based_and_a_closed_run_names_its_first_point_again() {
    let (out, _) = convert(&curve(SQUARE, "(IFCLINEINDEX((1,2,3,4,1)))")).unwrap();
    assert_eq!(
        through(&out, 11),
        ["0.,0.", "2.,0.", "2.,1.", "0.,1.", "0.,0."]
    );
    let ids = refs(&record(&out, 11));
    assert_eq!(ids[4], ids[0]);
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 5);
}

#[test]
fn consecutive_runs_join_at_their_shared_point_and_unused_points_are_not_written() {
    let (out, _) = convert(&curve(SQUARE, "(IFCLINEINDEX((3,4)),IFCLINEINDEX((4,1)))")).unwrap();
    assert_eq!(through(&out, 11), ["2.,1.", "0.,1.", "0.,0."]);
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 4);
}

#[test]
fn a_3d_list_keeps_three_dimensions() {
    let (out, _) = convert(&curve(
        "IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,2.,3.)))",
        "(IFCLINEINDEX((1,2)))",
    ))
    .unwrap();
    assert_eq!(through(&out, 11), ["0.,0.,0.", "1.,2.,3."]);
    assert!(!out.contains("IFCCARTESIANPOINTLIST3D"));
}

#[test]
fn two_curves_over_one_list_share_points() {
    let data = format!(
        "{}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((2,3))),$);",
        curve(SQUARE, "(IFCLINEINDEX((1,2)))")
    );
    let (out, _) = convert(&data).unwrap();
    assert_eq!(through(&out, 11), ["0.,0.", "2.,0."]);
    assert_eq!(through(&out, 13), ["2.,0.", "2.,1."]);
    assert_eq!(of_type(&out, "IFCCARTESIANPOINT").len(), 4);
}

#[test]
fn a_point_list_a_curve_it_cannot_convert_still_names_is_kept_and_refused() {
    let data = format!(
        "{}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4))),$);",
        curve(SQUARE, "$")
    );
    assert_generic_list_refusal(convert(&data).unwrap_err());
}

/// The export's own refusal of the point list, which no conversion here took.
fn assert_generic_list_refusal(err: String) {
    assert!(err.contains("#10") && err.to_ascii_uppercase().contains("IFCCARTESIANPOINTLIST2D") && !err.contains("IfcArcIndex"), "{err}");
}

#[test]
fn an_arc_segment_is_refused_naming_the_segment() {
    let err = convert(&curve(SQUARE, "(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)))")).unwrap_err();
    assert!(
        err.contains("#11 (IfcIndexedPolyCurve)") && err.contains("IfcArcIndex"),
        "{err}"
    );
}

#[test]
fn an_index_outside_the_list_is_refused() {
    assert_generic_list_refusal(convert(&curve(SQUARE, "(IFCLINEINDEX((1,9)))")).unwrap_err());
}

#[test]
fn runs_that_do_not_join_are_refused() {
    assert_generic_list_refusal(convert(&curve(SQUARE, "(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4)))")).unwrap_err());
}

#[test]
fn an_ifc4_to_ifc4x3_conversion_leaves_the_curve_alone() {
    let (out, _, _) =
        export_step_with_diagnostics(model("IFC4", &curve(SQUARE, "$")).as_bytes(), &to("IFC4X3"))
            .unwrap();
    assert!(out.contains("IFCINDEXEDPOLYCURVE(#10,$,$)"));
}

#[test]
fn a_dropped_self_intersect_flag_and_tag_list_are_reported() {
    let data = curve("IFCCARTESIANPOINTLIST2D(((0.,0.),(2.,0.)),('a','b'))", "$")
        .replace("IFCINDEXEDPOLYCURVE(#10,$,$)", "IFCINDEXEDPOLYCURVE(#10,$,.F.)");
    let (out, _, warnings) =
        export_step_with_diagnostics(model("IFC4X3", &data).as_bytes(), &to("IFC2X3")).unwrap();
    assert_eq!(through(&out, 11), ["0.,0.", "2.,0."]);
    assert!(
        warnings.join("\n").contains("1 SelfIntersect flag(s) and 1 point-list TagList(s) were dropped"),
        "{warnings:?}"
    );
    // Both count as dropped values, as every other pre-pass's losses do.
    let plain = curve("IFCCARTESIANPOINTLIST2D(((0.,0.),(2.,0.)))", "$");
    let dropped = |data: &str| export_step_with_diagnostics(model("IFC4X3", data).as_bytes(), &to("IFC2X3")).unwrap().1.attribute_values_dropped;
    assert_eq!(dropped(&data), dropped(&plain) + 2);
}

#[test]
fn a_signed_index_is_the_same_index() {
    let (out, _) = convert(&curve(SQUARE, "(IFCLINEINDEX((+1,+2,3)))")).unwrap();
    assert_eq!(through(&out, 11), ["0.,0.", "2.,0.", "2.,1."]);
}

#[test]
fn a_comment_in_a_coordinate_is_read_past() {
    let (out, _) = convert(&curve("IFCCARTESIANPOINTLIST2D(((0.,0.),(/* s */2.,0.)))", "$")).unwrap();
    assert_eq!(through(&out, 11), ["0.,0.", "/* s */2.,0."]);
}

#[test]
fn comments_around_a_segment_and_between_its_indices_are_read_past() {
    let (out, _) = convert(&curve(SQUARE, "(IFCLINEINDEX/* run */((1,/* join */2,3)))")).unwrap();
    assert_eq!(through(&out, 11), ["0.,0.", "2.,0.", "2.,1."]);
}

#[test]
fn the_first_arc_curve_over_a_shared_point_list_is_named() {
    let data = format!(
        "{}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCARCINDEX((2,3,4))),$);",
        curve(SQUARE, "(IFCARCINDEX((1,2,3)))")
    );
    let err = convert(&data).unwrap_err();
    assert!(err.contains("#11 (IfcIndexedPolyCurve)"), "{err}");
}
