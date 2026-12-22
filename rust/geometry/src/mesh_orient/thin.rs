// SPDX-License-Identifier: MPL-2.0

//! Winding of kept authored corners that the weld collapses.
//!
//! Source cleanup keeps an authored corner below the kernel's snap grid
//! (#14343). One with an edge shorter than the weld grid has two equal corners
//! here and would use the edge to the third twice, so a closed solid would
//! count as non-manifold. Such a triangle bounds nothing at the weld's
//! resolution: it adds no edge and no component, and its winding follows the
//! closed component it touches, edge by exact edge.
//!
//! A taller triangle can collapse too, mostly in a boolean result. It counts as
//! before: the grid-based cleanup keeps it, so it is part of that surface.

use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

type Key = [u32; 3];
type Edge = (Key, Key);

/// Collect such corners in `thin` and mark them visited: they are in no
/// component. `push` gets the welded edges of every other triangle, each with
/// its slot.
pub(super) fn split_off(
    mesh: &Mesh,
    corners: impl Fn(usize) -> [u32; 3],
    thin: &mut Vec<usize>,
    visited: &mut [bool],
    mut push: impl FnMut(u32, u32, usize),
) {
    thin.clear();
    for (t, visited) in visited.iter_mut().enumerate() {
        let v = corners(t);
        if is_thin(mesh, t, v) {
            thin.push(t);
            *visited = true;
            continue;
        }
        let base = t * 3;
        if v[0] != v[1] { push(v[0], v[1], base); }
        if v[1] != v[2] { push(v[1], v[2], base + 1); }
        if v[2] != v[0] { push(v[2], v[0], base + 2); }
    }
}

/// Whether triangle `t`, with the welded corners `v`, is such a corner.
fn is_thin(mesh: &Mesh, t: usize, v: [u32; 3]) -> bool {
    if v[0] != v[1] && v[1] != v[2] && v[2] != v[0] {
        return false;
    }
    let [a, b, c] = [0, 1, 2].map(|c| {
        let at = mesh.indices[3 * t + c] as usize * 3;
        [0, 1, 2].map(|i| f64::from(mesh.positions[at + i]))
    });
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    let height = v3::norm(v3::tri_normal(a, b, c)) / longest;
    height > 0.0 && height < SNAP_GRID
}

/// The exact edges of triangle `t` that have a length: sorted ends, and whether
/// the triangle runs from the first to the second.
fn edges(mesh: &Mesh, t: usize) -> impl Iterator<Item = (Edge, bool)> {
    let k = [0, 1, 2].map(|c| {
        let b = mesh.indices[3 * t + c] as usize * 3;
        [0, 1, 2].map(|i| (mesh.positions[b + i] + 0.0).to_bits())
    });
    [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])].into_iter().filter(|(a, b)| a != b)
        .map(|(a, b)| if a < b { ((a, b), true) } else { ((b, a), false) })
}

/// The first two triangles on an exact edge, each with its direction, and how
/// many there are.
type OnEdge = ([(usize, bool); 2], usize);

/// Set `flip` of each triangle in `thin` so that it runs against its neighbour,
/// starting from the triangles of `closed` components. Only an edge of exactly
/// two triangles names a neighbour: on any other, such as the root of a
/// two-sided fin, the partner is a guess. A triangle not reached this way keeps
/// its authored winding.
pub(super) fn follow_closed(mesh: &Mesh, thin: &[usize], closed: &[usize], flip: &mut [bool]) {
    if thin.is_empty() || closed.is_empty() {
        return;
    }
    let mut on_edge: FxHashMap<Edge, OnEdge> = FxHashMap::default();
    for &t in thin {
        for (edge, _) in edges(mesh, t) {
            on_edge.insert(edge, ([(0, false); 2], 0));
        }
    }
    for t in 0..flip.len() {
        for (edge, forward) in edges(mesh, t) {
            if let Some((first, count)) = on_edge.get_mut(&edge) {
                if let Some(slot) = first.get_mut(*count) {
                    *slot = (t, forward);
                }
                *count += 1;
            }
        }
    }
    let mut unsettled: FxHashSet<usize> = thin.iter().copied().collect();
    let mut next: Vec<usize> = closed.to_vec();
    while let Some(t) = next.pop() {
        for (edge, forward) in edges(mesh, t) {
            let Some(&([a, b], 2)) = on_edge.get(&edge) else {
                continue;
            };
            let (other, same) = if a.0 == t { b } else { a };
            if unsettled.remove(&other) {
                flip[other] = flip[t] ^ (forward == same);
                next.push(other);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{orient_mesh_outward_verdict, OrientVerdict};
    use crate::Mesh;

    #[test]
    fn corners_alone_claim_nothing() {
        let mut mesh = Mesh::new();
        mesh.positions = vec![0., 0., 0., 1., 0., 0., 1., 1e-6, 0., 0., 1., 0., 0., 1., 1e-6];
        mesh.indices = vec![0, 1, 2, 0, 3, 4];
        assert_eq!(orient_mesh_outward_verdict(&mut mesh), OrientVerdict::INDETERMINATE);
        assert_eq!(mesh.indices, [0, 1, 2, 0, 3, 4]);
    }

    #[test]
    fn a_two_sided_fin_keeps_its_winding_in_any_order() {
        // A closed tetrahedron and a fin on its edge 0-1, used both ways.
        let solid = [[0, 1, 3], [1, 0, 2], [0, 3, 2], [1, 2, 3]];
        let fin = [[1, 0, 4], [0, 1, 4]];
        for (start, fin_first) in (0..8).map(|n| (n % 4, n > 3)) {
            let mut mesh = Mesh::new();
            mesh.positions = vec![0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1., 2e-6, -2e-6, 0.];
            let mut faces = solid;
            faces.rotate_left(start);
            let (order, at) = if fin_first { ([fin.concat(), faces.concat()], 0..6) } else { ([faces.concat(), fin.concat()], 12..18) };
            mesh.indices = order.concat();
            let verdict = orient_mesh_outward_verdict(&mut mesh);
            assert!(verdict.is_single_closed_solid(), "{verdict:?}");
            assert_eq!(mesh.indices[at], fin.concat(), "start {start}, fin first {fin_first}");
        }
    }
}
