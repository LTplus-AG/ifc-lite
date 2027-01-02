// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16045: the bitmap index answers exactly what the other indexes answer.

use super::*;
use crate::{build_entity_index, ColumnarEntityIndex, DenseEntityIndex, EntityScanner};

type Row = (u32, u32, u32);

fn columnar(rows: &[Row]) -> ColumnarEntityIndex {
    let column = |pick: fn(&Row) -> u32| rows.iter().map(pick).collect::<Vec<_>>();
    ColumnarEntityIndex::from_owned_columns(column(|r| r.0), column(|r| r.1), column(|r| r.2)).unwrap()
}

/// The declarations of `source`, last one per id, by ascending id.
fn rows_of(source: &[u8]) -> Vec<Row> {
    let mut rows = std::collections::BTreeMap::new();
    let mut scanner = EntityScanner::new(source);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        rows.insert(id, (id, start as u32, (end - start) as u32));
    }
    rows.into_values().collect()
}

#[test]
fn gapped_ids_that_the_dense_index_refuses_match_the_columnar_index() {
    // Gaps of 1 to 9 ids, both sides of many word boundaries, a run of absent
    // words, and id 0 with an empty span at offset 0.
    let mut rows = vec![(0u32, 0u32, 0u32)];
    let mut id = 0;
    for i in 1..5_000u32 {
        id += if i == 2_500 { 1_000 } else { 1 + (i * i) % 9 };
        rows.push((id, i * 40, i % 37));
    }
    assert!(DenseEntityIndex::try_from_sorted_rows(&rows).is_none());
    let rank = RankEntityIndex::try_from_sorted_rows(&rows).expect("the bitmap fits");
    let columns = columnar(&rows);
    for probe in (0..id + 200).chain([u32::MAX - 1, u32::MAX]) {
        assert_eq!(rank.lookup(probe), columns.lookup(probe), "#{probe}");
    }
    assert_eq!(rank.lookup(0), Some((0, 0)));
    // From the rows, not from `lookup`, which shares the arithmetic.
    let expected: Vec<_> = rows.iter().map(|r| (r.1 as usize, (r.1 + r.2) as usize)).collect();
    assert_eq!(rank.spans().collect::<Vec<_>>(), expected);
}

#[test]
fn every_bit_of_a_word_resolves_alone_and_in_a_full_word() {
    for absent in [None, Some(0), Some(1), Some(31), Some(63), Some(64), Some(127)] {
        let rows: Vec<Row> = (0..128).filter(|id| Some(*id) != absent).map(|id| (id, id * 10, 5)).collect();
        let rank = RankEntityIndex::try_from_sorted_rows(&rows).unwrap();
        for id in 0..192 {
            let expected = (id < 128 && Some(id) != absent).then(|| (id as usize * 10, id as usize * 10 + 5));
            assert_eq!(rank.lookup(id), expected, "#{id} without {absent:?}");
        }
    }
}

#[test]
fn the_bitmap_never_outgrows_the_columnar_index() {
    // Four entities pay for one block, so the last id may be 63 but not 64.
    let with_last = |last| [(1, 0, 1), (2, 1, 1), (3, 2, 1), (last, 3, 1)];
    assert!(RankEntityIndex::try_from_sorted_rows(&with_last(63)).is_some());
    assert!(RankEntityIndex::try_from_sorted_rows(&with_last(64)).is_none());
    // The pathological id asks for a 1 GiB bitmap and gets no allocation.
    assert!(RankEntityIndex::try_from_sorted_rows(&with_last(u32::MAX)).is_none());
    assert!(RankEntityIndex::try_from_sorted_rows(&[(u32::MAX, 0, 1)]).is_none());
}

#[test]
fn empty_unsorted_and_duplicate_rows_are_refused() {
    let padded = |head: &[Row]| [head, &[(10, 0, 1), (11, 0, 1), (12, 0, 1), (13, 0, 1)]].concat();
    assert!(RankEntityIndex::try_from_sorted_rows(&padded(&[(1, 0, 1), (2, 0, 1)])).is_some());
    assert!(RankEntityIndex::try_from_sorted_rows(&padded(&[(1, 0, 1), (1, 5, 1)])).is_none());
    assert!(RankEntityIndex::try_from_sorted_rows(&padded(&[(2, 0, 1), (1, 0, 1)])).is_none());
    assert!(RankEntityIndex::try_from_sorted_rows(&[]).is_none());
}

