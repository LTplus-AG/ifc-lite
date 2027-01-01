// SPDX-License-Identifier: MPL-2.0

//! The ledger walk on WASM: one copy for every key spelling. Native builds
//! keep one walk per spelling; five copies are too much for the engine's size
//! ceiling (#14671).

use super::{position, Degenerate, EdgeLedger, Key3, VertexKey};

impl VertexKey {
    /// Vertex `i`'s key. [`VertexKey::Index`] never reads its position.
    #[inline(never)]
    fn corner(self, positions: &[f32], i: u32) -> Key3 {
        match self {
            Self::Index => [i64::from(i), 0, 0],
            key => key.point(position(positions, i)).unwrap_or_default(),
        }
    }
}

impl EdgeLedger {
    /// [`build`](Self::build) over raw `positions` (xyz triples) and `indices`.
    pub fn build_raw(positions: &[f32], indices: &[u32], key: VertexKey, degenerate: Degenerate) -> Self {
        Self::walk(indices, degenerate, |i| key.corner(positions, i))
    }
}
