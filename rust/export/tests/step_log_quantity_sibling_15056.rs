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

#[test]
fn a_named_unit_leaves_the_other_set_of_the_name_as_it_is() {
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
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Twin","propName":"A","newValue":7,"quantityType":0,"unit":"METRE"}]}"#,
    )
    .expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("the log applies");
    for line in SIBLING {
        assert!(out.contains(line), "{line} is missing from\n{out}");
    }
    assert!(!out.contains("#21="), "{out}");
    assert!(out.contains(",7.,$);"), "{out}");
}
