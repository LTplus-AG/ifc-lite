// SPDX-License-Identifier: MPL-2.0
//! Native STEP export retention of property and quantity members when a shared
//! set's owners are omitted or edited (#14891, #15418).

use std::collections::BTreeMap;
use std::io;

use ifc_lite_export::{
    export_step_with_log, LogMutation, MutationKind, MutationLog, StepOptions,
};
use serde_json::json;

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
#20=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,$,$,$,$,.ELEMENT.,$,$);
#21=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,$,$,$,$,.ELEMENT.,$,$);
#22=IFCSPACE('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,$,$,$,$,.ELEMENT.,$,$);
#30=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('old'),$);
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
END-ISO-10303-21;";

fn records(text: &str) -> BTreeMap<u32, (String, String)> {
    text.lines()
        .filter(|line| line.starts_with('#'))
        .filter_map(|line| {
            let (id, rest) = line.strip_prefix('#')?.split_once('=')?;
            let id = id.parse::<u32>().ok()?;
            let (ty, args) = rest.strip_suffix(");")?.split_once('(')?;
            Some((id, (ty.to_string(), args.to_string())))
        })
        .collect()
}

fn delete_entity(id: u32) -> LogMutation {
    LogMutation::new(MutationKind::DeleteEntity, id)
}

fn set_label_prop(entity_id: u32, pset: &str, prop: &str, value: &str) -> LogMutation {
    let mut m = LogMutation::new(MutationKind::UpdateProperty, entity_id);
    m.pset_name = Some(pset.to_string());
    m.prop_name = Some(prop.to_string());
    m.new_value = Some(json!(value));
    m.value_type = Some(5.0);
    m
}

fn delete_prop(entity_id: u32, pset: &str, prop: &str) -> LogMutation {
    let mut m = LogMutation::new(MutationKind::DeleteProperty, entity_id);
    m.pset_name = Some(pset.to_string());
    m.prop_name = Some(prop.to_string());
    m
}

fn delete_qset(entity_id: u32, qset: &str) -> LogMutation {
    let mut m = LogMutation::new(MutationKind::DeleteQuantitySet, entity_id);
    m.pset_name = Some(qset.to_string());
    m
}

#[test]
fn drops_unused_property_members_when_omitted_owners_deleted() {
    let log = MutationLog::new(vec![
        delete_prop(20, "Custom_B", "Range"),
        delete_entity(20),
        delete_entity(22),
        set_label_prop(21, "Custom_B", "Reference", "only-b"),
        delete_prop(21, "Custom_B", "Layers"),
    ]);
    let (text, _) = export_step_with_log(SHARED_PSET_IFC.as_bytes(), &StepOptions::default(), &log)
        .expect("export succeeds");
    let recs = records(&text);
    assert!(!recs.contains_key(&20) && !recs.contains_key(&22));
    let orphaned: Vec<u32> = [30, 31, 40, 41]
        .into_iter()
        .filter(|id| recs.contains_key(id))
        .collect();
    assert_eq!(orphaned, Vec::<u32>::new(), "orphaned source property members");
    assert_eq!(
        recs.get(&34).map(|(ty, _)| ty.as_str()),
        Some("IFCPROPERTYBOUNDEDVALUE")
    );
    assert!(text.contains("IFCLABEL('only-b')"));
}

#[test]
fn keeps_nested_complex_property_chain_only_when_reachable() {
    for reachable in [false, true] {
        let mut source = SHARED_PSET_IFC.replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
        if reachable {
            source = source.replace(
                "ENDSEC;\nEND-ISO",
                "#42=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#37));\n\
                 #43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Kept',$,(#42));\n\
                 #44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);\n\
                 ENDSEC;\nEND-ISO",
            );
        }
        let log = MutationLog::new(vec![
            delete_prop(20, "Custom_B", "Range"),
            delete_entity(20),
            delete_entity(22),
            set_label_prop(21, "Custom_B", "Reference", "only-b"),
            delete_prop(21, "Custom_B", "Layers"),
            delete_prop(21, "Custom_B", "Nested"),
        ]);
        let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect("export succeeds");
        let recs = records(&text);
        if reachable {
            assert!(
                recs.get(&42).is_some_and(|(_, args)| args.contains("(#37)")),
                "reachable={reachable}: outer complex property should reference #37"
            );
        }
        let present: Vec<u32> = [37, 30]
            .into_iter()
            .filter(|id| recs.contains_key(id))
            .collect();
        let expected = if reachable { vec![37, 30] } else { Vec::new() };
        assert_eq!(present, expected, "reachable={reachable}");
    }
}

