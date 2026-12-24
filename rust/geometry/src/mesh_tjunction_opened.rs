// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open, and which slivers closed them.

use super::plan::{canon, key_of, Key};
use super::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

type Edge = (Key, Key);

/// What the removal of the slivers did to the surface.
pub(super) struct Opened {
    any: bool,
    /// By sliver, whether the surface is worse off without it.
    needed: Vec<bool>,
}

impl Opened {
    pub(super) fn is_empty(&self) -> bool {
        !self.any
    }

    pub(super) fn needs(&self, sliver: usize) -> bool {
        self.needed[sliver]
    }
}

/// Compare the edges of the triangles `before` and `after` the `slivers` went.
/// An edge is open when an odd number of triangles meets at it, counted without
/// direction, since the triangles need not be oriented yet.
///
/// Slivers that share edges are one patch. If a patch leaves more open edges
/// than it had, those of it on an edge that opened are needed. Otherwise it was
/// a flap or a strip along a border, however divided, and none of it is.
///
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and no other is looked at.
pub(super) fn opened_edges(mesh: &Mesh, before: &[u32], after: &[u32], slivers: &[[u32; 3]]) -> Opened {
    let corners: FxHashSet<Key> = slivers.iter().flatten().map(|&i| key_of(mesh, i, true)).collect();
    let keys: Vec<Option<Key>> = (0..(mesh.positions.len() / 3) as u32)
        .map(|i| Some(key_of(mesh, i, true)).filter(|key| corners.contains(key)))
        .collect();
    let mut uses: FxHashMap<Edge, [u32; 2]> = FxHashMap::default();
    for (when, triangles) in [before, after].into_iter().enumerate() {
        for t in triangles.chunks_exact(3) {
            for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                let at = |i: u32| keys.get(i as usize).copied().flatten();
                if let (Some(a), Some(b)) = (at(u), at(v)) {
                    if a != b {
                        uses.entry(canon(a, b)).or_default()[when] += 1;
                    }
                }
            }
        }
    }
    let edges: Vec<[Edge; 3]> = slivers
        .iter()
        .map(|tri| {
            let [a, b, c] = tri.map(|i| key_of(mesh, i, true));
            [canon(a, b), canon(b, c), canon(c, a)]
        })
        .collect();
    // Join the slivers at each edge; the lowest index stands for the patch.
    let mut patch: Vec<usize> = (0..edges.len()).collect();
    let mut owner: FxHashMap<Edge, usize> = FxHashMap::default();
    for (k, sides) in edges.iter().enumerate() {
        for edge in sides.iter().filter(|(a, b)| a != b) {
            let (a, b) = (first_of(&mut patch, *owner.entry(*edge).or_insert(k)), first_of(&mut patch, k));
            patch[a.max(b)] = a.min(b);
        }
    }
    let mut any = false;
    let mut more_open = vec![0_i64; edges.len()];
    for (edge, &[before, after]) in &uses {
        let change = i64::from(after % 2) - i64::from(before % 2);
        match owner.get(edge) {
            Some(&k) => more_open[first_of(&mut patch, k)] += change,
            None => any |= change > 0, // from a split, on no sliver
        }
    }
    let opened = |edge: &Edge| uses.get(edge).is_some_and(|n| n[0].is_multiple_of(2) && !n[1].is_multiple_of(2));
    let needed: Vec<bool> = (0..edges.len())
        .map(|k| more_open[first_of(&mut patch, k)] > 0 && edges[k].iter().any(opened))
        .collect();
    Opened { any: any || needed.contains(&true), needed }
}

/// The lowest index of the patch `k` is in, with a shorter way there next time.
fn first_of(patch: &mut [usize], mut k: usize) -> usize {
    while patch[k] != k {
        patch[k] = patch[patch[k]];
        k = patch[k];
    }
    k
}
