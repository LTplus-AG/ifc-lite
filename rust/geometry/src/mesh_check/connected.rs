// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether triangles hang together, whatever order they come in.

use rustc_hash::FxHashMap;

/// Whether every triangle is reached from every other one over shared edges.
/// Corners are equal when their coordinates are, `-0.0` and `0.0` included.
/// `false` for no triangles.
pub(crate) fn edge_connected<const N: usize>(triangles: &[[[f64; N]; 3]]) -> bool {
    let key = |p: [f64; N]| p.map(|c| (c + 0.0).to_bits());
    // Each triangle's parent in a forest, one tree for each piece so far.
    let mut parent: Vec<usize> = (0..triangles.len()).collect();
    let mut first_at = FxHashMap::default();
    let mut pieces = triangles.len();
    for (i, t) in triangles.iter().enumerate() {
        for (from, to) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (key(from), key(to));
            let other = *first_at.entry((a.min(b), a.max(b))).or_insert(i);
            let (a, b) = (root(&mut parent, i), root(&mut parent, other));
            if a != b {
                parent[a.max(b)] = a.min(b);
                pieces -= 1;
            }
        }
    }
    pieces == 1
}

fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

#[cfg(test)]
mod tests {
    use super::edge_connected;

    #[test]
    fn triangles_hang_together_over_edges_in_any_order() {
        let [a, b, c, d, e]: [[f64; 2]; 5] = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [2.0, 2.0]];
        let far = |t: [[f64; 2]; 3]| t.map(|[x, y]| [x + 5.0, y]);
        let square = [[a, b, c], [a, c, d]];
        assert!(edge_connected(&square));
        assert!(edge_connected(&[[a, b, c], [[-0.0, 0.0], d, c]]), "either zero, either direction");
        assert!(edge_connected(&[[a, b, c], [a, d, [0.0, 2.0]], [a, c, d]]), "joined by a later one");
        assert!(!edge_connected(&[square[0], far(square[0]), square[1], far(square[1])]), "two squares in turn");
        assert!(!edge_connected(&[square[0], [c, e, [3.0, 2.0]]]), "a shared corner");
        assert!(!edge_connected::<2>(&[]));
    }
}
