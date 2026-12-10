// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Integration tests for sparse-prepass shard type interning (`scan_shard_with_types`).

use ifc_lite_core::EntityScanner;
use ifc_lite_processing::scan_shard_with_types;

#[test]
fn scan_shard_with_types_interns_every_record_type_matching_serial_scanner() {
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('a',$,'P',$,$,$,$,$,$);\n\
#2=IfcWall('b',$,'W1',$,$,$,$,$);\n\
#3=IFCWALL('c',$,'W2',$,$,$,$,$);\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IfcWall('d',$,'W3',$,$,$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let shard = scan_shard_with_types(content, 0, content.len());
    let indices = shard.type_indices.expect("type_indices present");
    let strings = shard.type_strings.expect("type_strings present");
    assert_eq!(indices.len(), shard.records.len());

    let mut serial = EntityScanner::new(content);
    let mut expected = Vec::new();
    while let Some((id, ty, _, _)) = serial.next_entity() {
        expected.push((id, ty.to_string()));
    }
    assert_eq!(expected.len(), shard.records.len());
    for (i, &(id, _, _)) in shard.records.iter().enumerate() {
        assert_eq!(id, expected[i].0);
        assert_eq!(strings[indices[i] as usize], expected[i].1);
    }
    // Repeated exact spellings reuse the same interned index.
    assert_eq!(indices[1], indices[4]);
    assert_ne!(indices[1], indices[2]);
}

#[test]
fn scan_shard_with_types_keeps_exactly_u16_max_plus_one_distinct_types() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for i in 0..=u16::MAX as u32 {
        content.push_str(&format!("#{}=IFCTYPE{i}();\n", i + 1));
    }
    content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let shard = scan_shard_with_types(content.as_bytes(), 0, content.len());
    let indices = shard.type_indices.expect("65,536 distinct types fit u16");
    let strings = shard.type_strings.expect("type_strings present at exact u16 boundary");
    assert_eq!(indices.len(), 65_536);
    assert_eq!(strings.len(), 65_536);
    assert_eq!(indices[0], 0);
    assert_eq!(indices[65_535], u16::MAX);
    assert_eq!(strings[65_535], "IFCTYPE65535");
}

#[test]
fn scan_shard_with_types_drops_type_columns_cleanly_past_u16_capacity() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for i in 0..=(u16::MAX as u32 + 1) {
        content.push_str(&format!("#{}=IFCTYPE{i}();\n", i + 1));
    }
    content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let shard = scan_shard_with_types(content.as_bytes(), 0, content.len());
    assert_eq!(shard.records.len(), 65_537);
    assert!(shard.classes.is_some());
    assert!(shard.type_indices.is_none());
    assert!(shard.type_strings.is_none());
}
