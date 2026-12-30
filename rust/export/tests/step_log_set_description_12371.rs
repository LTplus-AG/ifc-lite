// SPDX-License-Identifier: MPL-2.0

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const DESCRIPTION: &str = r"'Gr\X2\00F6\X0\e, with ''quote'''";
const EDIT: &str =
    r#"{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_Described","propName":"A","newValue":"x","valueType":0}"#;

fn source(namesake_description: Option<&str>) -> String {
    let namesake = namesake_description.map_or_else(String::new, |description| {
        format!(
            "#40=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);\n\
         #41=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M3',$,'Pset_Described',{description},(#40));\n\
         #42=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M4',$,$,$,(#8),#41);\n"
        )
    });
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
         #30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);\n\
         #31=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M1',$,'Pset_Described',{DESCRIPTION},(#30));\n\
         #32=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#8),#31);\n\
         {namesake}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn assert_descriptions(input: &str, mutations: &[&str], expected: &[(&str, &str)]) {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{}]}}"#, mutations.join(","))).expect("log");
    let (output, _) = export_step_with_log(input.as_bytes(), &StepOptions::default(), &log).expect("export");
    let sets: Vec<_> = output.lines().filter(|line| line.contains("=IFCPROPERTYSET(")).collect();
    assert!(output.contains("IFCLABEL('x')"), "{output}");
    assert_eq!(sets.len(), expected.len(), "{output}");
    for (global_id, description) in expected {
        let identity = format!("=IFCPROPERTYSET('{global_id}',");
        let text = format!("'Pset_Described',{description},(");
        assert!(
            sets.iter().any(|set| set.contains(&identity) && set.contains(&text)),
            "expected {text} on {global_id} in {sets:#?}"
        );
    }
}

#[test]
fn edited_property_set_keeps_its_description_12371() {
    assert_descriptions(&source(None), &[EDIT], &[("0x8Q_7Can5hOwBoiPhy1M1", DESCRIPTION)]);
}

#[test]
fn property_set_description_uses_session_edits_and_clears_12371() {
    for (value, expected) in [(r#""By index""#, "'By index'"), ("null", "$")] {
        let edit_description =
            format!(r#"{{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":31,"attributeName":"@3","newValue":{value}}}"#);
        assert_descriptions(&source(None), &[&edit_description, EDIT], &[("0x8Q_7Can5hOwBoiPhy1M1", expected)]);
    }
}

#[test]
fn namesake_property_sets_keep_their_own_descriptions_12371() {
    // #15377: a shared name does not merge the descriptions of distinct sets.
    for second in [DESCRIPTION, "'Second'"] {
        assert_descriptions(
            &source(Some(second)),
            &[EDIT],
            &[("0x8Q_7Can5hOwBoiPhy1M1", DESCRIPTION), ("0x8Q_7Can5hOwBoiPhy1M3", second)],
        );
    }
}
