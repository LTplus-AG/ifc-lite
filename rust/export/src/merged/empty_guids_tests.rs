// SPDX-License-Identifier: MPL-2.0
//! `PlannerGuids` must never unify what the emit loop keeps apart (#12648). A
//! repeat it cannot see through ends in the output only when it decides a
//! container, so the verdict on a property set is checked here directly. The
//! TypeScript twin is `packages/export/src/merged-planner-guids.test.ts`.

use std::collections::{HashMap, HashSet};

use super::{GuidModel, PlannerGuids};
use crate::merged::guid::{deterministic_global_id as deterministic, Origin};
use crate::merged::plan::ModelIndex;
use crate::merged::units::resolve_model_modes;
use crate::{MergedModel, UnitReconciliation};

fn guid(label: &str) -> String {
    format!("{label:0<22}")
}

fn file(position: usize, lines: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('{}',$,'P',$,$,$,$,$,$);\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        guid(&format!("project{position}")),
        lines.join("\n"),
    )
}

#[test]
fn records_no_copy_of_a_set_the_emit_loop_withholds_with_its_unified_type() {
    // B's type unifies onto A's; its set repeats A's p2 with other content, so the emit loop keeps it apart and
    // then withholds it with the type. C's p2 set matches only that set, so the emit loop writes it apart.
    let x = "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);".to_string();
    let set = |gid: &str, member: u32| format!("#30=IFCPROPERTYSET('{}',$,'Pset_T',$,(#{member}));", guid(gid));
    let ty = format!("#40=IFCWALLTYPE('{}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);", guid("walltype"));
    let a = file(0, &[
        x.clone(),
        "#21=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('y'),$);".into(),
        set("p1", 20),
        format!("#32=IFCPROPERTYSET('{}',$,'Pset_T',$,(#21));", guid("p2")),
        ty.clone(),
    ]);
    let b = file(1, &[x.clone(), set("p2", 20), ty]);
    let c = file(2, &[x, set("p2", 20)]);
    let models: Vec<MergedModel> = [&a, &b, &c].iter().enumerate()
        .map(|(i, text)| MergedModel { content: text.as_bytes(), id: i.to_string(), included: None })
        .collect();
    let modes = resolve_model_modes(&models, UnitReconciliation::default(), 1.0);
    let origins = Origin::all(&models, &modes, "IFC4", false);
    let indexes: Vec<ModelIndex> = models.iter().map(|m| ModelIndex::build(m.content)).collect();
    let included: Vec<HashSet<u32>> = indexes.iter().map(|index| index.order.iter().copied().collect()).collect();
    let remap = HashMap::new();
    let mut planner = PlannerGuids::new(1.0);
    let mut plan = |i: usize| planner.plan(&GuidModel {
        index: &indexes[i],
        included: &included[i],
        remap: &remap,
        apart: &HashSet::new(),
        first: i == 0,
        compatible: true,
        base: i as u32 * 100,
        scale: 1.0,
        origin: &origins[i],
        salt: &models[i].id,
        schemas: ("IFC4", "IFC4"),
    });
    plan(0);
    assert_eq!(plan(1), HashMap::from([(40, 40)]));
    assert_eq!(plan(2), HashMap::new());
}

#[test]
fn uses_source_order_for_first_local_and_marks_repeated_new_global_id_unknown() {
    let run = |models_text: &[String]| {
        let models: Vec<MergedModel> = models_text.iter().enumerate()
            .map(|(i, text)| MergedModel { content: text.as_bytes(), id: i.to_string(), included: None })
            .collect();
        let modes = resolve_model_modes(&models, UnitReconciliation::default(), 1.0);
        let origins = Origin::all(&models, &modes, "IFC4", false);
        let indexes: Vec<ModelIndex> = models.iter().map(|m| ModelIndex::build(m.content)).collect();
        let included: Vec<HashSet<u32>> = indexes.iter().map(|index| index.order.iter().copied().collect()).collect();
        let remap = HashMap::new();
        let mut planner = PlannerGuids::new(1.0);
        let mut out = Vec::new();
        for i in 0..models.len() {
            out.push(planner.plan(&GuidModel {
                index: &indexes[i],
                included: &included[i],
                remap: &remap,
                apart: &HashSet::new(),
                first: i == 0,
                compatible: true,
                base: i as u32 * 100,
                scale: 1.0,
                origin: &origins[i],
                salt: &models[i].id,
                schemas: ("IFC4", "IFC4"),
            }));
        }
        out
    };

    let wall = guid("wall");
    let a = file(0, &[format!("#6=IFCWALL('{wall}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);")]);
    let b_edited_first = file(1, &[
        format!("#9=IFCWALL('{wall}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#6=IFCWALL('{wall}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);"),
    ]);
    assert_eq!(run(&[a.clone(), b_edited_first])[1], HashMap::new());

    let b_identical_first = file(1, &[
        format!("#9=IFCWALL('{wall}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);"),
        format!("#6=IFCWALL('{wall}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);"),
    ]);
    assert_eq!(run(&[a, b_identical_first])[1], HashMap::from([(9, 6)]));

    let dup = guid("dupnew");
    for lines in [
        [format!("#6=IFCWALL('{dup}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);"), format!("#9=IFCWALL('{dup}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);")],
        [format!("#9=IFCWALL('{dup}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);"), format!("#6=IFCWALL('{dup}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);")],
    ] {
        let a_dup = file(0, &lines);
        let b_repeat = file(1, &[format!("#6=IFCWALL('{dup}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);")]);
        assert_eq!(run(&[a_dup, b_repeat])[1], HashMap::new());
    }
}

