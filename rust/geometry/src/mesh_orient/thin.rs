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
use rustc_hash::FxHashMap;

type Key = [u32; 3];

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
        if (v[0] == v[1] || v[1] == v[2] || v[2] == v[0]) && is_subgrid_triangle(mesh, t) {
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

/// Whether collapsed-weld triangle `t` has positive height below `SNAP_GRID`.
#[cold]
#[inline(never)]
fn is_subgrid_triangle(mesh: &Mesh, t: usize) -> bool {
    let pos = |c: usize| {
        let at = mesh.indices[3 * t + c] as usize * 3;
        [
            f64::from(mesh.positions[at]),
            f64::from(mesh.positions[at + 1]),
            f64::from(mesh.positions[at + 2]),
        ]
    };
    let (a, b, c) = (pos(0), pos(1), pos(2));
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    let height = v3::norm(v3::tri_normal(a, b, c)) / longest;
    height > 0.0 && height < SNAP_GRID
}

/// The three exact vertex keys of triangle `t`, with signed zeros folded.
fn tri_keys(mesh: &Mesh, t: usize) -> [Key; 3] {
    let key = |c: usize| {
        let b = mesh.indices[3 * t + c] as usize * 3;
        [
            (mesh.positions[b] + 0.0).to_bits(),
            (mesh.positions[b + 1] + 0.0).to_bits(),
            (mesh.positions[b + 2] + 0.0).to_bits(),
        ]
    };
    [key(0), key(1), key(2)]
}

/// The first two triangles on an exact edge, each with its direction, and how
/// many there are.
type OnEdge = ([(usize, bool); 2], usize);

/// Set `flip` of each triangle in `thin` so that it runs against its neighbour,
/// starting from the triangles of `closed` components. Only an edge of exactly
/// two triangles names a neighbour: on any other, such as the root of a
/// two-sided fin, the partner is a guess. A triangle not reached this way keeps
/// its authored winding.
#[cold]
#[inline(never)]
pub(super) fn follow_closed(mesh: &Mesh, thin: &[usize], closed: &[usize], flip: &mut [bool]) {
    if thin.is_empty() || closed.is_empty() {
        return;
    }
    // Intern exact vertex keys of `thin` triangles into dense `u32` IDs so WASM
    // reuses existing `FxHashMap<[u32; 3], u32>` and `FxHashMap<(u32, u32), u32>`
    // tables instead of monomorphizing a 24-byte-key `OnEdge` map.
    let mut vid: FxHashMap<Key, u32> = FxHashMap::default();
    let mut edge_slot: FxHashMap<(u32, u32), u32> = FxHashMap::default();
    let mut on_edge: Vec<OnEdge> = Vec::new();
    for &t in thin {
        let k = tri_keys(mesh, t);
        let mut intern = |key: Key| {
            let next = vid.len() as u32;
            *vid.entry(key).or_insert(next)
        };
        let v = [intern(k[0]), intern(k[1]), intern(k[2])];
        for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
            if a == b {
                continue;
            }
            let edge = if a < b { (a, b) } else { (b, a) };
            edge_slot.entry(edge).or_insert_with(|| {
                let slot = on_edge.len() as u32;
                on_edge.push(([(0, false); 2], 0));
                slot
            });
        }
    }
    for t in 0..flip.len() {
        let k = tri_keys(mesh, t);
        let v = [vid.get(&k[0]).copied(), vid.get(&k[1]).copied(), vid.get(&k[2]).copied()];
        for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
            let (Some(a), Some(b)) = (a, b) else { continue };
            if a == b {
                continue;
            }
            let (edge, forward) = if a < b { ((a, b), true) } else { ((b, a), false) };
            if let Some(&slot) = edge_slot.get(&edge) {
                let (first, count) = &mut on_edge[slot as usize];
                if let Some(entry) = first.get_mut(*count) {
                    *entry = (t, forward);
                }
                *count += 1;
            }
        }
    }
    let mut unsettled = vec![false; flip.len()];
    for &t in thin {
        unsettled[t] = true;
    }
    let mut next: Vec<usize> = closed.to_vec();
    while let Some(t) = next.pop() {
        let k = tri_keys(mesh, t);
        let v = [vid.get(&k[0]).copied(), vid.get(&k[1]).copied(), vid.get(&k[2]).copied()];
        for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
            let (Some(a), Some(b)) = (a, b) else { continue };
            if a == b {
                continue;
            }
            let (edge, forward) = if a < b { ((a, b), true) } else { ((b, a), false) };
            let Some(&slot) = edge_slot.get(&edge) else { continue };
            let ([first, second], 2) = on_edge[slot as usize] else { continue };
            let (other, same) = if first.0 == t { second } else { first };
            if unsettled[other] {
                unsettled[other] = false;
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
