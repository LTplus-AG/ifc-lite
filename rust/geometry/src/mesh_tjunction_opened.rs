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

/// Compare the edges of the triangles `before` and `after` the `slivers` went.
/// An edge is open when an odd number of triangles meets at it, counted without
/// direction, since the triangles need not be oriented yet. Where a file has its
/// faces twice, an even number can be left and the edge be open all the same
/// (#15031), see [`Uses::open`].
///
/// Slivers that share edges are one patch. If a patch leaves more open edges
/// than it had, those of it on an edge that opened are needed. Otherwise it was
/// a flap or a strip along a border, however divided, and none of it is.
///
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and no other is looked at.
/// One that is on no sliver joins two points that a sliver edge was split at,
/// and counts for the patch of that sliver edge.
pub(super) fn opened_edges(mesh: &Mesh, before: &[u32], after: &[u32], slivers: &[[u32; 3]]) -> Opened {
    let corners: FxHashSet<Key> = slivers.iter().flatten().map(|&i| key_of(mesh, i, true)).collect();
    let keys: Vec<Option<Key>> = (0..(mesh.positions.len() / 3) as u32)
        .map(|i| Some(key_of(mesh, i, true)).filter(|key| corners.contains(key)))
        .collect();
    let mut uses: FxHashMap<Edge, [Uses; 2]> = FxHashMap::default();
    let mut seen: FxHashSet<[Key; 3]> = FxHashSet::default();
    for (when, triangles) in [before, after].into_iter().enumerate() {
        seen.clear();
        for t in triangles.chunks_exact(3) {
            if t.iter().filter(|&&i| keys.get(i as usize).is_some_and(Option::is_some)).count() < 2 {
                continue;
            }
            let first = t.iter().any(|&i| i as usize >= keys.len()) || seen.insert(same_from_any_corner(mesh, t));
            for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                let at = |i: u32| keys.get(i as usize).copied().flatten();
                if let (Some(a), Some(b)) = (at(u), at(v)) {
                    if a != b {
                        let edge = canon(a, b);
                        let uses = &mut uses.entry(edge).or_default()[when];
                        uses.count += 1;
                        uses.different += u32::from(first);
                        uses.balance += if edge.0 == a { 1 } else { -1 };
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
    let mut opposite: FxHashMap<Key, Vec<Edge>> = FxHashMap::default();
    for (k, sides) in edges.iter().enumerate() {
        for edge in sides.iter().filter(|(a, b)| a != b) {
            let (a, b) = (first_of(&mut patch, *owner.entry(*edge).or_insert(k)), first_of(&mut patch, k));
            patch[a.max(b)] = a.min(b);
        }
        let [a, b, c] = slivers[k].map(|i| key_of(mesh, i, true));
        for (corner, side) in [(c, sides[0]), (a, sides[1]), (b, sides[2])] {
            opposite.entry(corner).or_default().push(side);
        }
    }
    let mut more_open = vec![0_i64; edges.len()];
    for (edge, uses) in &uses {
        let change = i64::from(uses[1].open()) - i64::from(uses[0].open());
        if change == 0 {
            continue;
        }
        let mut patches: Vec<usize> = match (owner.get(edge), opposite.get(&edge.0), opposite.get(&edge.1)) {
            (Some(&k), ..) => vec![k],
            (None, Some(a), Some(b)) => {
                a.iter().filter(|side| b.contains(side)).filter_map(|side| owner.get(side).copied()).collect()
            }
            _ => continue,
        };
        patches.iter_mut().for_each(|k| *k = first_of(&mut patch, *k));
        patches.sort_unstable();
        patches.dedup();
        patches.into_iter().for_each(|k| more_open[k] += change);
    }
    let opened = |edge: &Edge| uses.get(edge).is_some_and(|uses| uses[1].open() && !uses[0].open());
    let patch_needed: Vec<bool> = (0..edges.len()).map(|k| more_open[first_of(&mut patch, k)] > 0).collect();
    let needed = edges.iter().zip(&patch_needed).map(|(sides, &patch)| patch && sides.iter().any(opened)).collect();
    Opened { patch_needed, needed }
}

/// The triangles at an edge.
#[derive(Clone, Copy, Default)]
struct Uses {
    count: u32,
    /// The same without those that are there already, in the same direction.
    different: u32,
    /// How many more go one way along the edge than the other.
    balance: i32,
}

impl Uses {
    /// An odd number is open. An even number is too if triangles are repeated,
    /// the different ones are odd in number and the directions don't cancel:
    /// one face twice, and nothing on the other side. Directions alone don't
    /// tell, since a file may wind the two faces at an edge the same way.
    fn open(self) -> bool {
        self.count % 2 == 1 || (self.different % 2 == 1 && self.balance != 0)
    }
}

/// The corners of a triangle in its direction, from the lowest one on.
fn same_from_any_corner(mesh: &Mesh, t: &[u32]) -> [Key; 3] {
    let [a, b, c] = [t[0], t[1], t[2]].map(|i| key_of(mesh, i, true));
    [[a, b, c], [b, c, a], [c, a, b]].into_iter().min().unwrap_or([a, b, c])
}

/// The lowest index of the patch `k` is in, with a shorter way there next time.
fn first_of(patch: &mut [usize], mut k: usize) -> usize {
    while patch[k] != k {
        patch[k] = patch[patch[k]];
        k = patch[k];
    }
    k
}

#[cfg(test)]
mod tests {
    use super::Uses;

    #[test]
    fn issue_15031_a_repeated_triangle_closes_no_edge() {
        let open = |count, different, balance| Uses { count, different, balance }.open();
        assert!(!open(2, 2, 0), "two faces");
        assert!(!open(2, 2, 2), "two faces that the file winds the same way");
        assert!(!open(4, 2, 0), "both faces twice");
        assert!(!open(4, 3, 0), "one face twice, two others on the far side");
        assert!(open(1, 1, 1), "one face");
        assert!(open(2, 1, 2), "one face twice");
        assert!(open(3, 2, 1), "one face twice, one other");
    }
}
