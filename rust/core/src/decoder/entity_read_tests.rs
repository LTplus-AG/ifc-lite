// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for [`super::EntityRead`].

use super::EntityRead;
use crate::{DecodedEntity, EntityDecoder};
use rustc_hash::FxHashMap;
use std::sync::Arc;

const FILE: &str = "#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCCARTESIANPOINT((4.,5.,6.));\n";

/// `#1` with other coordinates, and `#9`, which the file does not have.
fn edits() -> FxHashMap<u32, Arc<DecodedEntity>> {
    let mut edited = EntityDecoder::new("#1=IFCCARTESIANPOINT((7.,8.,9.));\n#9=IFCCARTESIANPOINT((0.,0.,1.));\n");
    [1, 9].map(|id| (id, Arc::new(edited.decode_by_id(id).expect("the edit decodes")))).into_iter().collect()
}

#[test]
fn an_edited_entity_is_read_from_its_replacement() {
    // The answer must not depend on whether the index was there first.
    for index_first in [false, true] {
        let mut decoder = EntityDecoder::new(FILE);
        if index_first {
            decoder.decode_by_id(2).expect("the file decodes");
        }
        let edits = edits();
        decoder.inject_shared_cache(&edits);
        for id in [1, 9] {
            match decoder.read_entity(id) {
                Some(EntityRead::Edited(entity)) => assert!(Arc::ptr_eq(&entity, &edits[&id]), "#{id}"),
                other => panic!("#{id} is edited: {other:?}"),
            }
            assert_eq!(decoder.read_entity(id).and_then(EntityRead::source), None, "#{id}");
        }
        let untouched = decoder.read_entity(2).and_then(EntityRead::source);
        assert_eq!(untouched, Some(&b"#2=IFCCARTESIANPOINT((4.,5.,6.));"[..]));
        assert!(decoder.read_entity(3).is_none(), "neither in the file nor edited");
        assert!(decoder.get_raw_bytes(1).is_some_and(|raw| raw.starts_with(b"#1=IFCCARTESIANPOINT((1.")), "the file itself");

        decoder.clear_cache();
        assert!(matches!(decoder.read_entity(1), Some(EntityRead::Source(_))), "the edit is gone");
        assert!(decoder.read_entity(9).is_none(), "the edit is gone");
    }
}

/// A model without edits pays one null check per read: there is no table of
/// edits to look into, whatever was decoded before.
#[test]
fn a_model_without_edits_has_no_table_to_look_into() {
    let mut decoder = EntityDecoder::new(FILE);
    decoder.decode_at(0, 33).expect("a decode before the index exists");
    decoder.inject_shared_cache(&FxHashMap::default());
    for id in [1, 2, 3] {
        assert_eq!(decoder.read_entity(id).and_then(EntityRead::source), decoder.get_raw_bytes(id), "#{id}");
    }
    assert!(decoder.cache_provenance.is_none());
}

const MODEL: &str = "\
#1=IFCCARTESIANPOINT((1.,2.,3.));
#2=IFCDIRECTION((0.,1.,0.));
#3=IFCSITE('s',$,'Site',$,$,$,$,$,.ELEMENT.,(-0,30,0),(-0,45,0),0.,$,$);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,#2);
#5=IFCSTYLEDITEM(#10,(#20),$);
#6=IFCSTYLEDITEM(#10,(#21),$);
";

/// The core reads that take values from raw records, one line each.
fn reads(text: &str, decoder: &mut EntityDecoder) -> [String; 6] {
    [
        format!("{:?}", decoder.point3(1)),
        format!("{:?}", decoder.direction3(2)),
        format!("{:?}", crate::site_ref_location(decoder, 3)),
        format!("{:?}", crate::model_true_north(text.as_bytes(), decoder)),
        format!("{:?}", decoder.geometric_context_precision_range()),
        format!("{:?} {:?}", decoder.styled_item_ids(10).map(<[u32]>::to_vec), decoder.styled_item_ids(11).map(<[u32]>::to_vec)),
    ]
}

/// Whatever is read, an edited model answers like a file that says the same,
/// also when the file's own answer was already read before the edit.
#[test]
fn an_edited_record_reads_like_a_file_that_says_the_same() {
    let context = "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-3,$,#2);";
    // The record's new text, and which of the six reads it changes.
    let cases: [(u32, &str, [bool; 6]); 10] = [
        (1, "#1=IFCCARTESIANPOINT((7.,8.,9.));", [true, false, false, false, false, false]),
        (2, "#2=IFCDIRECTION((1.,0.,0.));", [false, true, false, true, false, false]),
        (3, "#3=IFCSITE('s',$,'Site',$,$,$,$,$,.ELEMENT.,(0,30,0),(0,45,0),0.,$,$);", [false, false, true, false, false, false]),
        (4, context, [false, false, false, false, true, false]),
        (4, "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);", [false, false, false, true, false, false]),
        (5, "#5=IFCSTYLEDITEM(#11,(#20),$);", [false, false, false, false, false, true]),
        // Added, and turned into another type.
        (7, "#7=IFCSTYLEDITEM(#11,(#20),$);", [false, false, false, false, false, true]),
        (6, "#6=IFCCARTESIANPOINT((0.,0.,0.));", [false, false, false, false, false, true]),
        // Turned into what the model has further down: the order of the file counts.
        (1, "#1=IFCSTYLEDITEM(#10,(#22),$);", [true, false, false, false, false, true]),
        (1, "#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-4,$,$);", [true, false, false, true, true, false]),
    ];
    for (id, new, changes) in cases {
        let head = format!("#{id}=");
        let mut text: Vec<&str> = MODEL.lines().filter(|line| !line.starts_with(&head)).collect();
        text.insert((id as usize - 1).min(text.len()), new);
        let text = text.join("\n");
        let mut rewritten = EntityDecoder::new(&text);
        let expected = reads(&text, &mut rewritten);
        let edit = FxHashMap::from_iter([(id, Arc::new(rewritten.decode_by_id(id).expect("the edit decodes")))]);

        let before = reads(MODEL, &mut EntityDecoder::new(MODEL));
        let changed: [bool; 6] = std::array::from_fn(|i| before[i] != expected[i]);
        assert_eq!(changed, changes, "{new}: the edit shows");
        for read_before in [false, true] {
            let mut edited = EntityDecoder::new(MODEL);
            if read_before {
                reads(MODEL, &mut edited);
            }
            edited.inject_shared_cache(&edit);
            assert_eq!(reads(MODEL, &mut edited), expected, "{new}, read before the edit: {read_before}");
        }
    }
}

