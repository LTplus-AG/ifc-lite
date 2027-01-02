// SPDX-License-Identifier: MPL-2.0

//! #14891 (comment 2): native STEP retention checks matching the #15418
//! visible-only regression fixtures (`packages/export/src/shared-pset-copy-on-write.test.ts`).
//!
//! 1. `export_step_with_log` refuses `StepOptions::included` (`InvalidInput`),
//!    so single-model mutation-log exports never omit an edited non-deleted owner.
//! 2. `export_merged_models_with_logs` bakes each mutated model in full and
//!    then applies `MergedModel::included` via forward `#`-reference closure:
//!    unreferenced property and quantity members of omitted owners are dropped,
//!    while members still reached by an emitted record (including through a
//!    nested `IfcComplexProperty`) are kept.
//! 3. Full edited `export_step_with_log` preserves already unreferenced source
//!    properties.

use std::collections::{BTreeMap, HashSet};
use std::io::ErrorKind;

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog,
    StepOptions,
};
use serde_json::json;

const WALL_A: u32 = 20;
const WALL_B: u32 = 21;
const WALL_C: u32 = 22;

const SHARED_PSET_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('shared-pset.ifc','2026-09-25T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,$,$,$,$);
#21=IFCWALL('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,$,$,$,$);
#22=IFCWALL('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('B1',$,IFCLABEL('b1'),$);
#31=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);
#32=IFCPROPERTYENUMERATION('FireClassEnum',(IFCLABEL('A'),IFCLABEL('B')),$);
#33=IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#32);
#34=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$);
#35=IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$);
#36=IFCPROPERTYSINGLEVALUE('C1',$,IFCLABEL('c1'),$);
#37=IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#36));
#38=IFCPROPERTYREFERENCEVALUE('Doc',$,$,#39);
#39=IFCDOCUMENTREFERENCE('http://example.org/spec',$,'Spec',$,$);
#40=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A60',$,'Custom_B',$,(#30,#31,#33,#34,#35,#37,#38));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20,#21,#22),#40);
ENDSEC;
END-ISO-10303-21;
";

fn space_reference_source() -> String {
    SHARED_PSET_IFC
        .replace(
            "#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,$,$,$,$);",
            "#20=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,$,$,$,.ELEMENT.,$,$);",
        )
        .replace(
            "#21=IFCWALL('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,$,$,$,$);",
            "#21=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,$,$,$,.ELEMENT.,$,$);",
        )
        .replace(
            "#22=IFCWALL('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,$,$,$,$);",
            "#22=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,$,$,$,.ELEMENT.,$,$);",
        )
        .replace("'B1',$,IFCLABEL('b1')", "'Reference',$,IFCLABEL('old')")
}

fn append_records(source: &str, extra: &str) -> String {
    source.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        &format!("{extra}\nENDSEC;\nEND-ISO-10303-21;"),
    )
}

fn parse_records(step: &str) -> BTreeMap<u32, (String, String)> {
    step.lines()
        .filter_map(|line| {
            let rest = line.strip_prefix('#')?;
            let (id_str, rhs) = rest.split_once('=')?;
            let id = id_str.parse::<u32>().ok()?;
            let (ty, body) = rhs.split_once('(')?;
            let args = body.strip_suffix(");")?;
            Some((id, (ty.to_string(), args.to_string())))
        })
        .collect()
}

fn assert_no_dangling_refs(step: &str, recs: &BTreeMap<u32, (String, String)>) {
    let defined: HashSet<u32> = recs.keys().copied().collect();
    for (id, (_, args)) in recs {
        for part in args.split('#').skip(1) {
            let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
            if digits.is_empty() {
                continue;
            }
            let target: u32 = digits.parse().expect("digits fit u32");
            assert!(
                defined.contains(&target),
                "record #{id} references missing #{target} in:\n{step}"
            );
        }
    }
}

fn find_owner_rel_for_set(
    recs: &BTreeMap<u32, (String, String)>,
    owner: u32,
    set_name: &str,
) -> (u32, u32) {
    let owner_needle = format!(",(#{owner}),#");
    let name_needle = format!(",'{set_name}',");
    for (&rel_id, (ty, args)) in recs {
        if ty != "IFCRELDEFINESBYPROPERTIES" {
            continue;
        }
        let Some((_, tail)) = args.split_once(&owner_needle) else {
            continue;
        };
        let Ok(set_id) = tail.parse::<u32>() else {
            continue;
        };
        if let Some((set_ty, set_args)) = recs.get(&set_id) {
            if (set_ty == "IFCPROPERTYSET" || set_ty == "IFCELEMENTQUANTITY")
                && set_args.contains(&name_needle)
            {
                return (rel_id, set_id);
            }
        }
    }
    panic!("no IFCRELDEFINESBYPROPERTIES for #{owner} -> '{set_name}'");
}

