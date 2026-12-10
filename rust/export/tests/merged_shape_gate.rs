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
const WALL_TYPE: &str = "2nZ2y9nY9FExK3Wg9nLvXP";

/// A project with a placed, shaped wall; `point` is the wall's placement
/// origin, `depth` its extrusion depth, `slots` its placement and shape.
fn model(point: &str, depth: &str, slots: &str) -> String {
    typed(point, depth, slots, "2.")
}

/// [`model`] with a wall type whose representation map extrudes `map_depth`.
fn typed(point: &str, depth: &str, slots: &str, map_depth: &str) -> String {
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
        format!("#30=IFCEXTRUDEDAREASOLID(#20,#11,#21,{map_depth});"),
        "#31=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#30));".into(),
        "#32=IFCREPRESENTATIONMAP(#11,#31);".into(),
        format!("#33=IFCWALLTYPE('{WALL_TYPE}',$,'T',$,$,$,(#32),$,$,.STANDARD.);"),
    ];
    file(&lines)
}

fn file(lines: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n")
    )
}

fn placed() -> String {
    model("1.,0.,0.", "3.", "#19,#24")
}

fn merge_many(inputs: &[&str], opts: &MergedOptions, ty: &str) -> (String, Vec<String>, Vec<String>, usize) {
    let models: Vec<MergedModel> = inputs.iter().enumerate()
        .map(|(i, text)| MergedModel { content: text.as_bytes(), id: format!("m{i}"), included: None })
        .collect();
    let (out, stats) = export_merged_models(&models, opts);
    let mut scanner = EntityScanner::new(&out);
    let records = std::iter::from_fn(|| scanner.next_entity())
        .filter(|(_, keyword, _, _)| keyword.eq_ignore_ascii_case(ty))
        .map(|(_, _, start, end)| out[start..end].to_string())
        .collect();
    let warnings = stats.warnings.into_iter().filter(|w| w.contains("(#12648)")).collect();
    let dropped = stats.dropped_container_count;
    (out, records, warnings, dropped)
}

/// The written records of `ty`, and the merge's #12648 warnings.
fn merge_of(a: &str, b: &str, ty: &str) -> (Vec<String>, Vec<String>) {
    let (_, records, warnings, _) = merge_many(&[a, b], &MergedOptions { schema: Some("IFC4".into()), ..Default::default() }, ty);
    (records, warnings)
}

fn merge(a: &str, b: &str) -> (Vec<String>, Vec<String>) {
    merge_of(a, b, "IFCWALL")
}

fn kept_apart(warnings: &[String]) -> bool {
    kept_apart_named(warnings, WALL)
}

fn kept_apart_named(warnings: &[String], guid: &str) -> bool {
    warnings.iter().any(|w| w.starts_with("1 record(s) repeat an earlier model's GlobalId") && w.ends_with(guid))
}

#[test]
fn a_wall_whose_only_edit_is_a_moved_placement_point_is_kept_apart() {
    let (walls, warnings) = merge(&placed(), &model("2.,0.,0.", "3.", "#19,#24"));
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert!(kept_apart(&warnings), "{warnings:?}");
}

#[test]
fn compares_shape_after_cross_schema_wall_normalization_12720() {
    let modern = placed().replace(",'W-1',.STANDARD.);", ",'W-1',$);");
    for (point, count) in [("1.,0.,0.", 1), ("2.,0.,0.", 2)] {
        let legacy = model(point, "3.", "#19,#24")
            .replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC2X3'));")
            .replace(",'W-1',.STANDARD.);", ",'W-1');");
        let (walls, warnings) = merge(&modern, &legacy);
        assert_eq!(walls.len(), count, "{walls:?}");
        assert_eq!(kept_apart(&warnings), count == 2, "{warnings:?}");
    }
}

