// SPDX-License-Identifier: MPL-2.0
//! A withheld record has no definition, even for a user written earlier (#15065).

use std::collections::HashSet;

use ifc_lite_core::EntityScanner;
use ifc_lite_export::{
    export_merged_models, export_merged_models_with_logs, export_step_with_log, MergedModel,
    MergedOptions, MutationLog, StepOptions,
};

const RECORDS: &str = "\
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'Project',$,$,$,$,(#2),$);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,#3,$);
#3=IFCAXIS2PLACEMENT3D(#11,$,$);
#20=IFCPRESENTATIONLAYERASSIGNMENT('Indirect',$,(#18,#11),$);
#19=IFCREPRESENTATIONMAP(#3,#18);
#18=IFCSTYLEDREPRESENTATION(#2,$,$,(#12));
#17=IFCPRESENTATIONLAYERASSIGNMENT('Empty',$,(#12),$);
#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((1.,0.,0.));
#12=IFCSTYLEDITEM(#10,(#13),$);
#13=IFCSURFACESTYLE('Paint #12',.BOTH.,(#14));
#14=IFCSURFACESTYLESHADING(#15,$);
#15=IFCCOLOURRGB($,1.,0.,0.);
";

fn file(schema: &str, records: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
        FILE_NAME('layers.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\n\
        ENDSEC;\nDATA;\n{records}ENDSEC;\nEND-ISO-10303-21;\n")
}

fn edits() -> MutationLog {
    MutationLog::from_json(r##"{
        "mutations":[{"type":"DELETE_ENTITY","entityId":10}],
        "newEntities":[
            {"expressId":61,"type":"IfcPresentationLayerAssignment","attributes":["New",null,["#60","#11"],null]},
            {"expressId":62,"type":"IfcPresentationLayerAssignment","attributes":["OnlyLost",null,["#60"],null]},
            {"expressId":63,"type":"IfcPresentationLayerAssignment","attributes":["Both",null,["#12","#60","#11"],null]},
            {"expressId":60,"type":"IfcStyledItem","attributes":["#10",["#13"],null]}
        ]
    }"##).unwrap()
}

/// These fixtures have no comments. Skip quoted literals such as 'Paint #12'.
fn assert_closed(text: &str, written: usize) -> HashSet<u32> {
    let mut ids = HashSet::new();
    let mut scanner = EntityScanner::new(text.as_bytes());
    while let Some((id, _, _, _)) = scanner.next_entity() {
        assert!(ids.insert(id), "duplicate #{id}\n{text}");
    }
    assert_eq!(ids.len(), written, "{text}");
    let (_, data) = text.split_once("DATA;").unwrap();
    for part in data.split('\'').step_by(2) {
        for tail in part.split('#').skip(1) {
            let end = tail.bytes().take_while(u8::is_ascii_digit).count();
            let id: u32 = tail[..end].parse().unwrap();
            assert!(ids.contains(&id), "missing #{id}\n{text}");
        }
    }
    ids
}

#[test]
fn source_and_created_users_follow_omissions_in_reverse_order_15065() {
    for (from, to) in [
        ("IFC4", None), ("IFC2X3", None), ("IFC4X3", Some("IFC4")),
        ("IFC4X3", Some("IFC2X3")), ("IFC4", Some("IFC2X3")),
    ] {
        let source = file(from, RECORDS);
        let options = StepOptions { schema: to.map(String::from), ..Default::default() };
        let (out, stats) = export_step_with_log(source.as_bytes(), &options, &edits()).unwrap();
        let ids = assert_closed(&out, stats.written);
        for (id, name) in [(16, "Layer"), (20, "Indirect"), (61, "New"), (63, "Both")] {
            let layer = format!("#{id}=IFCPRESENTATIONLAYERASSIGNMENT('{name}',$,(#11),$)");
            assert!(out.contains(&layer), "{from} to {to:?}\n{out}");
        }
        for id in [12, 17, 18, 19, 60, 62] {
            assert!(!ids.contains(&id), "unexpected #{id}\n{out}");
            let tag = format!("#{id} (");
            assert_eq!(stats.warnings.iter().filter(|w| w.contains(&tag) && w.contains("withheld")).count(),
                1, "{tag} in {:?}", stats.warnings);
        }
        assert!(out.contains("'Paint #12'"), "{out}");
        assert_eq!(stats.new_entities, 2, "only surviving created records count");
    }
}

#[test]
fn modified_count_excludes_an_edited_layer_that_loses_its_last_item_15065() {
    let source = file("IFC4", RECORDS);
    let log = MutationLog::from_json(r#"{"mutations":[
        {"type":"UPDATE_ATTRIBUTE","entityId":16,"attributeName":"Name","newValue":"Survivor"},
        {"type":"UPDATE_ATTRIBUTE","entityId":17,"attributeName":"Name","newValue":"Lost"},
        {"type":"DELETE_ENTITY","entityId":10}
    ]}"#).unwrap();
    let (out, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    let ids = assert_closed(&out, stats.written);
    assert!(out.contains("#16=IFCPRESENTATIONLAYERASSIGNMENT('Survivor',$,(#11),$)"), "{out}");
    assert!(!ids.contains(&17));
    assert_eq!(stats.modified_entities, 1);
}

#[test]
fn layer_styles_may_be_empty_but_assigned_items_may_not_15065() {
    let records = format!("{RECORDS}\
        #21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,(#13));\n\
        #22=IFCPRESENTATIONLAYERWITHSTYLE('Drop',$,(#12),$,.T.,.F.,.F.,(#13));\n");
    let log = MutationLog::from_json(r#"{"mutations":[{"type":"DELETE_ENTITY","entityId":13}]}"#).unwrap();
    for schema in ["IFC2X3", "IFC4", "IFC4X3"] {
        let source = file(schema, &records);
        let (out, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
        let ids = assert_closed(&out, stats.written);
        assert!(out.contains("#21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,())"), "{out}");
        assert!(!ids.contains(&22), "{out}");
    }
}

#[test]
fn a_cycle_of_required_users_terminates_and_a_select_list_keeps_its_survivor_15065() {
    // Deliberately cyclic input. Losing #12 invalidates both operands, each only once.
    let records = format!("{RECORDS}\
        #30=IFCBOOLEANRESULT(.UNION.,#31,#12);\n\
        #31=IFCBOOLEANRESULT(.UNION.,#30,#11);\n\
        #32=IFCGEOMETRICSET((#12,#11));\n");
    let source = file("IFC2X3", &records);
    let (out, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &edits()).unwrap();
    let ids = assert_closed(&out, stats.written);
    assert!(!ids.contains(&30) && !ids.contains(&31), "{out}");
    assert!(out.contains("#32=IFCGEOMETRICSET((#11))"), "{out}");
}

#[test]
fn merged_logs_prune_only_the_edited_model_before_offsets_15065() {
    let first = file("IFC4", RECORDS);
    let second = file("IFC4", &RECORDS.replace("0OSu", "1OSu"));
    let models = [
        MergedModel { content: first.as_bytes(), id: "intact".into(), included: None },
        MergedModel { content: second.as_bytes(), id: "edited".into(), included: None },
    ];
    let log = edits();
    for schema in ["IFC4", "IFC2X3"] {
        let options = MergedOptions { schema: Some(schema.into()), ..Default::default() };
        let (out, stats) = export_merged_models_with_logs(&models, &[None, Some(&log)], &options).unwrap();
        assert_closed(&out, stats.written);
        assert!(out.contains("#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#12,#11),$)"), "{out}");
        assert_eq!(out.matches("'Empty'").count(), 1, "{out}");
        assert!(out.contains("'New'") && out.contains("'Both'") && !out.contains("'OnlyLost'"), "{out}");
        for id in [12, 17, 60, 62] {
            let tag = format!("Model \"edited\": Entity #{id} (");
            assert!(stats.warnings.iter().any(|w| w.contains(&tag)), "{tag} in {:?}", stats.warnings);
        }
    }
}

#[test]
fn a_selected_merge_propagates_a_missing_style_target_without_a_log_15065() {
    check_selected_merge(None);
}

#[test]
fn selected_ifc5_merge_propagates_a_withheld_style_15065() {
    check_selected_merge(Some("IFC5".into()));
}

fn check_selected_merge(schema: Option<String>) {
    let source = file("IFC4", &RECORDS.replace("IFCSTYLEDITEM(#10", "IFCSTYLEDITEM(#99"));
    let model = MergedModel { content: source.as_bytes(), id: "subset".into(), included: Some(vec![1, 16, 17]) };
    let options = MergedOptions { schema, ..Default::default() };
    let (out, stats) = export_merged_models(&[model], &options);
    let ids = assert_closed(&out, stats.written);
    let target = options.schema.as_deref().unwrap_or("IFC4");
    assert!(out.contains(&format!("FILE_SCHEMA(('{target}'));")), "{out}");
    assert!(out.contains("#16=IFCPRESENTATIONLAYERASSIGNMENT('Layer',$,(#11),$)"), "{out}");
    assert!(!ids.contains(&12) && !ids.contains(&17), "{out}");
    for (id, class) in [(12, "IfcStyledItem"), (17, "IfcPresentationLayerAssignment")] {
        let message = format!("Entity #{id} ({class}) was withheld");
        assert_eq!(stats.warnings.iter().filter(|w| w.contains(&message)).count(), 1, "{:?}", stats.warnings);
    }
}

#[test]
fn selected_merge_uses_ifc4x3_bounds_for_add2_layers_15065() {
    // Missing #99 empties LayerStyles (minimum zero) on #21, but
    // AssignedItems (minimum one) on #22. Only #21 can survive.
    let records = format!("{RECORDS}\
        #21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,(#99));\n\
        #22=IFCPRESENTATIONLAYERWITHSTYLE('Drop',$,(#99),$,.T.,.F.,.F.,(#13));\n");
    let source = file("IFC4X3_ADD2", &records);
    let model = MergedModel { content: source.as_bytes(), id: "add2".into(), included: Some(vec![1, 21, 22]) };
    let (out, stats) = export_merged_models(&[model], &MergedOptions::default());
    let ids = assert_closed(&out, stats.written);
    assert!(out.contains("#21=IFCPRESENTATIONLAYERWITHSTYLE('Keep',$,(#11),$,.T.,.F.,.F.,())"), "{out}");
    assert!(!ids.contains(&22), "{out}");
    assert!(stats.warnings.iter().any(|w| w.contains("Entity #22 (IfcPresentationLayerWithStyle) was withheld")));
}
