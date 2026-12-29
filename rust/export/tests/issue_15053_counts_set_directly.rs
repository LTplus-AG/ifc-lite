// SPDX-License-Identifier: MPL-2.0
//! A count set directly on a record follows the version of the finished file,
//! in a merge the merged file's (#15053). The TypeScript half is
//! `packages/export/src/quantity-count-value.test.ts`.

use ifc_lite_export::{export_merged_models_with_logs, export_step_with_log, MergedModel, MergedOptions, MutationLog, StepOptions};
use serde_json::{json, Value};

fn file(schema: &str) -> String {
    let (point, formula) = (if schema == "IFC4X3" { "" } else { "." }, if schema == "IFC2X3" { "" } else { ",$" });
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);\n#20=IFCQUANTITYCOUNT('N',$,$,4{point}{formula});\n\
         #21=IFCQUANTITYCOUNT('N',$,$,4{point}{formula});\n#22=IFCPROPERTYSINGLEVALUE('M',$,IFCCOUNTMEASURE(4{point}),$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// `value` set by place, by name, as a typed value and in a created record.
fn log(value: f64) -> MutationLog {
    let text = if value == 1e21 { "1e+21".to_string() } else { value.to_string() };
    let edit = |id: u32, kind: &str, name: &str, value: Value| {
        json!({ "id": format!("m{id}"), "timestamp": 0, "modelId": "m", "type": kind, "entityId": id, "attributeName": name, "newValue": value })
    };
    serde_json::from_value(json!({
        "mutations": [
            edit(20, "UPDATE_POSITIONAL_ATTRIBUTE", "@3", json!(value)),
            edit(21, "UPDATE_ATTRIBUTE", "CountValue", json!(text)),
            edit(22, "UPDATE_POSITIONAL_ATTRIBUTE", "@2", json!({ "typed": { "type": "IfcCountMeasure", "value": value } })),
        ],
        "newEntities": [{ "expressId": 30, "type": "IfcQuantityCount", "attributes": ["C", null, null, value, null] }],
    }))
    .unwrap()
}

/// The four written values and the number of warnings about whole numbers.
fn export(from: &str, to: &str, value: f64, merge: bool) -> std::io::Result<(Vec<String>, usize)> {
    let (content, log) = (file(from), log(value));
    let (text, warnings) = if merge {
        let models = [MergedModel { content: content.as_bytes(), id: "a".into(), included: None }];
        let options = MergedOptions { schema: Some(to.into()), ..Default::default() };
        let (text, stats) = export_merged_models_with_logs(&models, &[Some(&log)], &options)?;
        (text, stats.warnings)
    } else {
        let options = StepOptions { schema: Some(to.into()), ..Default::default() };
        let (text, stats) = export_step_with_log(content.as_bytes(), &options, &log)?;
        (text, stats.warnings)
    };
    let value_of = |line: &str| {
        let args = line.split_once("$,").map_or("", |(_, rest)| rest).trim_start_matches("$,");
        args.split([',', ')']).next().unwrap_or("").replace("IFCCOUNTMEASURE(", "")
    };
    let values = text.lines().filter(|l| l.contains("COUNT")).map(value_of).collect();
    Ok((values, warnings.iter().filter(|w| w.ends_with("holds whole numbers only.")).count()))
}

#[test]
fn a_count_set_directly_keeps_its_fraction_in_an_older_file_15053() {
    for merge in [false, true] {
        for to in ["IFC4", "IFC2X3"] {
            for (value, written) in [(2.5, "2.5"), (1e21, "1.E+21")] {
                let (values, rounded) = export("IFC4X3", to, value, merge).unwrap();
                assert_eq!((values, rounded), (vec![written.to_string(); 4], 0), "{value} to {to}, merge: {merge}");
            }
        }
    }
}

#[test]
fn a_count_set_directly_is_whole_and_named_in_ifc4x3_15053() {
    for merge in [false, true] {
        for from in ["IFC4X3", "IFC4", "IFC2X3"] {
            let (values, rounded) = export(from, "IFC4X3", 2.5, merge).unwrap();
            assert_eq!((values, rounded), (vec!["3".to_string(); 4], 4), "from {from}, merge: {merge}");
            let error = export(from, "IFC4X3", 1e21, merge).unwrap_err().to_string();
            assert!(error.contains("below 1e21"), "from {from}, merge: {merge}: {error}");
        }
    }
}
