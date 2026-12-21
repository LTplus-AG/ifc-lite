// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::NumberedRecords;
use ifc_lite_core::EntityScanner;

/// `(id, lineNumber)` exactly as `scanEntitiesFast` pairs them.
fn scanned_lines(content: &[u8]) -> Vec<(u32, usize)> {
    NumberedRecords::new(content).map(|(id, _, _, _, line)| (id, line)).collect()
}

// #14048: newlines INSIDE a multi-line record (a wrapped point list, a
// comment) are real lines. Resuming the count at each record's end skipped
// them, so every record after the first wrapped one reported a line too low.
#[test]
fn line_numbers_count_newlines_inside_multi_line_records() {
    let content = b"ISO-10303-21;\n\
HEADER;\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINTLIST3D(\n\
  ((0.,0.,0.),\n\
   (1.,0.,0.)));\n\
#2=IFCWALL('0123456789abcdefghijkl',$,\n\
  /* wrapped\n\
     comment */ 'W',$,$,$,$,$);\n\
#3=IFCDIRECTION((0.,0.,1.));\n\
ENDSEC;\n\
END-ISO-10303-21;\n";
    assert_eq!(scanned_lines(content), [(1, 6), (2, 9), (3, 12)]);
}

// Ground truth on a mixed file: every record's line is one plus the number
// of newlines before its first byte, including CRLF and same-line records.
#[test]
fn line_numbers_match_newlines_before_each_record() {
    let content = b"DATA;\r\n#10=IFCPOLYLINE((#1,\r\n#2));#11=IFCPOLYLINE((#1,#2));\r\n\r\n\
#12=IFCPROPERTYSINGLEVALUE('a\nb',$,$,$);\n#13=IFCDIRECTION((1.,0.,0.));\n";
    let mut scanner = EntityScanner::new(&content[..]);
    let mut expected = Vec::new();
    while let Some((id, _, start, _)) = scanner.next_entity() {
        expected.push((id, 1 + content[..start].iter().filter(|&&b| b == b'\n').count()));
    }
    assert_eq!(expected, [(10, 2), (11, 3), (12, 5), (13, 7)]);
    assert_eq!(scanned_lines(content), expected);
}
