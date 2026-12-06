// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Adaptive index storage used by the canonical owned source scan.

use crate::{ColumnarEntityIndex, DenseEntityIndex, EntityDecoder, EntityIndex};
use rustc_hash::FxHashMap;
use std::sync::Arc;

#[derive(Clone)]
pub(crate) enum SourceIndex {
    Hash(Arc<EntityIndex>),
    Columnar(Arc<ColumnarEntityIndex>),
    Dense(Arc<DenseEntityIndex>),
}

impl SourceIndex {
    pub(crate) fn hash(spans: Arc<EntityIndex>) -> Self {
        Self::Hash(spans)
    }

    #[cfg(test)]
    pub(crate) fn decoder<'a>(&self, content: &'a [u8]) -> EntityDecoder<'a> {
        let mut decoder = EntityDecoder::new(content);
        self.install(&mut decoder);
        decoder
    }

    pub(crate) fn install(&self, decoder: &mut EntityDecoder<'_>) {
        match self {
            Self::Hash(index) => {
                decoder.set_entity_index(index.clone());
            }
            Self::Columnar(index) => decoder.set_columnar_index(index.clone()),
            Self::Dense(index) => decoder.set_dense_index(index.clone()),
        }
    }
}

type Row = (u32, u32, u32);
const PAGE_ROWS: usize = 4096;

pub(crate) enum SourceIndexBuilder {
    Hash(EntityIndex),
    Compact {
        pages: Vec<Vec<Row>>,
        len: usize,
        max_rows: usize,
    },
}

fn compact_eligible(content_len: usize) -> bool {
    cfg!(not(target_arch = "wasm32"))
        && content_len >= 32 * 1024 * 1024
        && u32::try_from(content_len).is_ok()
}

impl SourceIndexBuilder {
    pub(crate) fn new(content_len: usize) -> Self {
        if compact_eligible(content_len) {
            // Reuse the old hash path's source-based capacity estimate as a
            // hard staging budget. Short duplicate-heavy records must not
            // retain one compact row per record indefinitely (#3921).
            Self::Compact {
                pages: Vec::new(),
                len: 0,
                max_rows: content_len / 50,
            }
        } else {
            Self::Hash(FxHashMap::with_capacity_and_hasher(
                content_len / 50,
                Default::default(),
            ))
        }
    }

    pub(crate) fn insert(&mut self, id: u32, span: (usize, usize)) {
        if matches!(self, Self::Compact { len, max_rows, .. } if *len == *max_rows) {
            let Self::Compact { pages, .. } =
                std::mem::replace(self, Self::Hash(FxHashMap::default()))
            else {
                unreachable!("only the compact builder exhausts a row budget");
            };
            let Self::Hash(index) = self else {
                unreachable!("installed hash builder")
            };
            for page in pages {
                for (id, start, length) in page {
                    index.insert(id, (start as usize, start as usize + length as usize));
                }
            }
        }
        match self {
            Self::Hash(index) => {
                index.insert(id, span);
            }
            Self::Compact { pages, len, .. } => {
                debug_assert!(span.0 <= span.1 && u32::try_from(span.1).is_ok());
                if pages.last().is_none_or(|page| page.len() == PAGE_ROWS) {
                    pages.push(Vec::with_capacity(PAGE_ROWS));
                }
                pages.last_mut().expect("a page was allocated").push((
                    id,
                    span.0 as u32,
                    (span.1 - span.0) as u32,
                ));
                *len += 1;
            }
        }
    }

    pub(crate) fn finish(self) -> SourceIndex {
        match self {
            Self::Hash(index) => SourceIndex::hash(Arc::new(index)),
            Self::Compact { pages, len, .. } => {
                // Fixed pages avoid geometric Vec over-allocation. At most
                // two 12-byte representations overlap; release each consumed
                // page as the contiguous sort input fills.
                let mut rows = Vec::with_capacity(len);
                for page in pages {
                    rows.extend(page);
                }
                // Scanner spans increase in file order. Sorting ties by start
                // retains the last authored occurrence without a permutation
                // array or a stable-sort scratch allocation. Skip the sort when
                // already ordered (the common STEP case) so `optimize_for_size`
                // heapsort stays O(N) on sorted files.
                if !rows.is_sorted_by_key(|row| (row.0, row.1)) {
                    rows.sort_unstable_by_key(|row| (row.0, row.1));
                }
                rows.dedup_by(|later, earlier| {
                    if later.0 != earlier.0 {
                        return false;
                    }
                    *earlier = *later;
                    true
                });
                let mut ids = Vec::with_capacity(rows.len());
                let mut starts = Vec::with_capacity(rows.len());
                let mut lengths = Vec::with_capacity(rows.len());
                for (id, start, length) in rows {
                    ids.push(id);
                    starts.push(start);
                    lengths.push(length);
                }
                match DenseEntityIndex::try_from_columns(&ids, &starts, &lengths) {
                    Some(index) => SourceIndex::Dense(Arc::new(index)),
                    None => SourceIndex::Columnar(Arc::new(
                        ColumnarEntityIndex::from_columns(&ids, &starts, &lengths)
                            .expect("the three columns are pushed together above"),
                    )),
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "source_index_tests.rs"]
mod tests;
