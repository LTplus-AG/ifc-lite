// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

#[test]
fn issue_15337_last_attribute_edit_wins_across_log_spellings() {
    let source = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#50=IFCWALL('0Wall00000000000000050',$,'Wall','As drawn',$,$,$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    for (positional, positional_step) in [(serde_json::json!("Peer text"), "'Peer text'"), (serde_json::Value::Null, "$")] {
        let named = serde_json::json!({"type":"UPDATE_ATTRIBUTE","entityId":50,"attributeName":"Description","newValue":"My newer text"});
        let by_slot = serde_json::json!({"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":50,"attributeName":"@3","newValue":positional});
        for (edits, expected) in [([by_slot.clone(), named.clone()], "'My newer text'"), ([named, by_slot], positional_step)] {
            let log = MutationLog::from_json(&serde_json::json!({"mutations": edits}).to_string()).expect("log parses");
            let (out, _) = export_step_with_log(source, &StepOptions::default(), &log).expect("export succeeds");
            let row = format!("#50=IFCWALL('0Wall00000000000000050',$,'Wall',{expected},$,$,$,$,$);");
            assert!(out.lines().any(|line| line == row), "{out}");
        }
    }
}
