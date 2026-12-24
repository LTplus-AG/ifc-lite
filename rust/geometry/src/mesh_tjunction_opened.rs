// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open, and which slivers closed them.

use super::edges::{Table, NONE};
use super::{doubled, Mesh, Tris};
use rustc_hash::FxHashMap;

/// What the removal of the slivers did to the surface.
pub(super) struct Opened {
    /// By sliver, whether the surface is worse off without its patch.
    pub(super) patch_needed: Vec<bool>,
    /// By sliver of such a patch, whether it closed an edge that is open now.
    pub(super) needed: Vec<bool>,
}

impl Opened {
    pub(super) fn is_empty(&self) -> bool {
        !self.patch_needed.contains(&true)
    }
}

/// Compare the edges of the mesh, before, and of the triangles `after` the
/// `slivers` went. An edge is open when an odd number of triangles meets at it,
/// counted without direction, since the triangles need not be oriented yet. A
/// mesh with a face twice needs more than the number, see [`doubled`].
///
/// Slivers that share edges are one patch. If a patch leaves more open edges
/// than it had, those of it on an edge that opened are needed. Otherwise it was
/// a flap or a strip along a border, however divided, and none of it is.
///
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and `table` has no other.
/// One that is on no sliver joins two points that a sliver edge was split at,
/// often as a new edge, and counts for the patch of that sliver edge.
pub(super) fn opened_edges(mesh: &Mesh, table: &mut Table, after: &Tris, slivers: &[u32]) -> Opened {
    let mut open = vec![false; table.ends.len()];
    for (tri, origin) in after.iter() {
        let sides = if origin == NONE {
            let sides = table.numbered(tri);
            open.resize(table.ends.len(), false);
            sides
        } else {
            table.sides[origin as usize]
        };
        for edge in sides {
            if let Some(open) = open.get_mut(edge as usize) {
                *open ^= true;
            }
        }
    }
    table.open.resize(table.ends.len(), false);
    if table.doubled {
        open = doubled::open_edges(mesh, table, after.iter());
    }
    if open == table.open {
        return Opened { patch_needed: Vec::new(), needed: Vec::new() };
    }
    let table = &*table;
    // Join the slivers at each edge; the lowest index stands for the patch.
    let mut patch: Vec<usize> = (0..slivers.len()).collect();
    let mut owner = vec![NONE; table.ends.len()];
    for (k, &sliver) in slivers.iter().enumerate() {
        for edge in table.sides[sliver as usize] {
            let owner = &mut owner[edge as usize];
            if *owner == NONE {
                *owner = k as u32;
            }
            let (a, b) = (first_of(&mut patch, *owner as usize), first_of(&mut patch, k));
            patch[a.max(b)] = a.min(b);
        }
    }
    // By corner, the sliver edges across from it. Few edges ask for them.
    let mut opposite: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut more_open = vec![0_i64; slivers.len()];
    for (edge, (&before, &after)) in table.open.iter().zip(&open).enumerate() {
        if before == after {
            continue;
        }
        let mut patches: Vec<usize> = if owner[edge] != NONE {
            vec![owner[edge] as usize]
        } else {
            if opposite.is_empty() {
                for &sliver in slivers {
                    let sides = table.sides[sliver as usize];
                    for (e, side) in sides.into_iter().enumerate() {
                        opposite.entry(corner_across(table, sides, e)).or_default().push(side);
                    }
                }
            }
            let [Some(a), Some(b)] = table.ends[edge].map(|place| opposite.get(&place)) else {
                continue;
            };
            a.iter().filter(|side| b.contains(side)).map(|&side| owner[side as usize] as usize).collect()
        };
        patches.iter_mut().for_each(|k| *k = first_of(&mut patch, *k));
        patches.sort_unstable();
        patches.dedup();
        patches.into_iter().for_each(|k| more_open[k] += i64::from(after) - i64::from(before));
    }
    let opened = |edge: u32| !table.open[edge as usize] && open[edge as usize];
    let patch_needed: Vec<bool> = (0..slivers.len()).map(|k| more_open[first_of(&mut patch, k)] > 0).collect();
    let needed = slivers.iter().zip(&patch_needed).map(|(&k, &patch)| patch && table.sides[k as usize].into_iter().any(opened));
    Opened { needed: needed.collect(), patch_needed }
}

/// The corner of a triangle with these `sides` that side `e` doesn't have.
fn corner_across(table: &Table, sides: [u32; 3], e: usize) -> u32 {
    let ends = table.ends[sides[e] as usize];
    let [a, b] = table.ends[sides[(e + 1) % 3] as usize];
    if ends.contains(&a) { b } else { a }
}

/// The lowest index of the patch `k` is in, with a shorter way there next time.
fn first_of(patch: &mut [usize], mut k: usize) -> usize {
    while patch[k] != k {
        patch[k] = patch[patch[k]];
        k = patch[k];
    }
    k
}
