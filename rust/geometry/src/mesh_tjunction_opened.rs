// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open, and which slivers closed them.

use super::edges::{Table, NONE};
use super::{pos_of, v3, Mesh, Repair, Tris};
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
/// `slivers` went. Odd multiplicity matters even before orientation. Where
/// several faces share an edge, also protect directed cancellation (#15031).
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn opened_edges(
    mesh: &Mesh,
    table: &mut Table,
    after: &Tris,
    slivers: &[u32],
    h_eps: f64,
    balance: Option<&mut Balance>,
) -> Opened {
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
    if balance.is_none()
        && table.uses.iter().zip(&odd).all(|(&uses, &now)| (uses & 1 != 0) == now)
    {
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
    let mut directed = balance.map(|b| b.compare(table, after, slivers, &mut patch));
    // By corner, the sliver edges across from it. Few edges ask for them.
    let mut opposite: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut patches: Vec<usize> = Vec::new();
    let mut borders = vec![Border::default(); slivers.len()];
    for (edge, (&uses, &after_odd)) in table.uses.iter().zip(&odd).enumerate() {
        let before = uses & 1 != 0;
        let parity_changed = before != after_odd;
        if !parity_changed && directed.as_ref().is_none_or(|d| !d.changed(edge)) {
            continue;
        }
        if owner[edge] == NONE {
            if opposite.is_empty() {
                fill_opposite(table, slivers, &mut opposite);
            }
            let [p0, p1] = table.ends[edge];
            let (Some(a), Some(b)) = (opposite.get(&p0), opposite.get(&p1)) else {
                continue;
            };
            patches.clear();
            for &side in a {
                if b.contains(&side) {
                    patches.push(first_of(&mut patch, owner[side as usize] as usize));
                }
            }
            patches.sort_unstable();
            patches.dedup();
            let change = i64::from(after_odd) - i64::from(before);
            for &k in &patches {
                if parity_changed {
                    borders[k].change += change;
                    // A split changes the border independently of the dropped fan.
                    borders[k].split = true;
                }
                if let Some(d) = &mut directed {
                    d.visit(table, edge, k);
                }
            }
            continue;
        }
        let k = owner[edge] as usize;
        let root = first_of(&mut patch, k);
        if parity_changed {
            record_border_edge(mesh, table, slivers[k], edge, before, &mut borders[root]);
        }
        if let Some(d) = &mut directed {
            d.visit(table, edge, root);
        }
    }
    drop_folded_tips(table, after, h_eps, &mut borders);
    let mut patch_needed = vec![false; slivers.len()];
    let mut needed = vec![false; slivers.len()];
    for (k, &sliver) in slivers.iter().enumerate() {
        let root = first_of(&mut patch, k);
        let sides = table.sides[sliver as usize];
        let parity = borders[root].change > 0;
        let lost_balance = directed.as_ref().is_some_and(|d| d.needs_repair(root));
        if parity || lost_balance {
            patch_needed[k] = true;
            if (parity && sides.into_iter().any(|e| table.uses[e as usize] & 1 == 0 && odd[e as usize]))
                || (lost_balance && directed.as_ref().is_some_and(|d| d.helps(table, sides)))
            {
                needed[k] = true;
            }
        }
    }
    Opened { needed, patch_needed }
}

#[derive(Clone, Copy, Default)]
struct Border {
    change: i64,
    split: bool,
    legs: [[u32; 2]; 2],
    removed: usize,
    shorter_by: f64,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn record_border_edge(
    mesh: &Mesh, table: &Table, sliver: u32, edge: usize, before: bool, border: &mut Border,
) {
    let sides = table.sides[sliver as usize];
    let side = if sides[0] == edge as u32 { 0 } else if sides[1] == edge as u32 { 1 } else { 2 };
    let tri = mesh.triangle(sliver);
    let length = v3::dist(pos_of(mesh, tri[side]), pos_of(mesh, tri[(side + 1) % 3]));
    if before {
        border.change -= 1;
        if border.removed < 2 {
            border.legs[border.removed] = table.ends[edge];
        }
        border.removed += 1;
        border.shorter_by += length;
    } else {
        border.change += 1;
        border.shorter_by -= length;
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn drop_folded_tips(table: &Table, after: &Tris, h_eps: f64, borders: &mut [Border]) {
    let mut used = Vec::new();
    for border in borders {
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
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn fill_opposite(table: &Table, slivers: &[u32], opposite: &mut FxHashMap<u32, Vec<u32>>) {
    for &sliver in slivers {
        let sides = table.sides[sliver as usize];
        for (e, side) in sides.into_iter().enumerate() {
            opposite.entry(corner_across(table, sides, e)).or_default().push(side);
        }
    }
}

/// The corner of a triangle with these `sides` that side `e` doesn't have.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn corner_across(table: &Table, sides: [u32; 3], e: usize) -> u32 {
    let ends = table.ends[sides[e] as usize];
    let [a, b] = table.ends[sides[(e + 1) % 3] as usize];
    if ends.contains(&a) { b } else { a }
}

/// The lowest index of the patch `k` is in, with a shorter way there next time.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn first_of(patch: &mut [usize], mut k: usize) -> usize {
    while patch[k] != k {
        patch[k] = patch[patch[k]];
        k = patch[k];
    }
    k
}

const PATCH_MULTI: u8 = 1;
const PATCH_WAS_OPEN: u8 = 2;
const PATCH_WORSENED: u8 = 4;

/// On a four-use edge, dropping the two faces going one way changes (2, 2)
/// into (0, 2). Both totals are even. Count signed uses on the same folded
/// edge numbers as the parity check, once for the input and once per repair.
pub(super) struct Balance {
    before: Vec<i64>,
    protected: Vec<bool>,
    /// Which of this round's slivers belong to a multi-edge patch.
    on_multi: Vec<bool>,
}

impl Balance {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn new(mesh: &Mesh, table: &Table, slivers: &[u32], repair: Repair) -> Option<Self> {
        if !matches!(repair, Repair::Watertight | Repair::WatertightDeep) || !slivers.iter().any(|&k| {
            table.sides[k as usize].iter().any(|&e| table.uses[e as usize] > 2)
        }) {
            return None;
        }
        let mut before = vec![0; table.ends.len()];
        for (tri, &sides) in mesh.indices.chunks_exact(3).zip(&table.sides) {
            add_triangle(&mut before, table, [tri[0], tri[1], tri[2]], sides);
        }
        let mut protected = vec![false; table.uses.len()];
        for (slot, &uses) in protected.iter_mut().zip(&table.uses) {
            if uses > 2 {
                *slot = true;
            }
        }
        Some(Self { before, protected, on_multi: Vec::new() })
    }

    /// Restoring one layer of a thin strip can expose the next one, even
    /// when none of the remaining slivers still touches the original edge.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn mark_restored(&mut self, table: &Table, slivers: &[u32], stay: &[bool]) {
        for (&k, &multi) in slivers.iter().zip(&self.on_multi) {
            if multi && stay[k as usize] {
                for edge in table.sides[k as usize] {
                    self.protected[edge as usize] = true;
                }
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn compare<'a>(
        &'a mut self, table: &Table, tris: &Tris, slivers: &[u32], patch: &mut [usize],
    ) -> Directed<'a> {
        // Numbering a split can append edges. They had zero uses before cleanup.
        self.before.resize(table.ends.len(), 0);
        self.protected.resize(table.ends.len(), false);
        let mut after = vec![0; table.ends.len()];
        for (tri, origin) in tris.iter() {
            add_triangle(&mut after, table, tri, table.sides_of(tri, origin));
        }
        let mut flags = vec![0_u8; slivers.len()];
        for (k, &sliver) in slivers.iter().enumerate() {
            let root = first_of(patch, k);
            let mut f = flags[root];
            for edge in table.sides[sliver as usize] {
                if self.protected[edge as usize] {
                    f |= PATCH_MULTI;
                }
                if self.before[edge as usize] != 0 {
                    f |= PATCH_WAS_OPEN;
                }
            }
            flags[root] = f;
        }
        self.on_multi.clear();
        self.on_multi.resize(slivers.len(), false);
        for (k, slot) in self.on_multi.iter_mut().enumerate() {
            if flags[first_of(patch, k)] & PATCH_MULTI != 0 {
                *slot = true;
            }
        }
        Directed {
            before: &self.before,
            protected: &self.protected,
            after,
            flags,
            more_open: vec![0; slivers.len()],
        }
    }
}

/// The first endpoint stored for an edge fixes its positive direction.
/// Ignore sides outside the sliver corners, just as the parity walk does.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_triangle(net: &mut [i64], table: &Table, tri: [u32; 3], sides: [u32; 3]) {
    for (i, edge) in sides.into_iter().enumerate() {
        if let (Some(slot), Some(ends)) = (net.get_mut(edge as usize), table.ends.get(edge as usize)) {
            *slot += if table.place(tri[i]) == ends[0] { 1 } else { -1 };
        }
    }
}

struct Directed<'a> {
    before: &'a [i64],
    protected: &'a [bool],
    after: Vec<i64>,
    flags: Vec<u8>,
    more_open: Vec<i64>,
}

impl Directed<'_> {
    fn changed(&self, edge: usize) -> bool {
        self.before[edge].abs() != self.after[edge].abs()
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn visit(&mut self, table: &Table, edge: usize, root: usize) {
        let f = self.flags[root];
        if f & PATCH_MULTI == 0 {
            return;
        }
        let (before, after) = (self.before[edge], self.after[edge]);
        self.more_open[root] += i64::from(after != 0) - i64::from(before != 0);
        // A split can consume the shared edge completely and transfer the
        // imbalance to existing ordinary sides of a previously closed patch.
        if after.abs() > before.abs()
            && (self.protected[edge]
                || table.uses[edge] == 0
                || (f & PATCH_WAS_OPEN == 0 && before == 0))
        {
            self.flags[root] = f | PATCH_WORSENED;
        }
    }

    fn needs_repair(&self, root: usize) -> bool {
        self.flags[root] & PATCH_WORSENED != 0 && self.more_open[root] > 0
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn helps(&self, table: &Table, sides: [u32; 3]) -> bool {
        for (i, edge) in sides.into_iter().enumerate() {
            let e = edge as usize;
            // Side i starts at the corner opposite side i+1.
            let along = corner_across(table, sides, (i + 1) % 3) == table.ends[e][0];
            if self.after[e].abs() > self.before[e].abs() && along == (self.after[e] < 0) {
                return true;
            }
        }
        false
    }
}
