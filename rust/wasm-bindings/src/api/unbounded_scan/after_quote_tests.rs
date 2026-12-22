// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::wire::{COL_BLOCK_START_LO, COL_GUID_IDS};
use super::UnboundedStreamScanner;

#[derive(Debug, Default, PartialEq)]
struct Scan {
    ids: Vec<u32>,
    entities: u32,
    truncated: u32,
    incomplete: bool,
    names: Vec<String>,
    blocks: Vec<u32>,
}

/// Scan `text` in pushes of `width` bytes. The ids are those of its walls.
fn scan(text: &str, width: usize) -> Scan {
    let mut scanner = UnboundedStreamScanner::new(false);
    let mut scan = Scan::default();
    let pushes = text.as_bytes().chunks(width).map(|push| (push, false)).chain([(&[][..], true)]);
    for (i, (push, last)) in pushes.enumerate() {
        let out = scanner.process_chunk_internal(push, (i * width) as u64, last);
        scan.ids.extend_from_slice(out.col(COL_GUID_IDS));
        scan.entities += out.entity_count;
        scan.truncated += out.truncated_record_count;
        scan.incomplete |= out.truncated_eof;
        scan.blocks.extend_from_slice(out.col(COL_BLOCK_START_LO));
        scan.names.extend(out.spatial_node_names);
    }
    scan
}

fn wall(id: u32, name: &str) -> String {
    format!("#{id}=IFCWALL('{id:022}',$,'{name}',$,$,$,$,$);\n")
}

fn file(header: &str, data: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\n{header}\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n")
}

fn check(text: &str, ids: &[u32], truncated: u32) {
    for width in [1, 2, 3, 7, text.len()] {
        let found = scan(text, width);
        assert_eq!(found.ids, ids, "width {width}\n{text}");
        assert_eq!(found.entities as usize, ids.len(), "width {width}\n{text}");
        assert_eq!(found.truncated, truncated, "width {width}\n{text}");
        assert!(!found.incomplete, "width {width}\n{text}");
    }
}

#[test]
fn an_unescaped_apostrophe_in_the_header_loses_nothing() {
    let data = wall(1, "a") + &wall(2, "b") + &wall(3, "c");
    for header in [
        "FILE_NAME('Bob''s.ifc','',(''),(''),'','','');",
        "FILE_NAME('Bob's.ifc','2020-01-01',(''),(''),'','','');",
        "FILE_NAME('Rock 'n' roll','',(''),(''),'','','');",
        "FILE_NAME('the Smiths'','',(''),(''),'','','');",
        "FILE_NAME('a','',(''),(''),'','','Bob's');",
        "FILE_NAME('Bob's\nfile','',(''),(''),'','','');",
        "FILE_NAME('C:/*/Bob's.ifc','',(''),(''),'','','');",
        "FILE_NAME('Bob' /* it's */ s.ifc','',(''),(''),'','','');",
        "FILE_NAME('Bob'/s.ifc','',(''),(''),'','','');",
        "FILE_NAME('Bob's; ENDSEC; DATA; #9=IFCWALL(9);','',(''),(''),'','','');",
        "FILE_NAME('x; ENDSEC; DATA; #9=IFCWALL(9);','',(''),(''),'','','');",
        // Strings that never close.
        "FILE_NAME('Bob's.ifc);",
        "FILE_NAME('a.ifc);",
        "FILE_NAME('a','',(''),(''),'','','C:/*.ifc);\r",
        "FILE_NAME('Bob's.ifc);\nENDSEC;\n/* it's 'data', */",
        "FILE_SCHEMA(('IFC4'",
        "FILE_SCHEMA(('IFC4' /* c */\r",
        "FILE_NAME('a.ifc);\nENDSEC;\nENDSEC / ;",
        // Text that only looks like the start of DATA, or like a comment.
        "FILE_NAME('a\nENDSEC / ;\nDATA;\n#9=IFCWALL(9);','',(''),(''),'','','');",
        "FILE_NAME('Bob'\n/ENDSEC;\nDATA;\n#9=IFCWALL(9);','',(''),(''),'','','');",
        "FILE_NAME('a\n/* b','',(''),(''),'','','');",
        "FILE_NAME('a\n/* b\nc','',(''),(''),'','','');",
        "FILE_NAME('Bob's\n/* b.ifc);",
        // An edition 3 anchor is a string outside parentheses.
        "FILE_NAME('a','',(''),(''),'','','');\nENDSEC;\nANCHOR;\n<a>='x';\n<b>='y';",
    ] {
        check(&file(header, &data), &[1, 2, 3], 0);
    }
}

