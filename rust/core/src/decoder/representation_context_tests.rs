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
/// dimensions through one method (CodeRabbit review).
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
        let mut decoder = EntityDecoder::new(SOURCE);
        assert!(!decoder.representation_context_is_3d(1), "a Plan context is not 3D");
        assert!(!decoder.representation_contexts.is_empty(), "{name}: the context was memoized");
        swap(&mut decoder, &cols);
        assert!(decoder.representation_contexts.is_empty(), "{name} kept the memoized context");
    }
}
