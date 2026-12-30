// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Project the filtered ledger onto the repair's stable edge numbers (#15108).

use super::edges::{Table, NONE};
use super::Mesh;
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};

/// Key of each folded place. Splitting can copy a vertex but never adds a place.
pub(super) struct Corners(Vec<Key3>);

impl Corners {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn new(mesh: &Mesh, table: &Table, slivers: &[u32]) -> Self {
        let mut keys = Vec::new();
        // Edges::new numbers places in first-encounter order on the original slivers.
        for vertex in slivers.iter().flat_map(|&k| mesh.triangle(k)) {
            let place = table.place(vertex) as usize;
            debug_assert!(place <= keys.len());
            if place == keys.len() {
                let i = vertex as usize * 3;
                keys.push(bits_zero_folded([
                    mesh.positions[i],
                    mesh.positions[i + 1],
                    mesh.positions[i + 2],
                ]));
            }
        }
        Self(keys)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn uses(&self, ledger: &EdgeLedger, ends: [u32; 2]) -> u32 {
        let [a, b] = ends.map(|place| self.0[place as usize]);
        ledger.undirected_uses(a, b)
    }

    /// The first endpoint fixes the positive direction, even when the ledger
    /// stores the edge in the opposite order. An absent edge has zero net.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn signed(&self, table: &Table, ledger: &EdgeLedger) -> Vec<i64> {
        let mut net = Vec::with_capacity(table.ends.len());
        for &ends in &table.ends {
            let [a, b] = ends.map(|place| self.0[place as usize]);
            net.push(ledger.net(a, b));
        }
        net
    }
}

/// Exclude vertices outside the sliver corners before reading positions. A
/// collapsed triangle still contributes both of its nonzero sides.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn refill_ledger(ledger: &mut EdgeLedger, mesh: &Mesh, table: &Table, indices: &[u32]) {
    ledger.refill_filtered(
        &mesh.positions,
        indices,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipEdge,
        |i| table.place(i) != NONE,
    );
}
