// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15056: an edit that names a unit is about one of two quantity sets of one
//! name, and the other one stays the record of the file. No parity case: the
//! TypeScript writer also writes the unit, which this one drops (#14673).

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const SIBLING: [&str; 3] = [
    "#24=IFCQUANTITYLENGTH('A','two',#30,1.,'x*y');",
    "#26=IFCELEMENTQUANTITY('1AAAAAAAAAAAAAAAAAA026',$,'Twin','second','two',(#24));",
    "#27=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA027',$,$,$,(#10),#26);",
];

/// `Twin` twice, and an edit of `A` in the set `name` that names a unit, after `renames`.
fn edited(renames: &str, name: &str) -> String {
    let source = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCWALL('1AAAAAAAAAAAAAAAAAA010',$,'W1',$,$,$,$,$,$);\n\
#21=IFCQUANTITYLENGTH('A','one',$,1.,$);\n\
#22=IFCELEMENTQUANTITY('1AAAAAAAAAAAAAAAAAA022',$,'Twin','first','one',(#21));\n\
#23=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA023',$,$,$,(#10),#22);\n\
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        SIBLING.join("\n")
    );
    let log = MutationLog::from_json(
        &format!(r#"{{"mutations":[{renames}{{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"{name}","propName":"A","newValue":7,"quantityType":0,"unit":"METRE"}}]}}"#),
    )
    .expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("the log applies");
    out
}

fn assert_sibling_stays(out: &str, sibling: &[&str]) {
    for line in sibling {
        assert!(out.contains(line), "{line} is missing from\n{out}");
    }
    assert!(!out.contains("#21="), "{out}");
    assert!(out.contains(",7.,$);"), "{out}");
    let replaced_rel = out.find("'1AAAAAAAAAAAAAAAAAA023'").expect("replacement relation keeps #23 GlobalId");
    let sibling_rel = out.find("#27=").expect("sibling relation stays");
    assert!(replaced_rel < sibling_rel, "replacement relation must stay before untouched sibling #27:\n{out}");
}

#[test]
fn a_named_unit_leaves_the_other_set_of_the_name_as_it_is() {
    assert_sibling_stays(&edited("", "Twin"), &SIBLING);
}

/// Neither set was called `R` in the file: the first one that has the quantity owns the edit.
#[test]
fn a_named_unit_leaves_the_other_of_two_sets_renamed_to_one_name_as_it_is() {
    let rename = |id: u32| format!(r#"{{"type":"UPDATE_ATTRIBUTE","entityId":{id},"attributeName":"Name","newValue":"R"}},"#);
    let set = SIBLING[1].replace("'Twin'", "'R'");
    assert_sibling_stays(&edited(&(rename(22) + &rename(26)), "R"), &[SIBLING[0], &set, SIBLING[2]]);
}

/// An untouched quantity whose Unit record was deleted must be regenerated without the deleted reference.
#[test]
fn deleted_unit_on_untouched_quantity_is_not_reused() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#10=IFCWALL('1AAAAAAAAAAAAAAAAAA010',$,'W1',$,$,$,$,$,$);\n\
#20=IFCQUANTITYLENGTH('L',$,$,5.,$);\n\
#21=IFCQUANTITYAREA('Untouched','keep',#30,3.,'A*B');\n\
#22=IFCELEMENTQUANTITY('1AAAAAAAAAAAAAAAAAA022',$,'Q',$,$,(#20,#21));\n\
#23=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA023',$,$,$,(#10),#22);\n\
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let log = MutationLog::from_json(
        r#"{"mutations":[{"type":"DELETE_ENTITY","entityId":30},{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q","propName":"L","newValue":7,"quantityType":0}]}"#,
    )
    .expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("the log applies");
    assert!(!out.contains("#30"), "deleted unit #30 must not appear in output:\n{out}");
    assert!(out.contains("IFCQUANTITYAREA('Untouched',$,$,3.,$);"), "untouched quantity should regenerate without #30:\n{out}");
    assert!(out.contains("IFCQUANTITYLENGTH('L',$,$,7.,$);"), "edited quantity should be written:\n{out}");
}
