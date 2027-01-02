// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether triangles hang together, whatever order they come in.

use super::ledger::{Key3, VertexKey};
use crate::Mesh;
use rustc_hash::FxHashMap;

/// Whether every triangle of `mesh` is reached from every other one over shared
/// edges. Corners are equal when their stored coordinates are, `-0.0` and `0.0`
/// included. `false` for no triangles. An out-of-range index panics.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(crate) fn edge_connected(mesh: &Mesh) -> bool {
    let key = |i: u32| {
        let at = i as usize * 3;
        VertexKey::BitsZeroFolded.point([mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]])
    };
    let mut pieces = mesh.indices.len() / 3;
    // Each triangle's parent in a forest, one tree for each piece so far.
    let mut parent: Vec<u32> = (0..pieces as u32).collect();
    // The first triangle at each edge. The pair is the edge ledger's entry, so
    // the engine holds the code of one map for both.
    let mut first_at = FxHashMap::<(Key3, Key3), (u32, u32)>::default();
    for (i, t) in (0u32..).zip(mesh.indices.chunks_exact(3)) {
        for (from, to) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (Some(a), Some(b)) = (key(from), key(to)) else { return false };
            let (other, _) = *first_at.entry((a.min(b), a.max(b))).or_insert((i, 0));
            let (a, b) = (root(&mut parent, i), root(&mut parent, other));
            if a != b {
                parent[a.max(b) as usize] = a.min(b);
                pieces -= 1;
            }
        }
    }
    pieces == 1
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn root(parent: &mut [u32], mut i: u32) -> u32 {
    while parent[i as usize] != i {
        parent[i as usize] = parent[parent[i as usize] as usize];
        i = parent[i as usize];
    }
    i
}

#[cfg(test)]
mod tests {
    use super::edge_connected;
    use crate::Mesh;

    fn connected(triangles: &[[[f32; 2]; 3]]) -> bool {
        let mut mesh = Mesh::new();
        for [x, y] in triangles.iter().flatten() {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend([*x, *y, 0.0]);
        }
        edge_connected(&mesh)
    }

    #[test]
    fn triangles_hang_together_over_edges_in_any_order() {
        let [a, b, c, d, e]: [[f32; 2]; 5] = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [2.0, 2.0]];
        let far = |t: [[f32; 2]; 3]| t.map(|[x, y]| [x + 5.0, y]);
        let square = [[a, b, c], [a, c, d]];
        assert!(connected(&square));
        assert!(connected(&[[a, b, c], [[-0.0, 0.0], d, c]]), "either zero, either direction");
        assert!(connected(&[[a, b, c], [a, d, [0.0, 2.0]], [a, c, d]]), "joined by a later one");
        assert!(!connected(&[square[0], far(square[0]), square[1], far(square[1])]), "two squares in turn");
        assert!(!connected(&[square[0], [c, e, [3.0, 2.0]]]), "a shared corner");
        assert!(!connected(&[]));
    }
}