/// Of two records with one id the edit replaces the last, as `decode_by_id`
/// reads it. The other one keeps its own text.
#[test]
fn an_edit_stands_in_the_place_of_the_last_record() {
    let file = "#1=IFCCARTESIANPOINT((1.,0.));#1=IFCCARTESIANPOINT((2.,0.));";
    let mut scanner = crate::EntityScanner::new(file);
    let [first, second] = [(); 2].map(|()| scanner.next_entity().map(|(_, _, start, end)| (start, end)).unwrap());
    let mut decoder = EntityDecoder::new(file);
    let edits = edits();
    assert!(!decoder.has_edits() && decoder.added_entities().is_empty());
    decoder.inject_shared_cache(&edits);
    assert!(decoder.has_edits());
    assert!(decoder.edited_record(1, first.0, first.1).is_none());
    assert!(decoder.edited_record(1, second.0, second.1).is_some_and(|edit| Arc::ptr_eq(&edit, &edits[&1])));
    let x = |entity: DecodedEntity| entity.get_list(0).unwrap()[0].as_float().unwrap();
    assert_eq!(x(decoder.decode_scanned(1, first.0, first.1).unwrap()), 1.);
    assert_eq!(x(decoder.decode_scanned_at(second.0, second.1).unwrap()), 7.);
    let added: Vec<u32> = decoder.added_entities().iter().map(|(id, _)| *id).collect();
    assert_eq!(added, [9]);
}

/// An edit repairs a record whose values do not parse, and an entity that only
/// an edit has is found again from the span a list without ids keeps.
#[test]
fn a_span_without_id_finds_the_edit() {
    let file = "#1=IFCCARTESIANPOINT(?);";
    let mut decoder = EntityDecoder::new(file);
    assert!(decoder.decode_scanned_at(0, file.len()).is_err(), "the file's own record is damaged");
    let added = EntityDecoder::span_without_id(9, 0, 0);
    assert!(decoder.decode_scanned_at(added.0, added.1).is_err(), "not there without the edit");
    let edits = edits();
    decoder.inject_shared_cache(&edits);
    for (id, start, end) in [(1, 0, file.len()), (9, 0, 0)] {
        let span = EntityDecoder::span_without_id(id, start, end);
        for entity in [decoder.decode_scanned(id, start, end), decoder.decode_scanned_at(span.0, span.1)] {
            let entity = entity.expect("the edit is read");
            assert_eq!(format!("{entity:?}"), format!("{:?}", edits[&id]));
        }
    }
}

/// A styled item edited in one decoder must not reach another one that shares
/// the file's index, in either order.
#[test]
fn an_edited_styled_item_stays_in_its_decoder() {
    let index = Arc::new(crate::ColumnarEntityIndex::from_scan(MODEL.as_bytes()).expect("index"));
    let edit = EntityDecoder::new("#5=IFCSTYLEDITEM(#11,(#20),$);").decode_by_id(5).expect("the edit decodes");
    let edit = FxHashMap::from_iter([(5, Arc::new(edit))]);
    for clean_first in [false, true] {
        let mut clean = EntityDecoder::with_arc_columnar_index(MODEL, index.clone());
        if clean_first {
            assert_eq!(clean.styled_item_ids(10).unwrap(), [5, 6]);
        }
        let mut edited = EntityDecoder::with_arc_columnar_index(MODEL, index.clone());
        edited.inject_shared_cache(&edit);
        assert_eq!(edited.styled_item_ids(10).unwrap(), [6]);
        assert_eq!(edited.styled_item_ids(11).unwrap(), [5]);
        assert_eq!(clean.styled_item_ids(10).unwrap(), [5, 6]);
    }
}

/// True north comes from the `Model` context, also when only an edit has one.
#[test]
fn true_north_finds_a_context_that_only_an_edit_has() {
    let file = "#2=IFCDIRECTION((1.,0.));\n#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,$,$);\n";
    let added = "#9=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,#2);\n";
    let text = format!("{file}{added}");
    let mut rewritten = EntityDecoder::new(&text);
    let model = Arc::new(rewritten.decode_by_id(9).expect("the edit decodes"));
    let mut edited = EntityDecoder::new(file);
    assert_eq!(crate::model_true_north(file.as_bytes(), &mut edited), None);
    edited.inject_shared_cache(&FxHashMap::from_iter([(9, model)]));
    let north = crate::model_true_north(file.as_bytes(), &mut edited);
    assert_eq!(north, Some([1., 0.]));
    assert_eq!(north, crate::model_true_north(text.as_bytes(), &mut rewritten));
}
