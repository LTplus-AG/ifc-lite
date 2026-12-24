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

/// The regenerated property set and quantity set after `mutations`.
fn regenerated(source: &str, mutations: &[&str]) -> [String; 2] {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{}]}}"#, mutations.join(","))).expect("log");
    let (output, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("export");
    ["=IFCPROPERTYSET(", "=IFCELEMENTQUANTITY("].map(|class| {
        let sets: Vec<&str> = output.lines().filter(|l| l.contains(class)).collect();
        assert_eq!(sets.len(), 1, "one regenerated set replaces its sources:\n{output}");
        sets[0].to_string()
    })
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
    let [pset, qset] = regenerated(SOURCE, &[EDIT_PROPERTY, EDIT_QUANTITY]);
    assert!(pset.contains(&format!("'Pset_Described',{SOURCE_DESCRIPTION},(")), "{pset}");
    assert!(qset.contains("'Qto_Described','Quantity text','BaseQuantities',("), "{qset}");
}

#[test]
fn a_text_edited_in_the_session_is_the_one_kept() {
    let [pset, qset] = regenerated(
        SOURCE,
        &[
            r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":31,"attributeName":"@3","newValue":"By index"}"#,
            r#"{"type":"UPDATE_ATTRIBUTE","entityId":41,"attributeName":"MethodOfMeasurement","newValue":"Measured"}"#,
            EDIT_PROPERTY,
            EDIT_QUANTITY,
        ],
    );
    assert!(pset.contains("'Pset_Described','By index',("), "{pset}");
    assert!(qset.contains("'Qto_Described','Quantity text','Measured',("), "{qset}");
}

#[test]
fn two_sets_of_one_name_keep_a_text_only_when_they_agree() {
    let agree = with_namesakes(SOURCE_DESCRIPTION, "'BaseQuantities'");
    let [pset, qset] = regenerated(&agree, &[EDIT_PROPERTY, EDIT_QUANTITY]);
    assert!(pset.contains(&format!("'Pset_Described',{SOURCE_DESCRIPTION},(")), "{pset}");
    assert!(qset.contains("'Qto_Described','Quantity text','BaseQuantities',("), "{qset}");

    let differ = with_namesakes("'Second'", "'Other method'");
    let [pset, qset] = regenerated(&differ, &[EDIT_PROPERTY, EDIT_QUANTITY]);
    assert!(pset.contains("'Pset_Described',$,("), "{pset}");
    assert!(qset.contains("'Qto_Described',$,$,("), "{qset}");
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
