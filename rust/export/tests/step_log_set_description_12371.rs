// SPDX-License-Identifier: MPL-2.0

//! #12371, the Rust twin of `edited-set-description.test.ts`: a regenerated
//! property or quantity set keeps the `Description` (and, for quantities, the
//! `MethodOfMeasurement`) of the source set it replaces.

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);\n\
#31=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M1',$,'Pset_Described','Gr\\X2\\00F6\\X0\\e, with ''quote''',(#30));\n\
#32=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#8),#31);\n\
#40=IFCQUANTITYLENGTH('Length',$,$,1.,$);\n\
#41=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1M3',$,'Qto_Described','Quantity text','BaseQuantities',(#40));\n\
#42=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M4',$,$,$,(#8),#41);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

const EDIT_PROPERTY: &str = r#"{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"Pset_Described","propName":"A","newValue":"x","valueType":0}"#;
const EDIT_QUANTITY: &str = r#"{"type":"UPDATE_QUANTITY","entityId":8,"psetName":"Qto_Described","propName":"Length","newValue":4.5,"quantityType":0}"#;

/// Asserts that after `mutations` the file has `count` property sets and as
/// many quantity sets, and that each says `pset` or `qset` after its name.
fn assert_regenerated(source: &str, mutations: &[&str], count: usize, pset: &str, qset: &str) {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{}]}}"#, mutations.join(","))).expect("log");
    let (output, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export");
    let texts = [
        ("=IFCPROPERTYSET(", format!("'Pset_Described',{pset},(")),
        ("=IFCELEMENTQUANTITY(", format!("'Qto_Described',{qset},(")),
    ];
    for (class, text) in texts {
        let sets: Vec<&str> = output.lines().filter(|l| l.contains(class)).collect();
        assert_eq!(sets.len(), count, "{class}\n{output}");
        assert!(sets.iter().all(|set| set.contains(&text)), "expected {text} in {sets:#?}");
    }
}

/// `SOURCE` with a second pair of sets of the same names.
fn with_namesakes(description: &str, method: &str) -> String {
    let more = format!(
        "#50=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);\n\
#51=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1N1',$,'Pset_Described',{description},(#50));\n\
#52=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N2',$,$,$,(#8),#51);\n\
#60=IFCQUANTITYLENGTH('Depth',$,$,1.,$);\n\
#61=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1N3',$,'Qto_Described','Quantity text',{method},(#60));\n\
#62=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N4',$,$,$,(#8),#61);\n\
ENDSEC;\nEND-ISO"
    );
    SOURCE.replace("ENDSEC;\nEND-ISO", &more)
}

const SOURCE_DESCRIPTION: &str = "'Gr\\X2\\00F6\\X0\\e, with ''quote'''";

#[test]
fn an_edited_set_keeps_its_description_and_method() {
    assert_regenerated(SOURCE, &[EDIT_PROPERTY, EDIT_QUANTITY], 1, SOURCE_DESCRIPTION, "'Quantity text','BaseQuantities'");
}

#[test]
fn a_text_edited_in_the_session_is_the_one_kept() {
    let edits = [
        r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":31,"attributeName":"@3","newValue":"By index"}"#,
        r#"{"type":"UPDATE_ATTRIBUTE","entityId":41,"attributeName":"MethodOfMeasurement","newValue":"Measured"}"#,
        EDIT_PROPERTY,
        EDIT_QUANTITY,
    ];
    assert_regenerated(SOURCE, &edits, 1, "'By index'", "'Quantity text','Measured'");
}

/// Two source sets of one name stay two sets (`readPropertiesForEntity`), and
/// the text is known by set name only: both copies get it, or neither does.
#[test]
fn two_sets_of_one_name_keep_a_text_only_when_they_agree() {
    let agree = with_namesakes(SOURCE_DESCRIPTION, "'BaseQuantities'");
    assert_regenerated(&agree, &[EDIT_PROPERTY, EDIT_QUANTITY], 2, SOURCE_DESCRIPTION, "'Quantity text','BaseQuantities'");

    let differ = with_namesakes("'Second'", "'Other method'");
    assert_regenerated(&differ, &[EDIT_PROPERTY, EDIT_QUANTITY], 2, "$", "$,$");
}

/// The set names an element the file does not hold, so no copy is written for
/// it and its unwritable text stops nothing. For an element that is written,
/// the same edit is refused.
#[test]
fn an_unwritable_text_is_refused_only_for_an_element_the_export_writes() {
    let unwritable = r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":41,"attributeName":"@3","newValue":{"typed":{"type":"IFC;BAD","value":1}}}"#;
    let export = |source: &str, edit: &str| {
        let log = MutationLog::from_json(&format!(r#"{{"mutations":[{unwritable},{edit}]}}"#)).expect("log");
        export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).map(|(output, _)| output)
    };
    let error = export(SOURCE, EDIT_QUANTITY).expect_err("a written element's set is refused");
    assert!(error.to_string().contains("Cannot write \"IFC;BAD\" as a STEP type name"), "{error}");

    let left_out = SOURCE.replace("(#8),#41)", "(#99),#41)");
    assert_ne!(left_out, SOURCE);
    let output = export(&left_out, &EDIT_QUANTITY.replace("\"entityId\":8", "\"entityId\":99")).expect("the export goes through");
    assert!(output.contains("#8=IFCWALL(") && !output.contains("=IFCELEMENTQUANTITY("), "{output}");
}
