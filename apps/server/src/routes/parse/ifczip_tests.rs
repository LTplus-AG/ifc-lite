// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How the server answers a refused `.ifcZIP` (issue #1494). The unwrap rule
//! itself is `ifc_lite_processing::unwrap_ifczip`'s and is tested there; these
//! pin the mapping of each refusal onto a status and its message.

use super::*;
use std::io::{Cursor, Write};
use zip::write::{SimpleFileOptions, ZipWriter};

const STEP: &str = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;";
const BIG: usize = 512 * 1024 * 1024;

fn make_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, content) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    buf.into_inner()
}

#[test]
fn extracts_the_single_model_entry() {
    let zip = make_zip(&[("model.ifc", STEP)]);
    let out = unwrap_ifczip(&zip, BIG, 512).unwrap();
    assert!(matches!(&out, Cow::Owned(model) if model == STEP.as_bytes()));
}

/// Not a zip: borrowed back, so `decode_upload` goes on to the gzip check.
#[test]
fn bytes_that_are_not_a_zip_come_back_borrowed() {
    assert!(matches!(unwrap_ifczip(STEP.as_bytes(), BIG, 512).unwrap(), Cow::Borrowed(_)));
}

#[test]
fn no_model_entry_is_a_400_naming_it() {
    let err = unwrap_ifczip(&make_zip(&[("readme.txt", "hello")]), BIG, 512).unwrap_err();
    assert!(matches!(err, ApiError::BadRequest(m) if m.contains("no .ifc/.ifcxml entry")));
}

#[test]
fn several_model_entries_is_a_400_naming_them() {
    let err = unwrap_ifczip(&make_zip(&[("a.ifc", STEP), ("b.ifc", STEP)]), BIG, 512).unwrap_err();
    assert!(matches!(err, ApiError::BadRequest(m) if m.contains("2 model files (a.ifc, b.ifc)")));
}

#[test]
fn an_entry_over_the_ceiling_is_a_413_in_megabytes() {
    let err = unwrap_ifczip(&make_zip(&[("model.ifc", STEP)]), 10, 1).unwrap_err();
    assert!(matches!(err, ApiError::FileTooLarge { max_mb: 1 }));
}

#[test]
fn an_unreadable_archive_is_a_400_naming_the_reader() {
    let zip = make_zip(&[("model.ifc", STEP)]);
    let err = unwrap_ifczip(&zip[..zip.len() / 2], BIG, 512).unwrap_err();
    assert!(matches!(err, ApiError::BadRequest(m) if m.starts_with("Failed to read .ifcZIP archive")));
}

/// IfcOpenShell's `wall-with-opening-and-window_ifcxml_format.ifczip` wraps an
/// ifcXML model. The unwrap accepts it as the model entry (as the browser
/// does), and nothing here reads XML: parsed as STEP it came back as a 200
/// with zero entities. The upload is refused instead, as the browser's
/// `parseModel` refuses it.
#[test]
fn an_ifcxml_model_entry_is_a_400_not_an_empty_model() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ifcXML xmlns="http://www.buildingsmart-tech.org/ifcXML/IFC4/final"><IfcProject id="i1"/></ifcXML>"#;
    let zip = make_zip(&[("wall-with-opening-and-window.ifcxml", xml)]);
    let err = decode_upload(bytes::Bytes::from(zip), BIG, 512).unwrap_err();
    assert!(matches!(&err, ApiError::BadRequest(m) if m.contains("is ifcXML, which is not supported")), "{err:?}");
}

/// The signature may follow a byte-order mark, blank lines and a comment of
/// any length, as the STEP parser reads it.
#[test]
fn a_step_model_entry_is_decoded() {
    let banner = format!("/* {} */", "exporter banner ".repeat(40));
    let zip = make_zip(&[("model.ifc", &format!("\u{feff}\n\n{banner}\n{STEP}"))]);
    let out = decode_upload(bytes::Bytes::from(zip), BIG, 512).unwrap();
    assert!(out.ends_with(STEP.as_bytes()));
}

/// Anything else is refused without calling it ifcXML.
#[test]
fn a_model_entry_that_is_not_step_is_a_400() {
    let zip = make_zip(&[("model.ifc", "not a model")]);
    let err = decode_upload(bytes::Bytes::from(zip), BIG, 512).unwrap_err();
    assert!(matches!(&err, ApiError::BadRequest(m) if m.contains("is not an IFC-SPF (STEP) file")), "{err:?}");
}
