// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A later product that repeats an earlier model's GlobalId with the same own
//! attributes but a moved placement or an edited shape is kept apart (#13040).
//! Before, both slots were positions in the content key, so the copy unified
//! and the edit was lost. The twin of
//! `packages/export/src/merged-exporter.shape-content.test.ts`.

use ifc_lite_core::EntityScanner;
use ifc_lite_export::{export_merged_models, MergedModel, MergedOptions};

const WALL: &str = "3nZ2y9nY9FExK3Wg9nLvXP";

/// A project with a placed, shaped wall; `point` is the wall's placement
/// origin, `depth` its extrusion depth, `slots` its placement and shape.
fn model(point: &str, depth: &str, slots: &str) -> String {
    let lines = [
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".to_string(),
        "#2=IFCUNITASSIGNMENT((#1));".into(),
        "#10=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#11=IFCAXIS2PLACEMENT3D(#10,$,$);".into(),
        "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#13=IFCPROJECT('0YvctVUKr0kugbFTf53O9P',$,'Project',$,$,$,$,(#12),#2);".into(),
        "#14=IFCLOCALPLACEMENT($,#11);".into(),
        "#15=IFCSITE('2VQ9wAx1j4Bh3OB5NYQuhP',$,'Site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);".into(),
        "#16=IFCRELAGGREGATES('0ZsGd6uYf2HPuYZp2ZqN2P',$,$,$,#13,(#15));".into(),
        format!("#17=IFCCARTESIANPOINT(({point}));"),
        "#18=IFCAXIS2PLACEMENT3D(#17,$,$);".into(),
        "#19=IFCLOCALPLACEMENT(#14,#18);".into(),
        "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
        "#21=IFCDIRECTION((0.,0.,1.));".into(),
        format!("#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,{depth});"),
        "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));".into(),
        "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));".into(),
        format!("#25=IFCWALL('{WALL}',$,'Wall',$,$,{slots},'W-1',.STANDARD.);"),
        "#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0eKc5f9Tb5bO6RH0q7mB1P',$,$,$,(#25),#15);".into(),
    ];
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n")
    )
}

fn placed() -> String {
    model("1.,0.,0.", "3.", "#19,#24")
}

/// The written walls, and the merge's #12648 warnings.
fn merge(a: &str, b: &str) -> (Vec<String>, Vec<String>) {
    let models = [
        MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: b.as_bytes(), id: "b".into(), included: None },
    ];
    let (out, stats) = export_merged_models(&models, &MergedOptions { schema: Some("IFC4".into()), ..Default::default() });
    let mut scanner = EntityScanner::new(&out);
    let walls = std::iter::from_fn(|| scanner.next_entity())
        .filter(|(_, keyword, _, _)| keyword.eq_ignore_ascii_case("IFCWALL"))
        .map(|(_, _, start, end)| out[start..end].to_string())
        .collect();
    (walls, stats.warnings.into_iter().filter(|w| w.contains("(#12648)")).collect())
}

fn kept_apart(warnings: &[String]) -> bool {
    warnings.iter().any(|w| w.starts_with("1 record(s) repeat an earlier model's GlobalId") && w.ends_with(WALL))
}

#[test]
fn a_wall_whose_only_edit_is_a_moved_placement_point_is_kept_apart() {
    let (walls, warnings) = merge(&placed(), &model("2.,0.,0.", "3.", "#19,#24"));
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert!(kept_apart(&warnings), "{warnings:?}");
}

#[test]
fn a_wall_whose_only_edit_is_a_deeper_extrusion_is_kept_apart() {
    let (walls, warnings) = merge(&placed(), &model("1.,0.,0.", "4.", "#19,#24"));
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert!(kept_apart(&warnings), "{warnings:?}");
}

#[test]
fn an_unedited_wall_respelled_still_unifies() {
    let (walls, warnings) = merge(&placed(), &model("1.0E0, 0. ,/* x */ 0.", "3.000", "#19,#24"));
    assert_eq!(walls.len(), 1, "{walls:?}");
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_wall_with_no_placement_or_shape_on_one_side_still_unifies() {
    for (a, b) in [(placed(), model("1.,0.,0.", "3.", "$,$")), (model("2.,0.,0.", "4.", "$,$"), placed())] {
        let (walls, warnings) = merge(&a, &b);
        assert_eq!(walls.len(), 1, "{walls:?}");
        assert!(warnings.is_empty(), "{warnings:?}");
    }
}
