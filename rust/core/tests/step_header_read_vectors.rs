// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! F4-2 (#7778): the header reader and the scanner's `DATA;` search use one
//! keyword finder over one 256 KiB window. Past it, the scanner walks the
//! header's statements to its marker, up to 4 MiB.
//!
//! The shared vectors (`fixtures/step_header_read_vectors.json`) are also read
//! by `packages/parser/test/source-header-read-vectors.test.ts`. The scanner
//! cases below are Rust-only: the TypeScript scanner has its own marker walk.

use ifc_lite_core::parser::header::{
    declared_schemas, declared_schemas_bounded, decode_string_list, extract_record_args,
    split_top_level, MAX_HEADER_BYTES,
};
use ifc_lite_core::EntityScanner;

fn strings(value: &serde_json::Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_owned()).collect()
}

#[test]
fn header_reader_matches_the_shared_vectors() {
    let doc: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/step_header_read_vectors.json")).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 10, "the fixture shrank to {} cases", cases.len());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let pad = " ".repeat(case["padBefore"].as_u64().unwrap_or(0) as usize);
        let text = case["text"].as_str().unwrap().replace("{pad}", &pad);
        if let Some(expected) = case.get("schemas") {
            assert_eq!(declared_schemas_bounded(text.as_bytes()), strings(expected), "{name}: schemas");
        }
        if let Some(expected) = case.get("description") {
            let record = extract_record_args(&text, "FILE_DESCRIPTION").expect(name);
            let parts = split_top_level(&record);
            assert_eq!(decode_string_list(&parts[0]), strings(expected), "{name}: description");
        }
    }
}

/// The ids a scanner yields from `content`.
fn ids(content: &str) -> Vec<u32> {
    let mut scanner = EntityScanner::new(content);
    let mut out = Vec::new();
    while let Some((id, ..)) = scanner.next_entity() {
        out.push(id);
    }
    out
}

const BODY: &str = "#1=IFCWALL('a',$);\nENDSEC;\nEND-ISO-10303-21;\n";

/// CORE-9: the marker is a keyword like any other. Before F4-2 it was the
/// exact bytes `DATA;`, so only the first marker spelling found the section
/// start: for the others the scan began at the top of the file and read `#99`,
/// a record inside a header literal, as part of the model.
#[test]
fn the_data_marker_is_a_keyword_not_an_exact_byte_string() {
    let decoy = "FILE_DESCRIPTION(('#99=IFCWALL($); decoy'),'2;1');\n";
    for marker in ["DATA;", "DATA ;", "data;", "DATA\n/* c */;", "DATA('model',('IFC4'));", "Data ( 'm' , ( 'IFC4' ) ) ;"] {
        let file = format!("ISO-10303-21;\nHEADER;\n{decoy}ENDSEC;\n{marker}\n{BODY}");
        assert_eq!(ids(&file), vec![1], "marker {marker:?}");
    }
}

/// `METADATA;` ends in the bytes `DATA;`; a header field can say so too.
#[test]
fn a_longer_identifier_ending_in_data_is_not_the_marker() {
    let file = format!(
        "ISO-10303-21;\nHEADER;\nMETADATA;\nFILE_DESCRIPTION(('#99=IFCWALL($); decoy'),'2;1');\nENDSEC;\nDATA;\n{BODY}"
    );
    assert_eq!(ids(&file), vec![1]);
}

/// CORE-9, #12846 follow-up: the scanner finds the marker in the bounded
/// readers' 256 KiB window, and past it by walking the header's statements
/// (up to the 4 MiB cap, see `the_walk_past_the_window_is_capped`).
#[test]
fn the_scanner_finds_the_marker_past_the_window() {
    assert_eq!(MAX_HEADER_BYTES, 256 * 1024);
    let decoy = "FILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\n";
    let pad = "/* ".to_owned() + &"x".repeat(100_000) + " */\n";
    let file = format!("ISO-10303-21;\nHEADER;\n{pad}{decoy}ENDSEC;\nDATA;\n{BODY}");
    assert_eq!(ids(&file), vec![1]);
    // Past the bounded readers' window too.
    let far = " ".repeat(MAX_HEADER_BYTES);
    let file = format!("ISO-10303-21;\nHEADER;\n{far}{decoy}DATA;\n{BODY}");
    assert_eq!(ids(&file), vec![1]);
}

