// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open, and which slivers closed them.

use super::edges::{Table, NONE};
use super::{pos_of, v3, Mesh, Tris};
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
/// counted without direction, since the triangles need not be oriented yet.
///
/// Slivers that share edges are one patch. If a patch leaves more open edges
/// than it had, those of it on an edge that opened are needed. Otherwise it was
/// a flap or a strip along a border, however divided, and none of it is.
/// A free tip can fold two long sides back over several shorter segments.
/// Removing that tip shortens the border even though it adds segments.
///
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and `table` has no other.
/// One that is on no sliver joins two points that a sliver edge was split at,
/// often as a new edge, and counts for the patch of that sliver edge.
pub(super) fn opened_edges(mesh: &Mesh, table: &mut Table, after: &Tris, slivers: &[u32], h_eps: f64) -> Opened {
    let mut odd = vec![false; table.ends.len()];
    for (tri, origin) in after.iter() {
        let sides = if origin == NONE {
            let sides = table.numbered(tri);
            odd.resize(table.ends.len(), false);
            sides
        } else {
            table.sides[origin as usize]
        };
        for edge in sides {
            if let Some(odd) = odd.get_mut(edge as usize) {
                *odd ^= true;
            }
        }
    }
    if odd == table.odd {
        return Opened { patch_needed: Vec::new(), needed: Vec::new() };
    }
    let table = &*table;
    let (mut patch, owner) = patches(table, slivers);
    // By corner, the sliver edges across from it. Few edges ask for them.
    let mut opposite: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut borders = vec![Border::default(); slivers.len()];
    for (edge, (&before, &after)) in table.odd.iter().zip(&odd).enumerate() {
        if before == after {
            continue;
        }
        let change = i64::from(after) - i64::from(before);
        if owner[edge] == NONE {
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
            let mut patches: Vec<_> = a.iter().filter(|side| b.contains(side))
                .map(|&side| first_of(&mut patch, owner[side as usize] as usize)).collect();
            patches.sort_unstable();
            patches.dedup();
            for k in patches {
                borders[k].change += change;
                // A split changes the border independently of the dropped fan.
                borders[k].split = true;
            }
            continue;
        }
        let k = owner[edge] as usize;
        let border = &mut borders[first_of(&mut patch, k)];
        border.change += change;
        let sliver = slivers[k];
        let sides = table.sides[sliver as usize];
        let side = if sides[0] == edge as u32 { 0 } else if sides[1] == edge as u32 { 1 } else { 2 };
        let tri = mesh.triangle(sliver);
        let length = v3::dist(pos_of(mesh, tri[side]), pos_of(mesh, tri[(side + 1) % 3]));
        if before {
            if border.removed < 2 {
                border.legs[border.removed] = table.ends[edge];
            }
            border.removed += 1;
            border.shorter_by += length;
        } else {
            border.shorter_by -= length;
        }
    }
    let mut used = Vec::new();
    for border in &mut borders {
        if border.change > 0 && !border.split && border.removed == 2 && border.shorter_by > h_eps {
            if let Some(tip) = border.legs[0].into_iter().find(|p| border.legs[1].contains(p)) {
                // All candidate tips are folded sliver corners. Mark them in
                // one pass, only when a fan could shorten the boundary.
                if used.is_empty() {
                    used.resize(table.ends.len() * 2, false);
                    for &i in &after.indices {
                        if let Some(seen) = used.get_mut(table.place(i) as usize) {
                            *seen = true;
                        }
                    }
                }
                if !used[tip as usize] {
                    border.change = 0;
                }
            }
        }
    }
    let opened = |edge: u32| !table.odd[edge as usize] && odd[edge as usize];
    let patch_needed: Vec<bool> = (0..slivers.len()).map(|k| borders[first_of(&mut patch, k)].change > 0).collect();
    let needed = slivers.iter().zip(&patch_needed).map(|(&k, &patch)| patch && table.sides[k as usize].into_iter().any(opened));
    Opened { needed: needed.collect(), patch_needed }
}

#[derive(Clone, Default)]
struct Border {
    change: i64,
    split: bool,
    legs: [[u32; 2]; 2],
    removed: usize,
    shorter_by: f64,
}

/// The corner of a triangle with these `sides` that side `e` doesn't have.
fn corner_across(table: &Table, sides: [u32; 3], e: usize) -> u32 {
    let ends = table.ends[sides[e] as usize];
    let [a, b] = table.ends[sides[(e + 1) % 3] as usize];
    if ends.contains(&a) { b } else { a }
}

/// Join the slivers at each edge; the lowest index stands for the patch. By
/// sliver, one of its patch, for [`first_of`]; and by edge, a sliver there.
#[inline(never)]
pub(super) fn patches(table: &Table, slivers: &[u32]) -> (Vec<usize>, Vec<u32>) {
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
    (patch, owner)
}

/// The lowest index of the patch `k` is in, with a shorter way there next time.
pub(super) fn first_of(patch: &mut [usize], mut k: usize) -> usize {
    while patch[k] != k {
        patch[k] = patch[patch[k]];
        k = patch[k];
    }
    k
}
