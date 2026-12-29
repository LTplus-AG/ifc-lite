// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14168: the header schema reader ends the header where the entity scanner
//! does. A record whose type is `DATA` before any `HEADER;` is not the
//! section marker to the scanner (`a_record_named_data_is_not_the_marker` in
//! `step_header_read_vectors.rs`), so it must not end the window
//! `declared_schemas` and `declared_schemas_bounded` read `FILE_SCHEMA` from.

use ifc_lite_core::parser::header::{declared_schemas, declared_schemas_bounded, MAX_HEADER_BYTES};
use ifc_lite_core::EntityScanner;

fn ifc4() -> Vec<String> {
    vec!["IFC4".to_owned()]
}

/// Both schema readers, unbounded and bounded.
fn both(file: &str) -> (Vec<String>, Vec<String>) {
    (declared_schemas(file.as_bytes()), declared_schemas_bounded(file.as_bytes()))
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

/// The issue's minimal repro.
#[test]
fn a_record_named_data_before_the_header_keeps_its_schema_14168() {
    let file = "#7=DATA('x');\nISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
    assert_eq!(both(file), (ifc4(), ifc4()));
}

/// The record spellings the scanner already skips: trivia round `=`, a
/// comment before the keyword, lowercase, and the bare `DATA;` form. For each
/// the scanner and the schema reader agree that the header is still ahead.
#[test]
fn every_record_spelling_the_scanner_skips_keeps_the_schema_14168() {
    let tail = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('a',$);\nENDSEC;\n";
    for record in ["#7=DATA('x');", "#7 = data ('x') ;", "#7=/*c*/DATA('x');", "#7=\r\n\tData\t('x');", "#7=DATA;"] {
        let file = format!("{record}\n{tail}");
        assert_eq!(both(&file), (ifc4(), ifc4()), "{record}");
        assert_eq!(ids(&file), vec![1], "the scanner skips the header after {record}");
    }
}

/// The marker itself still ends the header, however it is written: a header
/// that omits its `ENDSEC;` stops at `DATA;` and does not read a schema from
/// the model body, in every spelling the scanner accepts.
#[test]
fn the_marker_still_ends_a_header_missing_its_endsec_14168() {
    for marker in ["DATA;", "data;", "DATA ;", "DATA\n/* c */;", "DATA('m',('IFC4'));", "Data ( 'm' , ( 'IFC4' ) ) ;"] {
        let file = format!("ISO-10303-21;\nHEADER;\n/* note */\n{marker}\nFILE_SCHEMA(('IFC2X3'));\n#1=IFCWALL('a',$);\n");
        assert_eq!(both(&file), (vec![], vec![]), "{marker}");
    }
}

/// Real headers are unchanged: comments, odd whitespace, a lowercase `data;`
/// marker, and a record named DATA inside the header (taken for the marker,
/// as the scanner takes it).
#[test]
fn real_headers_read_as_before_14168() {
    let file = "ISO-10303-21;\r\nHEADER;\r\n/* exported */\r\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\r\n\
                FILE_NAME('a.ifc','2026-01-01T00:00:00',(''),(''),'','','');\r\n\
                \tfile_schema /* s */ ( ( 'IFC4' ) ) ;\r\nENDSEC;\r\ndata;\r\n#1=IFCWALL('a',$);\r\nENDSEC;\r\n";
    assert_eq!(both(file), (ifc4(), ifc4()));
    let named = "ISO-10303-21;\nHEADER;\n#8=DATA;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n";
    assert_eq!(both(named), (vec![], vec![]));
}

/// The bounded reader stays bounded: a schema past its window is not read,
/// even behind a skipped `DATA` record.
#[test]
fn the_bounded_reader_stays_within_its_window_14168() {
    let pad = " ".repeat(MAX_HEADER_BYTES);
    let file = format!("#7=DATA('x');\nISO-10303-21;\nHEADER;\n{pad}FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
    assert_eq!(declared_schemas_bounded(file.as_bytes()), Vec::<String>::new());
    assert_eq!(declared_schemas(file.as_bytes()), ifc4());
}
