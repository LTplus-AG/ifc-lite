// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact edge-use ledger over pre-numbered corner edges (#15108).
//!
//! Companion to [`super::EdgeLedger`] for callers that have already numbered
//! folded corners under [`super::VertexKey::BitsZeroFolded`] and skip only
//! collapsed sides ([`super::Degenerate::SkipEdge`]), matching the precedent
//! of [`super::EdgeLedger::indexed_boundary_counts`] and
//! [`super::EdgeLedger::section_boundary`]. Keeping tallies in flat arrays
//! indexed by edge number avoids per-pass `(Key3, Key3)` hashing during
//! multi-round sliver repair.

/// Undirected edge-use counts indexed by stable edge number.
pub(crate) struct NumberedEdgeLedger {
    uses: Vec<u32>,
}

impl NumberedEdgeLedger {
    /// Count undirected uses of each numbered edge across `sides`.
    /// Entries past `edge_count` (such as sentinel `u32::MAX` for edges outside
    /// the tracked corner set or collapsed sides) are skipped.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn count_sides(edge_count: usize, sides: &[[u32; 3]]) -> Self {
        let mut uses = vec![0; edge_count];
        for &tri_sides in sides {
            for edge in tri_sides {
                if let Some(count) = uses.get_mut(edge as usize) {
                    *count += 1;
                }
            }
        }
        Self { uses }
    }

    /// Extend the ledger with zero initial uses for edges appended by splits.
    pub(crate) fn resize(&mut self, edge_count: usize) {
        self.uses.resize(edge_count, 0);
    }

    /// Total undirected uses of numbered `edge`.
    #[inline]
    pub(crate) fn undirected_uses(&self, edge: usize) -> u32 {
        self.uses[edge]
    }

    /// Whether numbered `edge` has an odd number of undirected uses.
    #[inline]
    pub(crate) fn is_odd(&self, edge: usize) -> bool {
        self.uses[edge] & 1 != 0
    }

    /// Undirected use counts in edge-number order.
    #[inline]
    pub(crate) fn uses(&self) -> &[u32] {
        &self.uses
    }

    /// Toggle undirected use parity for each tracked side of a triangle.
    #[inline]
    pub(crate) fn record_parity(odd: &mut [bool], sides: [u32; 3]) {
        for edge in sides {
            if let Some(slot) = odd.get_mut(edge as usize) {
                *slot ^= true;
            }
        }
    }

    /// Accumulate signed directed uses (`+1` along `ends[edge][0] -> [1]`,
    /// `-1` reversed) for each tracked side of a triangle.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn record_directed(
        net: &mut [i64],
        ends: &[[u32; 2]],
        tri_places: [u32; 3],
        sides: [u32; 3],
    ) {
        for (i, edge) in sides.into_iter().enumerate() {
            if let (Some(slot), Some(end)) = (net.get_mut(edge as usize), ends.get(edge as usize)) {
                *slot += if tri_places[i] == end[0] { 1 } else { -1 };
            }
        }
    }
}