const SOURCE: &str = "DATA;#0=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),$);\
#9=IFCPROPERTYSET('g',$,'ePSet_MapConversion',$,(#0));\
#40=IFCWALL();#50=IFCBEAM();\
#0=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(42.),$);";

#[test]
fn a_decoder_resolves_references_and_the_last_declaration_like_the_hash_index() {
    let rank = Arc::new(RankEntityIndex::try_from_sorted_rows(&rows_of(SOURCE.as_bytes())).unwrap());
    let hash = build_entity_index(SOURCE);
    for id in 0..80 {
        assert_eq!(rank.lookup(id), hash.get(&id).copied(), "#{id}");
    }
    let mut decoder = EntityDecoder::new(SOURCE);
    decoder.set_rank_index(rank);
    let geo = crate::GeoRefExtractor::extract(&mut decoder, &[(9, crate::IfcType::IfcPropertySet)])
        .unwrap()
        .unwrap();
    assert_eq!(geo.eastings, 42.0);
    assert!(decoder.decode_by_id(41).is_err());
}

#[test]
fn installing_another_index_drops_what_the_old_spans_decoded_to() {
    let source = "#1=IFCWALL();#1=IFCBEAM();#2=IFCSLAB();#3=IFCSLAB();#4=IFCSLAB();";
    let last = rows_of(source.as_bytes());
    let mut first = last.clone();
    first[0] = (1, 0, "#1=IFCWALL();".len() as u32);
    let index = |rows: &[Row]| Arc::new(RankEntityIndex::try_from_sorted_rows(rows).unwrap());
    let mut decoder = EntityDecoder::new(source);
    decoder.set_rank_index(index(&first));
    assert_eq!(decoder.decode_by_id(1).unwrap().ifc_type, crate::IfcType::IfcWall);
    decoder.set_rank_index(index(&last));
    assert_eq!(decoder.decode_by_id(1).unwrap().ifc_type, crate::IfcType::IfcBeam);
}

/// As every other index install does (#11971).
#[test]
fn installing_the_index_forgets_memoized_representation_contexts() {
    let source = "#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#2,$);\
#2=IFCAXIS2PLACEMENT3D(#3,$,$);#3=IFCCARTESIANPOINT((0.,0.,0.));#4=IFCWALL();";
    let mut decoder = EntityDecoder::with_index(source, build_entity_index(source));
    assert!(!decoder.representation_context_is_3d(1));
    assert!(!decoder.representation_contexts.is_empty());
    decoder.set_rank_index(Arc::new(RankEntityIndex::try_from_sorted_rows(&rows_of(source.as_bytes())).unwrap()));
    assert!(decoder.representation_contexts.is_empty());
}

/// The columnar index this one replaces on native shares the inverse styled
/// item lookup between decoders. A decoder-local one would rescan per decoder.
#[test]
fn decoders_over_one_index_share_the_styled_item_lookup_and_site_placements() {
    let source = "#1=IFCSITE('s',$,$,$,$,#3,$,$,$,$,$,$,$,$);#2=IFCSTYLEDITEM(#4,(),$);\
#3=IFCLOCALPLACEMENT($,$);#4=IFCEXTRUDEDAREASOLID($,$,$,1.);";
    let index = Arc::new(RankEntityIndex::try_from_sorted_rows(&rows_of(source.as_bytes())).unwrap());
    let decoder = || {
        let mut decoder = EntityDecoder::new(source);
        decoder.set_rank_index(index.clone());
        decoder
    };
    let (mut first, mut second) = (decoder(), decoder());
    let ids = first.styled_item_ids(4).unwrap();
    assert_eq!(ids, &[2]);
    assert_eq!(ids.as_ptr(), second.styled_item_ids(4).unwrap().as_ptr());
    assert!(first.is_site_placement(3) && second.is_site_placement(3));
    assert!(!second.is_site_placement(2));
}
