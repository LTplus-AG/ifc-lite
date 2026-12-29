// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact edge-incidence and connected-part queries for [`super`], reusing
//! existing `FxHashMap<[u32; 3], u32>`, `FxHashMap<(u32, u32), u32>`, and
//! `FxHashSet<u64>` instantiations in WASM.

use super::{canon_pair, dir_key, key, tri_edges, valid_tri, Key, Part};
use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

/// Disjoint sets of triangles; the lowest number names each.
struct Sets(Vec<usize>);

impl Sets {
    fn root(&mut self, mut i: usize) -> usize {
        while self.0[i] != i {
            self.0[i] = self.0[self.0[i]];
            i = self.0[i];
        }
        i
    }

    fn join(&mut self, i: usize, j: usize) {
        let (i, j) = (self.root(i), self.root(j));
        self.0[i.max(j)] = i.min(j);
    }
}

/// How many triangles use each edge of a mesh, and the first of them.
/// Interns vertex keys into dense `u32` IDs so WASM reuses existing
/// `FxHashMap<[u32; 3], u32>` and `FxHashMap<(u32, u32), u32>` tables.
pub(super) struct Edges {
    pub(super) vid: Vec<u32>,
    pub(super) edge_id: FxHashMap<(u32, u32), u32>,
    pub(super) uses: Vec<(u32, u32)>,
}

impl Edges {
    #[cold]
    #[inline(never)]
    pub(super) fn new_with_interner(mesh: &Mesh, intern: &mut FxHashMap<Key, u32>) -> Self {
        let count = mesh.positions.len() / 3;
        let mut vid = Vec::with_capacity(count);
        for i in 0..count {
            let next = intern.len() as u32;
            vid.push(*intern.entry(key(mesh, i as u32)).or_insert(next));
        }
        let mut edge_id: FxHashMap<(u32, u32), u32> = FxHashMap::default();
        let mut uses: Vec<(u32, u32)> = Vec::new();
        for (n, t) in mesh.indices.chunks_exact(3).enumerate() {
            if !valid_tri(t, count) {
                continue;
            }
            for (a, b) in tri_edges(&vid, t) {
                if a == b {
                    continue;
                }
                let id = *edge_id.entry(canon_pair(a, b)).or_insert_with(|| {
                    let id = uses.len() as u32;
                    uses.push((0, n as u32));
                    id
                });
                uses[id as usize].0 += 1;
            }
        }
        Self { vid, edge_id, uses }
    }

    /// Join the triangles of every edge (or only edges with 2 uses when `only_two`).
    #[cold]
    #[inline(never)]
    fn joined(&self, mesh: &Mesh, only_two: bool) -> Sets {
        let count = mesh.positions.len() / 3;
        let mut sets = Sets((0..mesh.indices.len() / 3).collect());
        for (n, t) in mesh.indices.chunks_exact(3).enumerate() {
            if !valid_tri(t, count) {
                continue;
            }
            for (a, b) in tri_edges(&self.vid, t) {
                if a == b {
                    continue;
                }
                let (uses, first) = self.uses[self.edge_id[&canon_pair(a, b)] as usize];
                if !only_two || uses == 2 {
                    sets.join(first as usize, n);
                }
            }
        }
        sets
    }

    /// Whether each triangle lies in a closed surface: one connected over edges
    /// of two triangles, that uses every edge an even number of times.
    #[cold]
    #[inline(never)]
    pub(super) fn closed(&self, mesh: &Mesh) -> Vec<bool> {
        let count = mesh.positions.len() / 3;
        let ntri = mesh.indices.len() / 3;
        let mut sets = self.joined(mesh, true);
        let mut odd: FxHashSet<u64> = FxHashSet::default();
        for (n, t) in mesh.indices.chunks_exact(3).enumerate() {
            if !valid_tri(t, count) {
                continue;
            }
            for (a, b) in tri_edges(&self.vid, t) {
                if a == b {
                    continue;
                }
                let id = self.edge_id[&canon_pair(a, b)];
                if self.uses[id as usize].0 != 2 {
                    let use_of = dir_key(sets.root(n) as u32, id);
                    if !odd.remove(&use_of) {
                        odd.insert(use_of);
                    }
                }
            }
        }
        let mut open = vec![false; ntri];
        for key in odd {
            open[(key >> 32) as usize] = true;
        }
        (0..ntri).map(|n| !open[sets.root(n)]).collect()
    }

    /// The parts of `mesh`, in the order of their first triangle.
    #[cold]
    #[inline(never)]
    pub(super) fn parts(&self, mesh: &Mesh) -> Vec<Part> {
        let count = mesh.positions.len() / 3;
        let ntri = mesh.indices.len() / 3;
        let mut sets = self.joined(mesh, false);
        let mut slot = vec![u32::MAX; ntri];
        let mut parts: Vec<Part> = Vec::new();
        for (n, t) in mesh.indices.chunks_exact(3).enumerate() {
            if !valid_tri(t, count) {
                continue;
            }
            let root = sets.root(n);
            let i = if slot[root] == u32::MAX {
                let idx = parts.len();
                slot[root] = idx as u32;
                parts.push(Part::default());
                idx
            } else {
                slot[root] as usize
            };
            parts[i].at.push(3 * n);
        }
        parts
    }
}