fn set_member_ids(recs: &BTreeMap<u32, (String, String)>, set_id: u32) -> Vec<u32> {
    let (_, args) = recs.get(&set_id).expect("set record exists");
    let start = args.rfind('(').expect("member list starts with '('");
    let list = args[start + 1..].strip_suffix(')').expect("member list ends with ')'");
    list.split(',')
        .filter_map(|item| item.trim().strip_prefix('#')?.parse::<u32>().ok())
        .collect()
}

fn export_merged_subset(
    source: &str,
    mutations: serde_json::Value,
    set_name: &str,
    extra_roots: &[u32],
) -> (String, BTreeMap<u32, (String, String)>, u32) {
    let log = MutationLog::from_json(&json!({ "mutations": mutations }).to_string())
        .expect("mutation log parses");
    let (baked, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("full bake succeeds");
    let baked_recs = parse_records(&baked);
    let (wall_b_rel, wall_b_set) = find_owner_rel_for_set(&baked_recs, WALL_B, set_name);
    let mut included = vec![1, WALL_B, wall_b_rel];
    included.extend_from_slice(extra_roots);
    let model = MergedModel {
        content: source.as_bytes(),
        id: "shared".into(),
        included: Some(included),
    };
    let (merged, stats) =
        export_merged_models_with_logs(&[model], &[Some(&log)], &MergedOptions::default())
            .expect("merged subset export succeeds");
    assert!(stats.warnings.is_empty(), "unexpected warnings: {:?}", stats.warnings);
    let recs = parse_records(&merged);
    assert_no_dangling_refs(&merged, &recs);
    (merged, recs, wall_b_set)
}

#[test]
fn single_model_log_export_refuses_included_filter_14891() {
    let source = space_reference_source();
    let log = MutationLog::from_json(
        &json!({
            "mutations": [
                { "type": "DELETE_PROPERTY", "entityId": WALL_A, "psetName": "Custom_B", "propName": "Range" },
                { "type": "UPDATE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Reference", "newValue": "only-b", "valueType": 5 }
            ]
        })
        .to_string(),
    )
    .expect("mutation log parses");
    let opts = StepOptions { included: Some(vec![1, WALL_B]), ..StepOptions::default() };
    let err = export_step_with_log(source.as_bytes(), &opts, &log)
        .expect_err("single-model log export refuses `included`");
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
}

#[test]
fn merged_subset_drops_old_property_members_of_omitted_owner_14891() {
    let source = space_reference_source();
    let (merged, recs, set_id) = export_merged_subset(
        &source,
        json!([
            { "type": "DELETE_PROPERTY", "entityId": WALL_A, "psetName": "Custom_B", "propName": "Range" },
            { "type": "UPDATE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Reference", "newValue": "only-b", "valueType": 5 },
            { "type": "DELETE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Layers" }
        ]),
        "Custom_B",
        &[],
    );
    assert!(!recs.contains_key(&WALL_A) && !recs.contains_key(&WALL_C), "omitted owners leaked:\n{merged}");
    let leaked: Vec<u32> = [30, 31, 40, 41].into_iter().filter(|id| recs.contains_key(id)).collect();
    assert!(leaked.is_empty(), "orphaned source property members leaked {leaked:?}:\n{merged}");
    assert_eq!(recs.get(&34).map(|(ty, _)| ty.as_str()), Some("IFCPROPERTYBOUNDEDVALUE"));
    let members: Vec<&str> = set_member_ids(&recs, set_id)
        .into_iter()
        .map(|id| recs.get(&id).expect("member exists").1.as_str())
        .collect();
    assert!(
        members.iter().any(|args| args.starts_with("'Reference',$,IFCLABEL('only-b'),")),
        "expected updated Reference on WALL_B: {members:?}"
    );
    assert!(
        !members.iter().any(|args| args.starts_with("'Layers',")),
        "deleted Layers should be absent: {members:?}"
    );
}

#[test]
fn merged_subset_keeps_nested_candidate_only_when_reachable_14891() {
    for reachable in [false, true] {
        let mut source = space_reference_source()
            .replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
        let extra_roots: &[u32] = if reachable {
            source = append_records(
                &source,
                "#42=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#37));\n\
                 #43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Kept',$,(#42));\n\
                 #44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);",
            );
            &[44]
        } else {
            &[]
        };
        let (merged, recs, set_id) = export_merged_subset(
            &source,
            json!([
                { "type": "DELETE_PROPERTY", "entityId": WALL_A, "psetName": "Custom_B", "propName": "Range" },
                { "type": "UPDATE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Reference", "newValue": "only-b", "valueType": 5 },
                { "type": "DELETE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Layers" },
                { "type": "DELETE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "Nested" }
            ]),
            "Custom_B",
            extra_roots,
        );
        let members: Vec<&str> = set_member_ids(&recs, set_id)
            .into_iter()
            .map(|id| recs.get(&id).expect("member exists").1.as_str())
            .collect();
        assert!(members.iter().any(|args| args.starts_with("'Reference',$,IFCLABEL('only-b'),")));
        assert!(!members.iter().any(|args| args.starts_with("'Nested',")));
        if reachable {
            assert!(recs.get(&42).expect("#42 kept").1.contains("(#37)"));
        }
        let kept: Vec<u32> = [37, 30].into_iter().filter(|id| recs.contains_key(id)).collect();
        let expected: Vec<u32> = if reachable { vec![37, 30] } else { Vec::new() };
        assert_eq!(kept, expected, "reachable={reachable}:\n{merged}");
    }
}

#[test]
fn merged_subset_drops_old_quantity_members_of_omitted_owner_14891() {
    let qset = "Qto_WallBaseQuantities";
    let source = append_records(
        SHARED_PSET_IFC,
        "#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);\n\
         #51=IFCQUANTITYLENGTH('Width',$,$,4.,$);\n\
         #52=IFCQUANTITYLENGTH('Height',$,$,3.,$);\n\
         #55=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Qto_WallBaseQuantities',$,$,(#50,#51,#52));\n\
         #56=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20,#21,#22),#55);",
    );
    let (merged, recs, set_id) = export_merged_subset(
        &source,
        json!([
            { "type": "DELETE_QUANTITY", "entityId": WALL_A, "psetName": qset, "propName": "Height" },
            { "type": "UPDATE_QUANTITY", "entityId": WALL_B, "psetName": qset, "propName": "Length", "newValue": 6, "quantityType": 0 },
            { "type": "DELETE_QUANTITY", "entityId": WALL_B, "psetName": qset, "propName": "Width" }
        ]),
        qset,
        &[],
    );
    let leaked: Vec<u32> = [50, 51, 55, 56].into_iter().filter(|id| recs.contains_key(id)).collect();
    assert!(leaked.is_empty(), "orphaned source quantity members leaked {leaked:?}:\n{merged}");
    assert_eq!(recs.get(&52).map(|(ty, _)| ty.as_str()), Some("IFCQUANTITYLENGTH"));
    let member_ids = set_member_ids(&recs, set_id);
    assert_eq!(member_ids.len(), 2, "expected Length + Height on WALL_B:\n{merged}");
    assert!(member_ids.contains(&52), "expected reused Height #52:\n{merged}");
    let members: Vec<&str> = member_ids
        .into_iter()
        .map(|id| recs.get(&id).expect("quantity exists").1.as_str())
        .collect();
    assert!(members.iter().any(|args| args.starts_with("'Length',$,$,6.,")));
    assert!(!members.iter().any(|args| args.starts_with("'Width',")));
}

#[test]
fn merged_subset_keeps_member_used_by_written_complex_property_14891() {
    let source = append_records(
        SHARED_PSET_IFC,
        "#42=IFCCOMPLEXPROPERTY('NestedRef',$,'Usage',(#30));\n\
         #43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Nested',$,(#42));\n\
         #44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);",
    );
    let (merged, recs, set_id) = export_merged_subset(
        &source,
        json!([
            { "type": "DELETE_PROPERTY", "entityId": WALL_A, "psetName": "Custom_B", "propName": "Range" },
            { "type": "UPDATE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "B1", "newValue": "only-b", "valueType": 5 }
        ]),
        "Custom_B",
        &[44],
    );
    assert!(!recs.contains_key(&WALL_A) && !recs.contains_key(&WALL_C), "omitted owners leaked:\n{merged}");
    assert!(recs.get(&42).expect("#42 kept").1.contains("(#30)"));
    assert!(recs.get(&30).expect("#30 kept").1.contains("IFCLABEL('b1')"));
    let members: Vec<&str> = set_member_ids(&recs, set_id)
        .into_iter()
        .map(|id| recs.get(&id).expect("member exists").1.as_str())
        .collect();
    assert!(members.iter().any(|args| args.starts_with("'B1',$,IFCLABEL('only-b'),")));
}

#[test]
fn full_edited_export_preserves_already_unreferenced_property_14891() {
    let source = append_records(
        SHARED_PSET_IFC,
        "#45=IFCPROPERTYSINGLEVALUE('Unattached',$,IFCLABEL('existing'),$);",
    );
    let log = MutationLog::from_json(
        &json!({
            "mutations": [
                { "type": "UPDATE_PROPERTY", "entityId": WALL_B, "psetName": "Custom_B", "propName": "B1", "newValue": "only-b", "valueType": 5 }
            ]
        })
        .to_string(),
    )
    .expect("mutation log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("full export succeeds");
    let recs = parse_records(&out);
    assert_eq!(
        recs.get(&45).map(|(_, args)| args.as_str()),
        Some("'Unattached',$,IFCLABEL('existing'),$")
    );
}