#[test]
fn an_unescaped_apostrophe_in_a_record_costs_that_record_and_is_counted() {
    for name in [
        "it's",
        "rock 'n' roll",
        "it's (big",
        "it's /* big",
        "it's; big",
        "it's\n#9\nbig",
        "it's\n #9/* c */big",
        "it's\n#9 big",
        "it'\n#8 s",
        // The commented-out record is no declaration to go on at.
        "it' /* \n#9=IFCWALL('9'); */ s",
    ] {
        let bad = |id| wall(id, name);
        let good = |id| wall(id, "ok");
        check(&file("", &(good(1) + &bad(2) + &good(3))), &[1, 3], 1);
        check(&file("", &(bad(1) + &good(2) + &good(3))), &[2, 3], 1);
        // As the last record it must not hide the end of the section.
        check(&file("", &(good(1) + &good(2) + &bad(3))), &[1, 2], 1);
        // A second one used to set the scan right again, so the records between
        // them went without a word.
        check(&file("", &(bad(1) + &good(2) + &good(3) + &bad(4) + &good(5))), &[2, 3, 5], 2);
    }
}

#[test]
fn an_unclosed_header_string_ends_at_every_form_of_the_data_marker() {
    let data = wall(1, "a") + &wall(2, "b");
    for marker in [
        "\nENDSEC;\nDATA;", "\r\n  endsec ; data ;", "\nENDSEC;DATA;", "\nENDSEC/**/;/***/DATA/* ; */;",
        "\nENDSEC;\nDATA('it',('IFC4'));", "\nENDSEC;\nDATA /* c */ ('it's',('IFC4'));",
        "\n/* end */ ENDSEC;\nDATA;", "\n /* a *//**/\n\tENDSEC;DATA;",
    ] {
        for header in ["FILE_NAME('Bob's.ifc);", "FILE_NAME('a.ifc);", "FILE_SCHEMA(('IFC4'"] {
            let text = format!("ISO-10303-21;\nHEADER;\n{header}{marker}\n{data}ENDSEC;\nEND-ISO-10303-21;\n");
            check(&text, &[1, 2], 0);
        }
    }
}

/// The `\S\` before the marker belongs to the header string, not to the first
/// string of DATA. A push can end between the two.
#[test]
fn an_unclosed_header_string_leaves_nothing_to_the_first_string_of_data() {
    let text = "HEADER;\nFILE_NAME('5\\S\\\nENDSEC;\nDATA;\n#1=IFCWALL('',$);\n#2=IFCWALL('b',$);\nENDSEC;\nEND-ISO-10303-21;\n";
    for width in 1..=text.len() {
        let found = scan(text, width);
        assert_eq!((found.entities, found.truncated, found.incomplete), (2, 0, false), "width {width}");
    }
}

/// `'Smiths'',` reads as a doubled quote, so the string only turns out not to
/// have closed at the next quote in the file.
#[test]
fn an_apostrophe_before_the_closing_quote_costs_every_record_up_to_the_next_quote() {
    let data = wall(1, "a") + &wall(2, "Smiths'") + &wall(3, "c") + &wall(4, "d");
    check(&file("", &data), &[1, 4], 1);
    let points: String = (10..60).map(|id| format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));\n")).collect();
    let data = wall(1, "a") + &wall(2, "Smiths'") + &points + &wall(3, "c") + &wall(4, "d");
    check(&file("", &data), &[1, 4], 1);
}

#[test]
fn a_quote_no_string_can_open_at_costs_at_most_its_record() {
    let around = |bad: &str| file("", &format!("{}{bad}\n{}", wall(1, "a"), wall(3, "c")));
    for bad in ["#2=IFC'WALL('b');", "#2=IFCWALL'b');", "#2='IFCWALL('b');", "#2'=IFCWALL('b');", "#2'=IFCWALL(2);"] {
        check(&around(bad), &[1, 3], 1);
    }
    check(&around("'"), &[1, 3], 0);
    check(&around("it's"), &[1, 3], 0);
}

#[test]
fn a_record_found_after_a_refused_one_starts_at_its_number() {
    for (separator, declaration) in [("\n", "#2="), ("\n  ", "#2 \t="), ("", "#2/*c*/="), ("\r\n", "#2=")] {
        let bad = wall(1, "it's");
        let good = wall(2, "b").replacen("#2=", declaration, 1);
        let text = file("", &format!("{}{separator}{good}", bad.trim_end()));
        check(&text, &[2], 1);
        let start = text.find("#2").unwrap() as u32;
        for width in [1, 5, text.len()] {
            assert_eq!(scan(&text, width).blocks, [start], "{declaration} width {width}");
        }
    }
}

#[test]
fn trivia_after_a_closing_quote_changes_nothing() {
    for after in ["", " ", "\r\n", " /* it's */ ", "\n/**/\n", "/* a *//* b */"] {
        for next in [",", ")"] {
            let data = format!(
                "#1=IFCBUILDINGSTOREY('{:022}',$,'Level 1'{after},$,$,$,$,('x'{after}{next}{}.ELEMENT.,12.5);\n{}",
                1, if next == "," { "$)," } else { "," }, wall(2, "b"),
            );
            for width in [1, 2, 3, 7, data.len()] {
                let found = scan(&file("", &data), width);
                assert_eq!((found.entities, found.truncated, found.incomplete), (2, 0, false), "{data}");
                assert_eq!(found.names, ["Level 1"], "{data}");
                assert_eq!(found.ids, [1, 2], "{data}");
            }
        }
    }
    // A `''` that a writer wrapped is still one apostrophe.
    check(&file("", &(wall(1, "it'\r\n's") + &wall(2, "b"))), &[1, 2], 0);
}