/// A hostile header costs one pass: a `/*` that never closes ends the search
/// instead of being re-tried at every later `/*` (the old `Lex` memo).
#[test]
fn a_run_of_unclosed_comment_openers_is_one_pass() {
    use ifc_lite_core::parser::header::{find_keyword_then, Then};
    let hostile = format!("HEADER;\n{}\nFILE_SCHEMA((", "/* ".repeat(80_000));
    assert!(!hostile.contains("*/"));
    assert_eq!(find_keyword_then(hostile.as_bytes(), b"FILE_SCHEMA", Then::Paren), None);
    let packed = format!("HEADER;\n{}FILE_SCHEMA((", "/*x*/".repeat(50_000));
    let hit = find_keyword_then(packed.as_bytes(), b"FILE_SCHEMA", Then::Paren).unwrap();
    assert_eq!(hit.then, packed.len() - 2);
}

/// A HEADER longer than the window still ends at its own marker. Scanning it
/// from the top read `#99=IFCWALL($);`, text inside a header literal, as a
/// record of the model (#12846 follow-up).
#[test]
fn a_header_longer_than_the_window_is_skipped_to_its_marker() {
    let pad = "x".repeat(MAX_HEADER_BYTES);
    let file = format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('{pad}#99=IFCWALL($);'),'2;1');\nENDSEC;\nDATA;\n{BODY}");
    assert_eq!(ids(&file), vec![1]);
}

/// A record whose type is `DATA` is not the marker, however it is written:
/// a DATA section handed over without its HEADER keeps the records before it
/// (#12748 follow-up).
#[test]
fn a_record_named_data_is_not_the_marker() {
    for record in ["#7=DATA('x');", "#7 = data ('x') ;", "#7=/*c*/DATA('x');"] {
        assert_eq!(ids(&format!("#1=IFCWALL('a',$);\n{record}\n#9=IFCSLAB('b',$);\n")), vec![1, 7, 9], "{record}");
    }
    let file = format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\nENDSEC;\nDATA;\n#7=DATA('x');\n{BODY}");
    assert_eq!(ids(&file), vec![7, 1]);
}

/// ISO 10303-21 ed.3 ANCHOR and REFERENCE sections sit between the HEADER and
/// the DATA section; a REFERENCE entry starts with `#` and is not a record
/// (#12846 follow-up).
#[test]
fn ed3_sections_before_the_marker_are_skipped() {
    let file = format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nANCHOR;\n<a>=#7;\nENDSEC;\nREFERENCE;\n#99=<http://x.ifc#w>;\nENDSEC;\nDATA;\n{BODY}"
    );
    assert_eq!(ids(&file), vec![1]);
}

const DECOY: &str = "FILE_DESCRIPTION(('#99=IFCWALL($); decoy'),'2;1');\n";

/// A header missing the `;` before the marker still ends at it, so the decoy
/// in its string is not read (#12846 follow-up).
#[test]
fn a_marker_after_a_missing_semicolon_is_found() {
    for (closing, marker) in [("ENDSEC\n", "DATA;\n"), ("FILE_SCHEMA(('IFC4'))\n", "DATA;\n")] {
        let file = format!("ISO-10303-21;\nHEADER;\n{DECOY}{closing}{marker}{BODY}");
        assert_eq!(ids(&file), vec![1], "{closing:?}");
    }
}

