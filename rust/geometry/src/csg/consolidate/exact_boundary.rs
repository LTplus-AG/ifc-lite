// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::mesh::Mesh;

/// Edges whose two directions do not cancel, with vertices matched bit for bit.
pub(super) fn count_open_boundary_edges_exact(mesh: &Mesh) -> usize {
    let mut vertices: rustc_hash::FxHashMap<[u32; 3], u32> = Default::default();
    let mut id_of = |index: usize| -> u32 {
        let base = index * 3;
        let key = [
            mesh.positions[base].to_bits(),
            mesh.positions[base + 1].to_bits(),
            mesh.positions[base + 2].to_bits(),
        ];
        let next = vertices.len() as u32;
        *vertices.entry(key).or_insert(next)
    };
    let mut balance: rustc_hash::FxHashMap<(u32, u32), i32> = Default::default();
    for triangle in mesh.indices.chunks_exact(3) {
        let ids = [
            id_of(triangle[0] as usize),
            id_of(triangle[1] as usize),
            id_of(triangle[2] as usize),
        ];
        for (a, b) in [(ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])] {
            let (edge, sign) = if a < b { ((a, b), 1) } else { ((b, a), -1) };
            *balance.entry(edge).or_default() += sign;
        }
    }
    balance.values().filter(|&&value| value != 0).count()
}
