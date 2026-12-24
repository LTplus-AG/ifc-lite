// SPDX-License-Identifier: MPL-2.0

use std::io::{self, Write};

use super::{Changed, Finished};

fn change(record: u32, attribute: &str, written: Option<&str>) -> Changed {
    Changed { record, attribute: attribute.into(), written: written.map(Into::into), message: format!("{record}.{attribute}") }
}

/// What `keep` leaves of `changes`, with `file` written `step` bytes at a time.
fn kept(file: &str, step: usize, schema: &str, changes: &[Changed]) -> Vec<String> {
    let mut sink = io::sink();
    let mut finished = Finished::new(&mut sink, changes.iter().map(|c| c.record).collect());
    for part in file.as_bytes().chunks(step) {
        finished.write_all(part).unwrap();
    }
    finished.keep(changes.to_vec(), schema).into_iter().map(|c| c.message).collect()
}

const FILE: &str = "DATA;\n#1=IFCSITE('guid',$,'A;\n#2=x','it''s',$,$,$,$,.ELEMENT.,(47,3,3),$,0.,$,$);\n\
#20 = IFCPROPERTYSINGLEVALUE('N 3',$,IFCINTEGER(3),$);\n#21=IFCPROPERTYSINGLEVALUE('N',$,$,$);\n\
#22=IFCPROPERTYSINGLEVALUE('N',$,IFCREAL(3.),$);\nENDSEC;\n";

#[test]
fn a_change_is_kept_only_if_the_finished_record_holds_it_14870() {
    let changes = [
        change(1, "RefLatitude", Some("3")),
        change(1, "RefLatitude", Some("3")),
        change(1, "RefLatitude", Some("3")), // the list holds only two
        change(1, "RefLatitude", Some("4")),
        change(1, "RefLongitude", Some("3")),
        change(1, "NoSuchAttribute", Some("3")),
        change(9, "RefLatitude", Some("3")), // not in the file
        change(20, "NominalValue", Some("3")),
        change(20, "Name", Some("3")), // only inside a string
        change(20, "NominalValue", None),
        change(21, "NominalValue", None),
        change(22, "NominalValue", Some("3")), // `3.` is a REAL
    ];
    let expected = ["1.RefLatitude", "1.RefLatitude", "20.NominalValue", "21.NominalValue"];
    for step in [1, 7, FILE.len()] {
        assert_eq!(kept(FILE, step, "IFC4", &changes), expected, "{step} bytes at a time");
    }
}

#[test]
fn the_riser_count_keeps_its_line_under_its_other_name_14870() {
    let stairs = "#5=IFCSTAIRFLIGHT('guid',$,$,$,$,$,$,$,3,$,$,$);\n";
    for (schema, noted) in [("IFC2X3", "NumberOfRisers"), ("IFC4", "NumberOfRiser")] {
        assert_eq!(kept(stairs, 64, schema, &[change(5, noted, Some("3"))]).len(), 1, "{schema}");
    }
}

#[test]
fn a_record_that_cannot_be_read_keeps_its_line_14870() {
    assert_eq!(kept("#5=IFCSITE('a',(3;\n", 64, "IFC4", &[change(5, "RefLatitude", Some("3"))]).len(), 1);
}

#[test]
fn the_file_passes_through_unchanged_14870() {
    let mut out = Vec::new();
    Finished::new(&mut out, [1, 20].into()).write_all(FILE.as_bytes()).unwrap();
    assert_eq!(out, FILE.as_bytes());
}