/// A record before `ISO-10303-21;` does not end the header the schema is
/// read from (#12846 follow-up).
#[test]
fn a_record_before_the_header_does_not_hide_its_schema() {
    let file = "#5=IFCWALL('a',$);\nISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
    assert_eq!(declared_schemas(file.as_bytes()), vec!["IFC4".to_owned()]);
}

/// The same with the record before the header named `DATA`: the scanner does
/// not take such a record for the marker (`a_record_named_data_is_not_the_marker`),
/// so the schema reader must not end the header at it either.
#[test]
#[ignore = "defect #14168: header.rs schema_values_before_section ends the header window at the first DATA( keyword anywhere, so a #7=DATA('x'); record before ISO-10303-21; makes declared_schemas return []"]
fn a_record_named_data_before_the_header_does_not_hide_its_schema() {
    let file = "#7=DATA('x');\nISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
    assert_eq!(declared_schemas(file.as_bytes()), vec!["IFC4".to_owned()]);
    assert_eq!(declared_schemas_bounded(file.as_bytes()), vec!["IFC4".to_owned()]);
}

/// A header with no `DATA` marker statement (a `;` missing after `DATA`, or
/// no `DATA` at all) has nothing that says where the model data starts: the
/// scan starts at the top, as for a partial file, and reads the header's
/// strings too (#12846 follow-up).
#[test]
fn a_header_without_a_marker_is_scanned_from_the_top() {
    let body = "#1=IFCWALL('a',$);\n#2=IFCSLAB('b',$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let decoy = "FILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\n";
    for tail in ["ENDSEC;\n", "ENDSEC;\nDATA\n", "ENDSEC\n", "ENDSEC;\nDATA /* c */ ", "ENDSEC\nDATA\n", "ENDSEC;\nFOO\n"] {
        let file = format!("ISO-10303-21;\nHEADER;\n{decoy}FILE_SCHEMA(('IFC4'));\n{tail}{body}");
        assert_eq!(ids(&file), vec![99, 1, 2], "tail {tail:?}");
    }
}

/// Inputs a statement walk from the top read differently from the window
/// search: a record before or inside the header, or two files joined. The
/// window search's answer stands (#12846 follow-up).
#[test]
fn a_marker_in_the_window_is_the_answer_for_malformed_headers() {
    let header = "FILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\n";
    let schema = "FILE_SCHEMA(('IFC4'));\n";
    let tail = "ENDSEC;\nDATA;\n#1=IFCWALL('a',$);";
    for file in [
        format!("ISO-10303-21;\n#5=IFCSLAB('x',$);\nHEADER;\n{header}{schema}{tail}"),
        format!("ISO-10303-21;\nHEADER;\n{header}#5=IFCSLAB('x',$);\n{schema}{tail}"),
        format!("#5=IFCSLAB('x',$);\nISO-10303-21;\n{header}{schema}{tail}"),
    ] {
        assert_eq!(ids(&file), vec![1], "{file}");
        assert_eq!(declared_schemas(file.as_bytes()), vec!["IFC4".to_owned()], "{file}");
        assert_eq!(declared_schemas_bounded(file.as_bytes()), vec!["IFC4".to_owned()], "{file}");
    }
    // A record named DATA after `HEADER;` is still taken for the marker.
    let named = format!("ISO-10303-21;\nHEADER;\n{header}#8=DATA;\n{schema}ENDSEC;\n#1=IFCWALL('a',$);");
    assert_eq!(ids(&named), vec![1]);
    let joined = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;END-ISO-10303-21;ISO-10303-21;HEADER;FILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');ENDSEC;DATA;#1=IFCWALL('a',$);";
    assert_eq!(ids(joined), vec![1]);
    assert_eq!(declared_schemas(joined.as_bytes()), vec!["IFC4".to_owned()]);
}