#[test]
fn keeps_member_referenced_by_written_complex_property() {
    let source = SHARED_PSET_IFC.replace(
        "ENDSEC;\nEND-ISO",
        "#42=IFCCOMPLEXPROPERTY('NestedRef',$,'Usage',(#30));\n\
         #43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Nested',$,(#42));\n\
         #44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);\n\
         ENDSEC;\nEND-ISO",
    );
    let log = MutationLog::new(vec![
        delete_entity(20),
        delete_entity(22),
        set_label_prop(21, "Custom_B", "Reference", "only-b"),
    ]);
    let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("export succeeds");
    let recs = records(&text);
    assert!(recs.get(&42).is_some_and(|(_, args)| args.contains("(#30)")));
    assert!(
        recs.get(&30).is_some_and(|(_, args)| args.contains("IFCLABEL('old')")),
        "member #30 referenced by kept #42 must be retained"
    );
}

#[test]
fn keeps_nested_member_when_complex_property_is_reused_by_regenerated_set() {
    let source = SHARED_PSET_IFC.replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
    let log = MutationLog::new(vec![
        delete_entity(20),
        delete_entity(22),
        set_label_prop(21, "Custom_B", "Reference", "only-b"),
    ]);
    let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("export succeeds");
    let recs = records(&text);
    assert!(recs.get(&37).is_some_and(|(_, args)| args.contains("(#30)")));
    assert!(
        recs.get(&30).is_some_and(|(_, args)| args.contains("IFCLABEL('old')")),
        "member #30 referenced by reused #37 must be retained"
    );
}

#[test]
fn drops_unused_quantity_members_and_keeps_complex_quantity_chain_when_reachable() {
    for reachable in [false, true] {
        let mut extra = String::from(
            "#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);\n\
             #51=IFCQUANTITYLENGTH('Width',$,$,4.,$);\n\
             #52=IFCQUANTITYLENGTH('Height',$,$,3.,$);\n\
             #57=IFCPHYSICALCOMPLEXQUANTITY('InnerQty',$,(#50),'Part',$,$);\n\
             #55=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Qto_WallBaseQuantities',$,$,(#50,#51,#52,#57));\n\
             #56=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20,#21,#22),#55);\n",
        );
        if reachable {
            extra.push_str(
                "#58=IFCPHYSICALCOMPLEXQUANTITY('OuterQty',$,(#57),'Part',$,$);\n\
                 #59=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_V',$,'Qto_Kept',$,$,(#58));\n\
                 #60=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#21),#59);\n",
            );
        }
        let source = SHARED_PSET_IFC.replace("ENDSEC;\nEND-ISO", &format!("{extra}ENDSEC;\nEND-ISO"));
        let log = MutationLog::new(vec![
            delete_entity(20),
            delete_entity(22),
            delete_qset(21, "Qto_WallBaseQuantities"),
        ]);
        let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
            .expect("export succeeds");
        let recs = records(&text);
        let orphaned: Vec<u32> = [51, 52, 55, 56]
            .into_iter()
            .filter(|id| recs.contains_key(id))
            .collect();
        assert_eq!(orphaned, Vec::<u32>::new(), "reachable={reachable}: orphaned quantity records");
        if reachable {
            assert!(recs.get(&58).is_some_and(|(_, args)| args.contains("(#57)")));
        }
        let present: Vec<u32> = [57, 50]
            .into_iter()
            .filter(|id| recs.contains_key(id))
            .collect();
        let expected = if reachable { vec![57, 50] } else { Vec::new() };
        assert_eq!(present, expected, "reachable={reachable}");
    }
}

#[test]
fn log_export_rejects_included_subset_explicitly() {
    let log = MutationLog::new(vec![set_label_prop(21, "Custom_B", "Reference", "only-b")]);
    let opts = StepOptions {
        included: Some(vec![21]),
        ..StepOptions::default()
    };
    let err = export_step_with_log(SHARED_PSET_IFC.as_bytes(), &opts, &log)
        .expect_err("export_step_with_log does not support opts.included");
    assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
}

#[test]
fn preserves_unattached_property_in_full_edited_export() {
    let source = SHARED_PSET_IFC.replace(
        "ENDSEC;\nEND-ISO",
        "#45=IFCPROPERTYSINGLEVALUE('Unattached',$,IFCLABEL('existing'),$);\nENDSEC;\nEND-ISO",
    );
    let log = MutationLog::new(vec![set_label_prop(21, "Custom_B", "Reference", "only-b")]);
    let (text, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log)
        .expect("export succeeds");
    let recs = records(&text);
    assert_eq!(
        recs.get(&45).map(|(_, args)| args.as_str()),
        Some("'Unattached',$,IFCLABEL('existing'),$")
    );
}