#[test]
fn a_wall_whose_only_edit_moved_a_parent_placement_no_product_owns_is_kept_apart() {
    let between = |z: &str| placed().replace(
        "#19=IFCLOCALPLACEMENT(#14,#18);",
        &format!("#19=IFCLOCALPLACEMENT(#42,#18);\n#42=IFCLOCALPLACEMENT(#14,#43);\n#43=IFCAXIS2PLACEMENT3D(#44,$,$);\n#44=IFCCARTESIANPOINT((0.,0.,{z}));"),
    );
    let (walls, warnings) = merge(&between("0."), &between("3."));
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

#[test]
fn a_wall_type_whose_only_edit_is_its_representation_map_is_kept_apart() {
    let (types, warnings) = merge_of(&placed(), &typed("1.,0.,0.", "3.", "#19,#24", "5."), "IFCWALLTYPE");
    assert_eq!(types.len(), 2, "{types:?}");
    assert!(kept_apart_named(&warnings, WALL_TYPE), "{warnings:?}");
}

#[test]
fn a_wall_whose_mesh_is_past_the_key_budget_still_unifies_with_its_copy() {
    let points: Vec<String> = (0..100_000).map(|n| format!("({n}.,1.,2.)")).collect();
    let lines = [
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".to_string(),
        "#2=IFCUNITASSIGNMENT((#1));".into(),
        "#10=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#11=IFCAXIS2PLACEMENT3D(#10,$,$);".into(),
        "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#13=IFCPROJECT('0YvctVUKr0kugbFTf53O9P',$,'Project',$,$,$,$,(#12),#2);".into(),
        format!("#20=IFCCARTESIANPOINTLIST3D(({}));", points.join(",")),
        "#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,3)),$);".into(),
        "#22=IFCSHAPEREPRESENTATION(#12,'Body','Tessellation',(#21));".into(),
        "#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));".into(),
        format!("#25=IFCWALL('{WALL}',$,'Wall',$,$,$,#23,'W-1',.STANDARD.);"),
    ];
    let meshed = file(&lines);
    let (walls, warnings) = merge(&meshed, &meshed);
    assert_eq!(walls.len(), 1, "a big mesh is not an edit");
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn walls_still_unify_when_only_the_site_moved_or_the_context_precision_changed() {
    let moved_site = placed().replace(
        "#14=IFCLOCALPLACEMENT($,#11);",
        "#14=IFCLOCALPLACEMENT($,#40);\n#40=IFCAXIS2PLACEMENT3D(#41,$,$);\n#41=IFCCARTESIANPOINT((0.,0.,3.));",
    );
    let finer = placed().replace("1.E-05", "1.E-06");
    for other in [moved_site, finer] {
        assert_ne!(other, placed());
        let (walls, warnings) = merge(&placed(), &other);
        assert_eq!(walls.len(), 1, "{walls:?}");
        assert!(warnings.is_empty(), "{warnings:?}");
    }
}

fn storey_model(storey_guid: &str, storey_name: &str, elevation: &str, point: &str, depth: Option<&str>) -> String {
    let slots = if depth.is_some() { "#19,#24" } else { "#19,$" };
    let base = model(point, depth.unwrap_or("3."), slots)
        .replace(",(#25),#15);", ",(#25),#36);");
    let extra = format!(
        "#35=IFCLOCALPLACEMENT(#14,#11);\n\
         #36=IFCBUILDINGSTOREY('{storey_guid}',$,'{storey_name}',$,$,#35,$,$,.ELEMENT.,{elevation});\n\
         #37=IFCRELAGGREGATES('{}R',$,$,$,#15,(#36));",
        &storey_guid[..21],
    );
    base.replace("ENDSEC;\nEND-ISO-10303-21;", &format!("{extra}\nENDSEC;\nEND-ISO-10303-21;"))
}

#[test]
fn third_copy_compares_against_adopted_shape_13132() {
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let a = model("1.,0.,0.", "3.", "#19,$");
    let b = model("1.,0.,0.", "3.", "#19,#24");
    let c5 = model("1.,0.,0.", "5.", "#19,#24");
    let (out, walls, warnings, _) = merge_many(&[&a, &b, &c5], &opts, "IFCWALL");
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert!(kept_apart(&warnings), "{warnings:?}");
    assert!(out.contains("IFCEXTRUDEDAREASOLID(#20,#11,#21,5.)") || out.contains(",5.);"), "{out}");

    let (_, unified, u_warn, _) = merge_many(&[&a, &b, &b], &opts, "IFCWALL");
    assert_eq!(unified.len(), 1, "{unified:?}");
    assert!(u_warn.is_empty(), "{u_warn:?}");
}

#[test]
fn third_copy_compares_against_adopted_placement_13132() {
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let a = model("1.,0.,0.", "3.", "$,$");
    let b = model("1.,0.,0.", "3.", "#19,#24");
    let c_moved = model("2.,0.,0.", "3.", "#19,#24");
    let (_, walls, warnings, _) = merge_many(&[&a, &b, &c_moved], &opts, "IFCWALL");
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert!(kept_apart(&warnings), "{warnings:?}");

    let (_, same, s_warn, _) = merge_many(&[&a, &b, &b], &opts, "IFCWALL");
    assert_eq!(same.len(), 1, "{same:?}");
    assert!(s_warn.is_empty(), "{s_warn:?}");
}

#[test]
fn drop_planner_and_emit_agree_on_adopted_shape_13132() {
    let opts = MergedOptions { schema: Some("IFC4".into()), drop_empty_containers: true, ..Default::default() };
    let storey_a = "1VQ9wAx1j4Bh3OB5NYQuh1";
    let storey_c = "1VQ9wAx1j4Bh3OB5NYQuh3";
    let a = storey_model(storey_a, "Level 1", "0.", "1.,0.,0.", None);
    let b = storey_model(storey_a, "Level 1", "0.", "1.,0.,0.", Some("3."));
    let c5 = storey_model(storey_c, "Level 3", "10.", "1.,0.,0.", Some("5."));
    let (out, walls, warnings, dropped) = merge_many(&[&a, &b, &c5], &opts, "IFCWALL");
    assert_eq!(dropped, 0);
    assert_eq!(walls.len(), 2, "{walls:?}");
    assert_eq!(out.matches("=IFCBUILDINGSTOREY(").count(), 2);
    assert!(kept_apart(&warnings), "{warnings:?}");

    let c3 = storey_model(storey_c, "Level 3", "10.", "1.,0.,0.", Some("3."));
    let (out_u, walls_u, warn_u, dropped_u) = merge_many(&[&a, &b, &c3], &opts, "IFCWALL");
    assert_eq!(dropped_u, 1);
    assert_eq!(walls_u.len(), 1, "{walls_u:?}");
    assert_eq!(out_u.matches("=IFCBUILDINGSTOREY(").count(), 1);
    assert!(warn_u.is_empty(), "{warn_u:?}");
}

#[test]
fn refuses_placement_mismatch_adoption_leaves_slot_unset_for_later_copy_13132() {
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let a = model("1.,0.,0.", "3.", "#19,$");
    let b_unset = model("1.,0.,0.", "3.", "$,#24");
    let c5 = model("1.,0.,0.", "5.", "#19,#24");
    let d7 = model("1.,0.,0.", "7.", "#19,#24");
    let (_, walls_abc, warn_abc, _) = merge_many(&[&a, &b_unset, &c5], &opts, "IFCWALL");
    assert_eq!(walls_abc.len(), 1, "{walls_abc:?}");
    assert!(warn_abc.is_empty(), "{warn_abc:?}");
    let (_, walls_abcd, warn_abcd, _) = merge_many(&[&a, &b_unset, &c5, &d7], &opts, "IFCWALL");
    assert_eq!(walls_abcd.len(), 2, "{walls_abcd:?}");
    assert!(kept_apart(&warn_abcd), "{warn_abcd:?}");

    let a_origin = model("0.,0.,0.", "3.", "#19,$");
    let c0_5 = model("0.,0.,0.", "5.", "#19,#24");
    let (_, walls_origin, warn_origin, _) = merge_many(&[&a_origin, &b_unset, &c0_5], &opts, "IFCWALL");
    assert_eq!(walls_origin.len(), 2, "{walls_origin:?}");
    assert!(kept_apart(&warn_origin), "{warn_origin:?}");

    let b_moved_site = model("1.,0.,0.", "3.", "#19,#24").replace(
        "#14=IFCLOCALPLACEMENT($,#11);",
        "#14=IFCLOCALPLACEMENT($,#40);\n#40=IFCAXIS2PLACEMENT3D(#41,$,$);\n#41=IFCCARTESIANPOINT((0.,0.,3.));",
    );
    let (_, walls_site, warn_site, _) = merge_many(&[&a, &b_moved_site, &c5], &opts, "IFCWALL");
    assert_eq!(walls_site.len(), 1, "{walls_site:?}");
    assert!(warn_site.is_empty(), "{warn_site:?}");
    let (_, walls_site_4, warn_site_4, _) = merge_many(&[&a, &b_moved_site, &c5, &d7], &opts, "IFCWALL");
    assert_eq!(walls_site_4.len(), 2, "{walls_site_4:?}");
    assert!(kept_apart(&warn_site_4), "{warn_site_4:?}");

    let drop_opts = MergedOptions { schema: Some("IFC4".into()), drop_empty_containers: true, ..Default::default() };
    let storey_a = "1VQ9wAx1j4Bh3OB5NYQuh1";
    let storey_c = "1VQ9wAx1j4Bh3OB5NYQuh3";
    let storey_d = "1VQ9wAx1j4Bh3OB5NYQuh4";
    let sa = storey_model(storey_a, "Level 1", "0.", "1.,0.,0.", None);
    let sb = storey_model(storey_a, "Level 1", "0.", "1.,0.,0.", Some("3.")).replace("#19,#24", "$,#24");
    let sc = storey_model(storey_c, "Level 3", "10.", "1.,0.,0.", Some("5."));
    let sd = storey_model(storey_d, "Level 4", "20.", "1.,0.,0.", Some("7."));
    let (out_d3, walls_d3, warn_d3, dropped_d3) = merge_many(&[&sa, &sb, &sc], &drop_opts, "IFCWALL");
    assert_eq!(dropped_d3, 1);
    assert_eq!(walls_d3.len(), 1, "{walls_d3:?}");
    assert_eq!(out_d3.matches("=IFCBUILDINGSTOREY(").count(), 1);
    assert!(warn_d3.is_empty(), "{warn_d3:?}");

    let (out_d4, walls_d4, warn_d4, dropped_d4) = merge_many(&[&sa, &sb, &sc, &sd], &drop_opts, "IFCWALL");
    assert_eq!(dropped_d4, 1);
    assert_eq!(walls_d4.len(), 2, "{walls_d4:?}");
    assert_eq!(out_d4.matches("=IFCBUILDINGSTOREY(").count(), 2);
    assert!(kept_apart(&warn_d4), "{warn_d4:?}");
}