/// The walk past the window stops at 4 MiB: a header that never reaches its
/// marker before then is scanned from the top, so a file of header-like
/// statements costs at most that walk per scanner (#12846 follow-up).
#[test]
fn the_walk_past_the_window_is_capped() {
    let filler = "a;".repeat(2 * 1024 * 1024 + 1);
    let file = format!("ISO-10303-21;\nHEADER;\n{filler}{DECOY}ENDSEC;\nDATA;\n{BODY}");
    assert_eq!(ids(&file), vec![99, 1]);
}

/// Long comments between header statements, together past the window, do not
/// end the walk (#12846 follow-up).
#[test]
fn long_comments_between_header_statements_do_not_end_the_walk() {
    let comment = format!("/* {} */\n", "x".repeat(400_000));
    let file = format!(
        "ISO-10303-21;\nHEADER;\n{comment}{comment}{comment}FILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\nENDSEC;\nDATA;\n{BODY}"
    );
    assert_eq!(ids(&file), vec![1]);
}

/// A malformed first line is not a header to walk, but its marker is still
/// found in the bounded readers' window (#12846 follow-up).
#[test]
fn a_malformed_first_line_still_finds_the_marker() {
    for first in ["ISO_10303_21;", "ISO 10303-21;", "STEP;"] {
        let file = format!("{first}\nHEADER;\n{DECOY}ENDSEC;\nDATA;\n{BODY}");
        assert_eq!(ids(&file), vec![1], "first line {first:?}");
    }
}

/// Records before the header: the header's strings are still not read as
/// records (#12846 follow-up).
#[test]
fn a_record_before_the_header_does_not_make_the_header_records() {
    let file = format!("#5=IFCWALL('a',$);\nISO-10303-21;\nHEADER;\n{DECOY}ENDSEC;\nDATA;\n{BODY}");
    assert_eq!(ids(&file), vec![1]);
}

/// Records before a header with no DATA marker are kept: without the marker
/// nothing says where the model data starts (#12846 follow-up).
#[test]
fn records_before_a_header_without_a_marker_are_kept() {
    let file = "#5=IFCWALL('a',$);\nISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n#1=IFCWALL('b',$);\n";
    let found = ids(file);
    assert!(found.contains(&5) && found.contains(&1), "{found:?}");
}

/// A REFERENCE section over the model's records, closed but with no DATA
/// marker: the records are kept (#12846 follow-up).
#[test]
fn records_in_a_reference_section_without_a_marker_are_kept() {
    let file = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nREFERENCE;\n#1=IFCWALL('a',$);\n#2=IFCSLAB('b',$);\nENDSEC;\nEND-ISO-10303-21;\n";
    assert_eq!(ids(file), vec![1, 2]);
}

/// An ANCHOR or REFERENCE section that never closes, over the model's
/// records, with no DATA marker: the records are kept (#12846 follow-up).
#[test]
fn records_in_an_unclosed_reference_section_are_kept() {
    for section in ["REFERENCE", "ANCHOR"] {
        let file = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n{section};\n#1=IFCWALL('a',$);\n#2=IFCSLAB('b',$);\nEND-ISO-10303-21;\n");
        assert_eq!(ids(&file), vec![1, 2], "{section}");
    }
}

/// An ed.3 marker that starts in the window but whose list closes past it is
/// found by the walk, so the decoy in the header is not read (#12846
/// follow-up).
#[test]
fn an_ed3_marker_list_that_closes_past_the_window_is_found() {
    let head = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('#99=IFCWALL($);";
    let tail = "'),'2;1');\nENDSEC;\n";
    let pad = "x".repeat(MAX_HEADER_BYTES - head.len() - tail.len() - 8);
    let file = format!("{head}{pad}{tail}DATA('model',('IFC4'));\n{BODY}");
    assert!(file.find("DATA(").unwrap() + 5 < MAX_HEADER_BYTES && file.find("));").unwrap() > MAX_HEADER_BYTES);
    assert_eq!(ids(&file), vec![1]);
}
