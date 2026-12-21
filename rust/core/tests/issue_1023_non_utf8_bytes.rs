// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};

fn fixture() -> Vec<u8> {
    let mut bytes = b"ISO-10303-21;\nHEADER;\nFILE_NAME('caf?',$,$,$,$,$,$);\nENDSEC;\nDATA;\n#1=IFCWALL('guid',$,'M?rz',$,$,$,$,$);\n#2=IFCCARTESIANPOINT((1.,2.,3.));\nENDSEC;\nEND-ISO-10303-21;\n".to_vec();
    for byte in &mut bytes {
        if *byte == b'?' {
            *byte = 0xe9;
        }
    }
    bytes
}

/// The two records as written, with `0xe9` where the fixture has `?`: hand
/// spelled, so a span that ends early or late cannot match.
const WALL: &[u8] = b"#1=IFCWALL('guid',$,'M\xe9rz',$,$,$,$,$);";
const POINT: &[u8] = b"#2=IFCCARTESIANPOINT((1.,2.,3.));";

#[test]
fn issue_1023_scanner_accepts_non_utf8_and_preserves_offsets() {
    let bytes = fixture();
    let mut scanner = EntityScanner::new(&bytes);

    let (id, type_name, start, end) = scanner.next_entity().unwrap();
    assert_eq!((id, type_name), (1, "IFCWALL"));
    assert_eq!(&bytes[start..end], WALL);

    // The scan resumes after the non-UTF-8 record, at the right byte.
    let (id, type_name, start, end) = scanner.next_entity().unwrap();
    assert_eq!((id, type_name), (2, "IFCCARTESIANPOINT"));
    assert_eq!(&bytes[start..end], POINT);
    assert!(scanner.next_entity().is_none());
}

#[test]
fn issue_1023_decoder_lossily_decodes_only_the_invalid_string() {
    let bytes = fixture();
    let index = build_entity_index(&bytes);
    let mut decoder = EntityDecoder::with_index(&bytes, index);

    let wall = decoder.decode_by_id(1).unwrap();
    assert_eq!(wall.get_string(0), Some("guid"));
    assert_eq!(wall.get_string(2), Some("M\u{fffd}rz"));

    let point = decoder.decode_by_id(2).unwrap();
    let coords: Vec<Option<f64>> = point.get_list(0).unwrap().iter().map(|v| v.as_float()).collect();
    assert_eq!(coords, [Some(1.0), Some(2.0), Some(3.0)]);
    // The raw bytes keep the original byte; only the decoded string is lossy.
    assert_eq!(decoder.get_raw_bytes(1), Some(WALL));
}
