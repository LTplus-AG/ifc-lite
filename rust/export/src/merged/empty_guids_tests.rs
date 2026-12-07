// SPDX-License-Identifier: MPL-2.0
//! `PlannerGuids` must never unify what the emit loop keeps apart (#12648). A
//! repeat it cannot see through ends in the output only when it decides a
//! container, so the verdict on a property set is checked here directly. The
//! TypeScript twin is `packages/export/src/merged-planner-guids.test.ts`.

use std::collections::{HashMap, HashSet};

use super::{GuidModel, PlannerGuids};
use crate::merged::guid::Origin;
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
