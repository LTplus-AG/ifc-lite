// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Constant-time span lookup for express ids with gaps (#16045).
//!
//! [`crate::DenseEntityIndex`] keeps one span slot per id, present or not, so
//! it refuses a file whose highest id is well above its entity count. That is
//! most authored files. This index keeps one bit per id and one span per
//! entity. The number of set bits before an id is the position of its span.

use crate::{columnar_index::EntityIndexStore, EntityDecoder};
use std::sync::{Arc, OnceLock};

/// 64 consecutive ids. The bitmap and its checkpoint are read together, so
/// they share a cache line.
#[derive(Clone, Copy, Default)]
struct Block {
    /// Bit `id % 64` is set when the source declares `id`.
    present: u64,
    /// Entities declared in all earlier blocks.
    rank: u32,
}

/// Immutable bitmap index for sources whose offsets fit `u32`. It never takes
/// more than the 12 bytes per entity of a [`crate::ColumnarEntityIndex`].
/// Native only: the browser receives its index as columns.
pub struct RankEntityIndex {
    blocks: Vec<Block>,
    /// `(start, length)` by ascending id.
    spans: Vec<(u32, u32)>,
    // Shared by every decoder over the source, as the columnar index does.
    pub(crate) styled_item_index: OnceLock<crate::decoder::StyledItemIndexResult>,
    grid_axis_index: Arc<crate::decoder::GridAxisIndex>,
}

impl RankEntityIndex {
    /// Build from strictly ascending `(id, start, length)` rows. `None` for
    /// empty, unsorted or duplicate rows, and for ids so far apart that the
    /// bitmap would outgrow the columnar index. That bound is checked before
    /// anything is allocated, so a lone `u32::MAX` id asks for nothing.
    pub fn try_from_sorted_rows(rows: &[(u32, u32, u32)]) -> Option<Self> {
        if rows.is_empty() || !rows.windows(2).all(|pair| pair[0].0 < pair[1].0) {
            return None;
        }
        let blocks = rows.last()?.0 as usize / 64 + 1;
        // 8 of the 12 bytes per entity hold the span; the bitmap gets the rest.
        if blocks.checked_mul(size_of::<Block>())? > rows.len().checked_mul(4)? {
            return None;
        }
        let mut index = Self {
            blocks: vec![Block::default(); blocks],
            spans: Vec::with_capacity(rows.len()),
            styled_item_index: OnceLock::new(),
            grid_axis_index: Arc::default(),
        };
        for &(id, start, length) in rows {
            index.blocks[id as usize / 64].present |= 1 << (id % 64);
            index.spans.push((start, length));
        }
        // `u64`: the sum after the last block is 2^32 when every id is present.
        let mut rank = 0u64;
        for block in &mut index.blocks {
            block.rank = rank as u32;
            rank += u64::from(block.present.count_ones());
        }
        Some(index)
    }

    /// Return the authored `(start, end)` span, or `None` for an absent id.
    #[inline]
    pub fn lookup(&self, id: u32) -> Option<(usize, usize)> {
        let block = self.blocks.get(id as usize / 64)?;
        let bit = 1u64 << (id % 64);
        if block.present & bit == 0 {
            return None;
        }
        let before = (block.present & (bit - 1)).count_ones();
        Some(span(self.spans[(block.rank + before) as usize]))
    }

    /// Every indexed `(start, end)` span, by ascending id, as [`Self::lookup`]
    /// returns it.
    pub fn spans(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        self.spans.iter().copied().map(span)
    }
}

fn span((start, length): (u32, u32)) -> (usize, usize) {
    let start = start as usize;
    (start, start.saturating_add(length as usize))
}

impl EntityDecoder<'_> {
    /// Install an immutable bitmap index for this decoder's source. Like
    /// `set_columnar_index`, source bytes and indexed spans must agree.
    pub fn set_rank_index(&mut self, index: Arc<RankEntityIndex>) {
        self.source_bundle = None;
        // Also invalidates pending execution work (`execution_owner.changed()`).
        self.set_grid_axis_index(index.grid_axis_index.clone());
        self.trusted_prepopulated_grid_axis_index = false;
        let prev_index = self.entity_index.replace(EntityIndexStore::Rank(index));
        self.invalidate_on_index_replace(prev_index);
        self.clear_derived_state();
    }
}

#[cfg(test)]
#[path = "rank_index_tests.rs"]
mod tests;
