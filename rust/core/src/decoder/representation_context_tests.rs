// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{ColumnarEntityIndex, DenseEntityIndex, EntityDecoder, EntityScanner};
use rustc_hash::FxHashMap;
use std::sync::Arc;

const SOURCE: &[u8] = b"DATA;#0=IFCCARTESIANPOINT((1.,0.,0.));#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#2,$);#2=IFCAXIS2PLACEMENT3D(#3,$,$);#3=IFCCARTESIANPOINT((0.,0.,0.));";

/// `(ids, starts, lengths)` of `SOURCE`'s records.
type Columns = (Vec<u32>, Vec<u32>, Vec<u32>);
type Swap = fn(&mut EntityDecoder, &Columns);

fn columns() -> Columns {
    let mut scanner = EntityScanner::new(SOURCE);
    let (mut ids, mut starts, mut lengths) = (Vec::new(), Vec::new(), Vec::new());
    while let Some((id, _, start, end)) = scanner.next_entity() {
        ids.push(id);
        starts.push(start as u32);
        lengths.push((end - start) as u32);
    }
    (ids, starts, lengths)
}

/// Every index install and cache swap forgets the memoized context
/// dimensions through one method (#11971 review).
#[test]
fn index_and_cache_swaps_forget_representation_contexts() {
    let swaps: [(&str, Swap); 7] = [
        ("set_entity_index", |d, _| d.set_entity_index(Arc::new(crate::build_entity_index(SOURCE)))),
        ("set_columnar_index", |d, (i, s, l)| d.set_columnar_index(Arc::new(ColumnarEntityIndex::from_columns(i, s, l).unwrap()))),
        ("set_dense_index", |d, (i, s, l)| d.set_dense_index(Arc::new(DenseEntityIndex::try_from_columns(i, s, l).unwrap()))),
        ("inject_shared_cache", |d, _| d.inject_shared_cache(&FxHashMap::default())),
        ("drain_cache", |d, _| drop(d.drain_cache())),
        ("clear_cache", |d, _| d.clear_cache()),
        ("clear_entity_cache", |d, _| d.clear_entity_cache()),
    ];
    let cols = columns();
    for (name, swap) in swaps {
        let mut memo = super::RepresentationContextCache::default();
        let index = Arc::new(crate::build_entity_index(SOURCE));
        let mut decoder = EntityDecoder::with_arc_index(SOURCE, index.clone());
        decoder.borrow_representation_context_cache(&mut memo);
        assert!(!decoder.representation_context_is_3d(1), "a Plan context is not 3D");
        assert!(!decoder.representation_contexts.is_empty(), "{name}: the context was memoized");
        swap(&mut decoder, &cols);
        assert!(decoder.representation_contexts.is_empty(), "{name} kept the memoized context");
        assert!(!decoder.representation_context_is_3d(1));
        decoder.return_representation_context_cache(&mut memo);

        let mut next = EntityDecoder::with_arc_index(SOURCE, index);
        next.borrow_representation_context_cache(&mut memo);
        assert!(!next.representation_context_is_3d(1));
        assert!(next.get_cached(1).is_some(), "{name} republished an invalidated memo");
    }
}

/// A warm answer skips context record decoding on the next job. Equal IDs
/// and equal source contents alone cannot import the memo (#12309).
#[test]
fn worker_memo_reuses_only_the_same_source_and_index() {
    let index = Arc::new(crate::build_entity_index(SOURCE));
    let other_source = SOURCE.to_vec();
    let mut memo = super::RepresentationContextCache::default();
    {
        let mut first = EntityDecoder::with_arc_index(SOURCE, index.clone());
        first.borrow_representation_context_cache(&mut memo);
        assert!(!first.representation_context_is_3d(1));
        first.return_representation_context_cache(&mut memo);
    }
    {
        let mut next = EntityDecoder::with_arc_index(SOURCE, index.clone());
        next.borrow_representation_context_cache(&mut memo);
        assert!(!next.representation_context_is_3d(1));
        assert!(next.get_cached(1).is_none(), "the warm answer avoids decoding");
        next.return_representation_context_cache(&mut memo);
    }
    let mut other = EntityDecoder::with_arc_index(&other_source, index);
    other.borrow_representation_context_cache(&mut memo);
    assert!(!other.representation_context_is_3d(1));
    assert!(other.get_cached(1).is_some(), "different allocation should decode");

    other.return_representation_context_cache(&mut memo);
    let mut different_index = EntityDecoder::with_arc_index(&other_source, Arc::default());
    different_index.borrow_representation_context_cache(&mut memo);
    assert!(different_index.representation_context_is_3d(1));
}

