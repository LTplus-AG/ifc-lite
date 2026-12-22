// SPDX-License-Identifier: MPL-2.0
//! #14048: the plan executor's duplicate-set-name check over patched objects.
//! A relationship can attach a whole list of sets at once (IFC4's
//! `IfcPropertySetDefinitionSet`) to many objects, so a short file can name
//! objects × sets pairs. Within the check's work budget every duplicate is
//! reported. Past it, the relationship gets one finding and its pairs are not
//! walked.

use ifc_lite_export::plan::{execute, Disposition, ExportPlan, ObjectRef, Patch};

const FIRST_WALL: u32 = 1000;
const FIRST_SET: u32 = 5000;
const REL: u32 = 9000;

fn gid(n: u32) -> String {
    format!("'{n:0>22}'")
}

/// `walls` walls, `sets` property sets all named `Pset_WallCommon`, and one
/// relationship attaching every set to every wall.
fn model(walls: u32, sets: u32) -> Vec<u8> {
    let mut text = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#100),#50);\n\
         #50=IFCUNITASSIGNMENT((#51));\n#51=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #100=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#101,$);\n\
         #101=IFCAXIS2PLACEMENT3D(#102,$,$);\n#102=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);\n",
    );
    let wall_ids: Vec<String> = (FIRST_WALL..FIRST_WALL + walls).map(|id| format!("#{id}")).collect();
    let set_ids: Vec<String> = (FIRST_SET..FIRST_SET + sets).map(|id| format!("#{id}")).collect();
    for id in FIRST_WALL..FIRST_WALL + walls {
        text += &format!("#{id}=IFCWALL({},$,'Wall',$,$,$,$,$,$);\n", gid(id));
    }
    for id in FIRST_SET..FIRST_SET + sets {
        text += &format!("#{id}=IFCPROPERTYSET({},$,'Pset_WallCommon',$,(#30));\n", gid(id));
    }
    text += &format!(
        "#{REL}=IFCRELDEFINESBYPROPERTIES({},$,$,$,({}),IFCPROPERTYSETDEFINITIONSET(({})));\n",
        gid(REL),
        wall_ids.join(","),
        set_ids.join(",")
    );
    text += "ENDSEC;\nEND-ISO-10303-21;\n";
    text.into_bytes()
}

/// Rename every wall, then return the duplicate-set check's findings.
fn duplicate_set_findings(walls: u32, sets: u32) -> Vec<(Option<u32>, String)> {
    let dispositions = (FIRST_WALL..FIRST_WALL + walls)
        .map(|id| {
            let mut patch = Patch::default();
            patch.name = Some(format!("Wall {id}"));
            (ObjectRef::Id(id), Disposition::Patch(patch))
        })
        .collect();
    let plan = ExportPlan::new(dispositions);
    let report = execute(&model(walls, sets), &plan, Vec::new()).expect("the plan executes");
    assert_eq!(report.patched, walls as usize, "{:?}", report.refusals);
    report
        .findings
        .into_iter()
        .filter(|f| f.message.contains("property/quantity sets") || f.message.contains("duplicate set name"))
        .map(|f| (f.express_id, f.message))
        .collect()
}

#[test]
fn issue_14048_a_set_list_on_many_patched_objects_is_checked_within_a_work_budget() {
    let within = duplicate_set_findings(3, 3);
    let expected: Vec<(Option<u32>, String)> = (FIRST_WALL..FIRST_WALL + 3)
        .flat_map(|wall| {
            [(FIRST_SET, FIRST_SET + 1), (FIRST_SET + 1, FIRST_SET + 2)].map(|(a, b)| {
                (Some(wall), format!("#{wall} carries two property/quantity sets named 'Pset_WallCommon': #{a} and #{b}"))
            })
        })
        .collect();
    assert_eq!(within, expected);

    // 1001 walls × 1001 sets is past the 1,000,000-pair budget: one finding
    // on the relationship instead of a million pairs and findings.
    let past = duplicate_set_findings(1001, 1001);
    assert!(past.len() <= 1, "{} findings, the first {:?}", past.len(), past.first());
    assert_eq!(
        past,
        [(
            Some(REL),
            format!(
                "#{REL} attaches 1001 sets to 1001 objects, past the duplicate set name check's work budget; its sets were not compared"
            )
        )]
    );
}
