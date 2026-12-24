// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open, and which slivers closed them.

use super::plan::{canon, key_of, Key};
use super::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

type Edge = (Key, Key);

/// How many triangles meet at an edge before and after the slivers went.
type Uses = FxHashMap<Edge, [u32; 2]>;

/// How often the slivers are searched for flaps.
const MAX_FLAP_PASSES: usize = 8;

/// What the removal of the slivers did to the surface.
pub(super) struct Opened {
    any: bool,
    /// By sliver, whether it closed an edge that is open now.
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
/// An edge is opened when an even number of triangles met at it and an odd
/// number meets there now, counted without direction, since the triangles need
/// not be oriented yet. A flap closes nothing, so `before` is taken without it.
///
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and no other is looked at.
pub(super) fn opened_edges(mesh: &Mesh, before: &[u32], after: &[u32], slivers: &[[u32; 3]]) -> Opened {
    let corners: FxHashSet<Key> = slivers.iter().flatten().map(|&i| key_of(mesh, i, true)).collect();
    let keys: Vec<Option<Key>> = (0..(mesh.positions.len() / 3) as u32)
        .map(|i| Some(key_of(mesh, i, true)).filter(|key| corners.contains(key)))
        .collect();
    let mut uses = Uses::default();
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
    let flaps = take_flaps(&edges, &mut uses);
    let opened = |&[before, after]: &[u32; 2]| before.is_multiple_of(2) && !after.is_multiple_of(2);
    let closed_one = |edges: &[Edge; 3]| edges.iter().any(|edge| uses.get(edge).is_some_and(opened));
    Opened {
        any: uses.values().any(opened),
        needed: edges.iter().zip(flaps).map(|(edges, flap)| !flap && closed_one(edges)).collect(),
    }
}

/// Take the slivers that hang on by one edge out of the count before. With two
/// of its edges open, a sliver leaves fewer open edges when it goes than while
/// it is there. That can make its neighbour a flap too, so a strip along a
/// border is searched from both ends in turn.
fn take_flaps(edges: &[[Edge; 3]], uses: &mut Uses) -> Vec<bool> {
    let mut flaps = vec![false; edges.len()];
    for pass in 0..MAX_FLAP_PASSES {
        let mut found = false;
        for step in 0..edges.len() {
            let k = if pass.is_multiple_of(2) { step } else { edges.len() - 1 - step };
            let open = |edge: &&Edge| uses.get(*edge).is_some_and(|n| !n[0].is_multiple_of(2));
            if flaps[k] || edges[k].iter().filter(open).count() < 2 {
                continue;
            }
            (flaps[k], found) = (true, true);
            for edge in &edges[k] {
                if let Some(n) = uses.get_mut(edge) {
                    n[0] = n[0].saturating_sub(1);
                }
            }
        }
        if !found {
            break;
        }
    }
    flaps
}