/// A noncanonical direct read returns the requested earlier record without
/// seeding the canonical cache or poisoning representation-context answers for
/// either the local decoder or subsequent worker jobs (#12309, #13690).
#[test]
fn worker_memo_refuses_answers_from_direct_duplicate_reads() {
    let source = b"DATA;#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,$,$);#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);";
    let (_, _, start, end) = EntityScanner::new(source).next_entity().unwrap();
    let index = Arc::new(crate::build_entity_index(source));
    let mut memo = super::RepresentationContextCache::default();
    let mut first = EntityDecoder::with_arc_index(source, index.clone());
    first.borrow_representation_context_cache(&mut memo);
    assert!(first.representation_context_is_3d(1));
    first.return_representation_context_cache(&mut memo);

    let mut duplicate = EntityDecoder::with_arc_index(source, index.clone());
    duplicate.borrow_representation_context_cache(&mut memo);
    let earlier = duplicate.decode_at(start, end).unwrap();
    assert_eq!(earlier.get_string(1), Some("Plan"));
    assert!(duplicate.get_cached(1).is_none());
    assert!(duplicate.representation_context_is_3d(1));
    duplicate.return_representation_context_cache(&mut memo);

    let mut next = EntityDecoder::with_arc_index(source, index);
    next.borrow_representation_context_cache(&mut memo);
    assert!(next.representation_context_is_3d(1));
}

#[test]
fn worker_memo_does_not_suppress_sparse_context_or_parent_misses() {
    use crate::SparseSource;

    let source = b"DATA;#1=IFCGEOMETRICREPRESENTATIONSUBCONTEXT($,'Model',*,*,*,*,#2,$,.MODEL_VIEW.,$);";
    let arena = SparseSource::new(source.to_vec());
    let index = arena.index();
    let bytes = arena.bytes();
    let mut decoder = EntityDecoder::with_sparse_index(bytes.as_ref(), index.clone());
    let mut memo = super::RepresentationContextCache::default();
    decoder.borrow_representation_context_cache(&mut memo);

    for _ in 0..2 {
        assert!(decoder.representation_context_is_3d(2));
        assert_eq!(index.take_misses(), vec![2]);
        assert!(decoder.representation_context_is_3d(1));
        assert_eq!(index.take_misses(), vec![2]);
    }
}

/// Regression for #13690 review finding 2: an unbound `inject_source_cache`
/// must invalidate borrowed representation-context sharing so neither an
/// earlier-duplicate donor nor a spanless injected override can publish a
/// wrong context classification to a subsequent worker.
#[test]
fn unbound_source_cache_injection_cannot_publish_context_answers_to_next_worker_13690() {
    let source = b"DATA;#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,$,$);#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);";
    let (_, _, plan_s, plan_e) = EntityScanner::new(source).next_entity().unwrap();
    let index = Arc::new(crate::build_entity_index(source));

    // Case A: unbound donor warmed only the earlier Plan duplicate.
    let mut dup_donor = EntityDecoder::new(source);
    let plan_entity = dup_donor.decode_at(plan_s, plan_e).unwrap();
    let dup_cache = dup_donor.drain_source_cache();

    let mut memo = super::RepresentationContextCache::default();
    let mut worker = EntityDecoder::with_arc_index(source, index.clone());
    worker.borrow_representation_context_cache(&mut memo);
    assert!(worker.inject_source_cache(&dup_cache));
    assert!(worker.representation_context_is_3d(1));
    worker.return_representation_context_cache(&mut memo);

    let mut next = EntityDecoder::with_arc_index(source, index.clone());
    next.borrow_representation_context_cache(&mut memo);
    assert!(next.representation_context_is_3d(1));
    assert!(next.get_cached(1).is_some(), "unbound import must not publish memo");

    // Case B: unbound donor carries a spanless injected override (#1 -> Plan).
    let mut override_map = FxHashMap::default();
    override_map.insert(1, Arc::new(plan_entity));
    let mut override_donor = EntityDecoder::new(source);
    override_donor.inject_shared_cache(&override_map);
    let override_cache = override_donor.drain_source_cache();

    let mut memo2 = super::RepresentationContextCache::default();
    let mut worker2 = EntityDecoder::with_arc_index(source, index.clone());
    worker2.borrow_representation_context_cache(&mut memo2);
    assert!(worker2.inject_source_cache(&override_cache));
    assert!(!worker2.representation_context_is_3d(1), "local override applies to worker2");
    worker2.return_representation_context_cache(&mut memo2);

    let mut next2 = EntityDecoder::with_arc_index(source, index);
    next2.borrow_representation_context_cache(&mut memo2);
    assert!(
        next2.representation_context_is_3d(1),
        "subsequent worker must still see canonical Model (3D), never worker2's override"
    );
    assert!(next2.get_cached(1).is_some());

    // Case C: revoked-authority bundle decoder round-trip (inject_shared_cache ->
    // drain_source_cache -> borrow_representation_context_cache -> inject_source_cache)
    // must not publish the overridden 2D classification to a fresh bundle decoder.
    let bundle = crate::SourceBundle::new(source.to_vec());
    let mut revoked = bundle.decoder();
    revoked.inject_shared_cache(&override_map);
    let revoked_cache = revoked.drain_source_cache();

    let mut memo3 = super::RepresentationContextCache::default();
    revoked.borrow_representation_context_cache(&mut memo3);
    assert!(revoked.inject_source_cache(&revoked_cache));
    assert!(!revoked.representation_context_is_3d(1), "local override applies to revoked decoder");
    revoked.return_representation_context_cache(&mut memo3);

    let mut fresh_bundle = bundle.decoder();
    fresh_bundle.borrow_representation_context_cache(&mut memo3);
    assert!(
        fresh_bundle.representation_context_is_3d(1),
        "fresh bundle decoder must still see canonical Model (3D), never revoked override"
    );
    assert!(fresh_bundle.get_cached(1).is_some());
}
