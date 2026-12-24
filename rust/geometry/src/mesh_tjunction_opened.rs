// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which edges a removal of slivers left open.

use super::plan::{canon, key_of, Key};
use super::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};

/// Edges an even number of triangles met at before and an odd number meets at
/// now. Counted without direction, since the triangles need not be oriented
/// yet.
pub(super) struct Opened(FxHashSet<(Key, Key)>);

impl Opened {
    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether `tri` has one of the edges.
    pub(super) fn touches(&self, mesh: &Mesh, tri: [u32; 3]) -> bool {
        let keys = tri.map(|i| key_of(mesh, i, true));
        (0..3).any(|k| self.0.contains(&canon(keys[k], keys[(k + 1) % 3])))
    }
}

/// Compare the edges of the triangles `before` and `after` the `slivers` went.
/// Dropping a sliver changes its own edges, and a split replaces one of them by
/// others; the edges a split adds inside a triangle always come in pairs. So
/// only edges between two sliver corners can open, and no other is looked at.
pub(super) fn opened_edges(mesh: &Mesh, before: &[u32], after: &[u32], slivers: &[[u32; 3]]) -> Opened {
    let corners: FxHashSet<Key> = slivers.iter().flatten().map(|&i| key_of(mesh, i, true)).collect();
    let keys: Vec<Option<Key>> = (0..(mesh.positions.len() / 3) as u32)
        .map(|i| Some(key_of(mesh, i, true)).filter(|key| corners.contains(key)))
        .collect();
    let mut uses: FxHashMap<(Key, Key), [u32; 2]> = FxHashMap::default();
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
    let opened = |&(_, [before, after]): &(_, [u32; 2])| before % 2 == 0 && after % 2 == 1;
    Opened(uses.into_iter().filter(opened).map(|(edge, _)| edge).collect())
}
