// SPDX-License-Identifier: MPL-2.0

//! #12647: an edit that detaches an element from a shared property set must
//! not withhold the set while another relation or a type object still names
//! it. The TypeScript twin (`SharedSetDetachments.settle`) checks every
//! surviving relation and type owner first; so must Rust. The parity vectors
//! (`still-named-sets`) pin the full output of both; this checks the symptom,
//! a reference to a record the file does not contain.

use std::collections::HashSet;

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const SOURCE: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);\n\
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);\n\
#50=IFCPROPERTYSINGLEVALUE('T',$,IFCLABEL('t'),$);\n\
#51=IFCPROPERTYSET('3twoRelSetGlobalId0001',$,'Pset_TwoRels',$,(#50));\n\
#52=IFCRELDEFINESBYPROPERTIES('3twoRelRelAGlobalId001',$,$,$,(#8),#51);\n\
#53=IFCRELDEFINESBYPROPERTIES('3twoRelRelBGlobalId001',$,$,$,(#9),#51);\n\
#60=IFCPROPERTYSINGLEVALUE('D',$,IFCLABEL('d'),$);\n\
#61=IFCPROPERTYSET('4dupSetGlobalId0000001',$,'Pset_Dup',$,(#60));\n\
#62=IFCRELDEFINESBYPROPERTIES('4dupRelSharedGlobalId1',$,$,$,(#8,#9),#61);\n\
#63=IFCRELDEFINESBYPROPERTIES('4dupRelOwnGlobalId0001',$,$,$,(#8),#61);\n\
#70=IFCWALLTYPE('5wallTypeGlobalId00001',$,'Type',$,$,(#81),$,$,$,.STANDARD.);\n\
#80=IFCPROPERTYSINGLEVALUE('Y',$,IFCLABEL('y'),$);\n\
#81=IFCPROPERTYSET('5typeSetGlobalId000001',$,'Pset_Typed',$,(#80));\n\
#82=IFCRELDEFINESBYPROPERTIES('5typeSetRelGlobalId001',$,$,$,(#8),#81);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

fn export_edit(set: &str, prop: &str) -> String {
    let log = MutationLog::from_json(&format!(
        r#"{{"mutations":[{{"type":"UPDATE_PROPERTY","entityId":8,"psetName":"{set}","propName":"{prop}","newValue":"x","valueType":0}}]}}"#
    ))
    .expect("log");
    let (output, _) = export_step_with_log(SOURCE.as_bytes(), &StepOptions::default(), &log).expect("export");
    // Every reference resolves: a withheld set a written relation names would dangle.
    let records: Vec<&str> = output.lines().filter(|l| l.starts_with('#')).collect();
    let defined: HashSet<&str> = records.iter().filter_map(|l| l.split_once('=').map(|(id, _)| id)).collect();
    for line in &records {
        let body = &line[line.find('=').unwrap()..];
        for part in body.split('#').skip(1) {
            let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
            if digits.is_empty() {
                continue; // not a reference; the fixture's strings hold no `#<digits>`
            }
            let id = format!("#{digits}");
            assert!(defined.contains(id.as_str()), "{id} dangles in {line}:\n{output}");
        }
    }
    output
}

fn record(output: &str, id: u32) -> Option<&str> {
    output.lines().find(|l| l.starts_with(&format!("#{id}=")))
}

#[test]
fn a_set_the_edited_element_also_shares_through_another_relation_is_kept() {
    let output = export_edit("Pset_Dup", "D");
    // #62 still relates #9, so #61 and its member stay as they were.
    assert!(record(&output, 61).is_some_and(|l| l.contains("('4dupSetGlobalId0000001'")), "{output}");
    assert!(record(&output, 60).is_some_and(|l| l.contains("IFCLABEL('d')")), "{output}");
    assert!(record(&output, 62).is_some_and(|l| l.ends_with(",(#9),#61);")), "{output}");
    assert!(record(&output, 63).is_none(), "{output}");
}

#[test]
fn a_set_an_untouched_relation_still_names_is_kept() {
    let output = export_edit("Pset_TwoRels", "T");
    assert!(record(&output, 51).is_some_and(|l| l.contains("('3twoRelSetGlobalId0001'")), "{output}");
    assert!(record(&output, 53).is_some_and(|l| l.ends_with(",(#9),#51);")), "{output}");
    assert!(record(&output, 52).is_none(), "{output}");
}

#[test]
fn a_set_a_type_object_still_names_is_kept() {
    let output = export_edit("Pset_Typed", "Y");
    assert!(record(&output, 81).is_some_and(|l| l.contains("('5typeSetGlobalId000001'")), "{output}");
    assert!(record(&output, 70).is_some_and(|l| l.contains(",(#81),")), "{output}");
    assert!(record(&output, 82).is_none(), "{output}");
}