/// What `PlannerGuids::plan` unifies in each model, merged in order with salts `0`, `1`, ...
fn plan_models(texts: &[String]) -> Vec<HashMap<u32, u32>> {
    let models: Vec<MergedModel> = texts.iter().enumerate()
        .map(|(i, text)| MergedModel { content: text.as_bytes(), id: i.to_string(), included: None })
        .collect();
    let modes = resolve_model_modes(&models, UnitReconciliation::default(), 1.0);
    let origins = Origin::all(&models, &modes, "IFC4", false);
    let indexes: Vec<ModelIndex> = models.iter().map(|m| ModelIndex::build(m.content)).collect();
    let included: Vec<HashSet<u32>> = indexes.iter().map(|index| index.order.iter().copied().collect()).collect();
    let remap = HashMap::new();
    let mut planner = PlannerGuids::new(1.0);
    (0..models.len()).map(|i| planner.plan(&GuidModel {
        index: &indexes[i], included: &included[i], remap: &remap, apart: &HashSet::new(), first: i == 0, compatible: true,
        base: i as u32 * 100, scale: 1.0, origin: &origins[i], salt: &models[i].id, schemas: ("IFC4", "IFC4"),
    })).collect()
}

#[test]
fn a_re_stamp_skips_a_global_id_its_model_still_writes_so_a_later_repeat_unifies_onto_that_record() {
    // B keeps its edited wall apart; its first mint candidate K is B's own #7, so the emit loop re-stamps the wall
    // past K (#12719) and C's copy of #7 unifies onto it. Recording the wall under K would keep C's copy apart.
    let wall = guid("wall");
    let k = deterministic(&format!("{wall}#1"));
    let line = |id: u32, g: &str, name: &str| format!("#{id}=IFCWALL('{g}',$,'{name}',$,$,$,$,'W-1',.STANDARD.);");
    let a = file(0, &[line(6, &wall, "Wall")]);
    let plans = plan_models(&[a.clone(), file(1, &[line(6, &wall, "Wall (edited)"), line(7, &k, "Other")]), file(2, &[line(7, &k, "Other")])]);
    assert_eq!(plans[1..], [HashMap::new(), HashMap::from([(7, 107)])]);

    // B wrote K before the re-stamp skips it: that skip is certain, so the re-stamped copy is recorded and C's
    // repeat of it unifies.
    let restamped = deterministic(&format!("{wall}#1#0"));
    let plans = plan_models(&[a, file(1, &[line(5, &k, "Other"), line(6, &wall, "Wall (edited)")]), file(2, &[line(6, &restamped, "Wall (edited)")])]);
    assert_eq!(plans[1..], [HashMap::new(), HashMap::from([(6, 106)])]);
}

#[test]
fn re_stamps_repeated_copies_in_source_order_so_a_later_repeat_binds_to_the_same_copy() {
    // B lists #9 (X) before #6 (Y): X is re-stamped J and Y is re-stamped K, as in the emit loop (#12719).
    let g = guid("wall");
    let (j, k) = (deterministic(&format!("{g}#1")), deterministic(&format!("{g}#1#0")));
    let line = |id: u32, gid: &str, name: &str| format!("#{id}=IFCWALL('{gid}',$,'{name}',$,$,$,$,'W-1',.STANDARD.);");
    let b = file(1, &[line(9, &g, "Wall X"), line(6, &g, "Wall Y"), line(10, &guid("h"), "Other")]);
    for (repeat, onto) in [(line(7, &k, "Wall Y"), 106), (line(7, &j, "Wall X"), 109)] {
        let plans = plan_models(&[file(0, &[line(6, &g, "Wall")]), b.clone(), file(2, &[repeat])]);
        assert_eq!(plans[1..], [HashMap::new(), HashMap::from([(7, onto)])]);
    }
}

