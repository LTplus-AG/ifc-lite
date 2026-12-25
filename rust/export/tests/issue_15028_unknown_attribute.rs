// SPDX-License-Identifier: MPL-2.0
//! An edit by name of a record from the file is named in the warnings when the
//! class has no such attribute (#15028). Created records: `created_tests.rs`.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::json;

const FILE: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
    #1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);\n#20=IFCTASK('0000000000000000000020',$,'Task',$,$,'T1',$,$,.F.,4);\nENDSEC;\nEND-ISO-10303-21;\n";

fn edit(name: &str, value: &str) -> MutationLog {
    serde_json::from_value(json!({ "mutations": [{
        "id": "m", "timestamp": 0, "modelId": "m", "type": "UPDATE_ATTRIBUTE", "entityId": 20, "attributeName": name, "newValue": value,
    }] })).unwrap()
}

#[test]
fn a_name_the_class_does_not_have_is_named_for_a_record_of_the_file_15028() {
    let message = "entity #20: attribute LongDescription not written - \"text\" has no place, because IfcTask has no such attribute in IFC2X3";
    let log = edit("LongDescription", "text");
    let (text, stats) = export_step_with_log(FILE.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert!(text.contains("'Task',$,$,'T1',$,$,.F.,4)"), "{text}");
    assert_eq!(stats.warnings, [message]);

    let models = [MergedModel { content: FILE.as_bytes(), id: "a".into(), included: None }];
    let (_, stats) = export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions::default()).unwrap();
    assert!(stats.warnings.contains(&format!("Model \"a\": {message}")), "{:?}", stats.warnings);
}

#[test]
fn an_edit_the_class_has_is_written_without_a_warning_15028() {
    let (text, stats) = export_step_with_log(FILE.as_bytes(), &StepOptions::default(), &edit("Status", "Open")).unwrap();
    assert!(text.contains("'T1','Open',$,.F.,4)"), "{text}");
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
}