#[test]
fn updates_a_kept_product_shape_on_adoption_so_later_copies_compare_against_it_13132() {
    let wall = guid("wall");
    let wall_model = |position: usize, name: &str, depth: Option<&str>| {
        let mut lines = vec![
            "#10=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
            "#11=IFCAXIS2PLACEMENT3D(#10,$,$);".into(),
            "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        ];
        if let Some(d) = depth {
            lines.extend([
                "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
                "#21=IFCDIRECTION((0.,0.,1.));".into(),
                format!("#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,{d});"),
                "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));".into(),
                "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));".into(),
            ]);
        }
        lines.push(format!("#25=IFCWALL('{wall}',$,'{name}',$,$,$,{},'W-1',.STANDARD.);", if depth.is_some() { "#24" } else { "$" }));
        file(position, &lines)
    };

    let plans_diff = plan_models(&[wall_model(0, "Wall", None), wall_model(1, "Wall", Some("3.")), wall_model(2, "Wall", Some("5."))]);
    assert_eq!(plans_diff[1..], [HashMap::from([(25, 25)]), HashMap::new()]);

    let plans_same = plan_models(&[wall_model(0, "Wall", None), wall_model(1, "Wall", Some("3.")), wall_model(2, "Wall", Some("3."))]);
    assert_eq!(plans_same[1..], [HashMap::from([(25, 25)]), HashMap::from([(25, 25)])]);

    let minted = deterministic(&format!("{wall}#1"));
    let minted_wall = |position: usize, d: &str| file(position, &[
        "#10=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#11=IFCAXIS2PLACEMENT3D(#10,$,$);".into(),
        "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
        "#21=IFCDIRECTION((0.,0.,1.));".into(),
        format!("#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,{d});"),
        "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));".into(),
        "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));".into(),
        format!("#25=IFCWALL('{minted}',$,'Wall (edited)',$,$,$,#24,'W-1',.STANDARD.);"),
    ]);

    for (matches, d_depth) in [(false, "5."), (true, "3.")] {
        for use_minted in [false, true] {
            let d = if use_minted { minted_wall(3, d_depth) } else { wall_model(3, "Wall (edited)", Some(d_depth)) };
            let plans = plan_models(&[
                wall_model(0, "Wall", Some("1.")),
                wall_model(1, "Wall (edited)", None),
                wall_model(2, "Wall (edited)", Some("3.")),
                d,
            ]);
            let expected = if matches { HashMap::from([(25, 125)]) } else { HashMap::new() };
            assert_eq!(plans[1..], [HashMap::new(), HashMap::from([(25, 125)]), expected]);
        }
    }
}

#[test]
fn refuses_shape_adoption_when_placement_frames_differ_13132() {
    let wall = guid("wall");
    let wall_model = |position: usize, point: &str, depth: Option<&str>, unset_placement: bool, empty_reps: bool| {
        let mut lines = vec![
            "#10=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
            "#11=IFCAXIS2PLACEMENT3D(#10,$,$);".into(),
            "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
            format!("#17=IFCCARTESIANPOINT(({point}));"),
            "#18=IFCAXIS2PLACEMENT3D(#17,$,$);".into(),
            "#19=IFCLOCALPLACEMENT($,#18);".into(),
        ];
        let rep_slot = if empty_reps {
            lines.push("#24=IFCPRODUCTDEFINITIONSHAPE($,$,());".into());
            "#24"
        } else if let Some(d) = depth {
            lines.extend([
                "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
                "#21=IFCDIRECTION((0.,0.,1.));".into(),
                format!("#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,{d});"),
                "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));".into(),
                "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));".into(),
            ]);
            "#24"
        } else {
            "$"
        };
        let place_slot = if unset_placement { "$" } else { "#19" };
        lines.push(format!("#25=IFCWALL('{wall}',$,'Wall',$,$,{place_slot},{rep_slot},'W-1',.STANDARD.);"));
        file(position, &lines)
    };

    let plans_mismatch = plan_models(&[
        wall_model(0, "1.,0.,0.", None, false, false),
        wall_model(1, "1.,0.,0.", Some("3."), true, false),
        wall_model(2, "1.,0.,0.", Some("5."), false, false),
        wall_model(3, "1.,0.,0.", Some("7."), false, false),
    ]);
    assert_eq!(plans_mismatch[1..], [HashMap::from([(25, 25)]), HashMap::from([(25, 25)]), HashMap::new()]);

    let plans_identity = plan_models(&[
        wall_model(0, "0.,0.,0.", None, false, false),
        wall_model(1, "1.,0.,0.", Some("3."), true, false),
        wall_model(2, "0.,0.,0.", Some("5."), false, false),
    ]);
    assert_eq!(plans_identity[1..], [HashMap::from([(25, 25)]), HashMap::new()]);

    let plans_empty_rep = plan_models(&[
        wall_model(0, "1.,0.,0.", None, false, false),
        wall_model(1, "1.,0.,0.", None, false, true),
        wall_model(2, "1.,0.,0.", Some("5."), false, false),
    ]);
    assert_eq!(plans_empty_rep[1..], [HashMap::from([(25, 25)]), HashMap::from([(25, 25)])]);
}
