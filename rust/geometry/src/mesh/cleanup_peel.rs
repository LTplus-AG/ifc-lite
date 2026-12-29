// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Restored-needle propagation, once-per-assembly duplicate removal, and O(W)
//! edge-indexed peeling for [`Mesh::drop_degenerate_triangles_unless_closed`].

use super::Mesh;
use crate::mesh_check::{bits_zero_folded, Key3};
use rustc_hash::{FxHashMap, FxHashSet};

type EdgeKey = (Key3, Key3);
type TriEdges = [(EdgeKey, bool); 3];

#[cfg(test)]
thread_local! {
    /// Deterministic work counter for restored-needle propagation and dedup scans.
    static RESTORED_WORK_UNITS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
#[inline]
fn count_work(units: usize) {
    RESTORED_WORK_UNITS.with(|c| c.set(c.get() + units));
}

#[cfg(not(test))]
#[inline]
fn count_work(_units: usize) {}

#[cfg(test)]
pub(crate) fn take_restored_work_units() -> usize {
    RESTORED_WORK_UNITS.with(|c| c.replace(0))
}

#[inline]
fn corner_key(positions: &[f32], index: u32) -> Key3 {
    let at = index as usize * 3;
    bits_zero_folded([positions[at], positions[at + 1], positions[at + 2]])
}

#[inline]
fn canonical_tri(positions: &[f32], t: [u32; 3]) -> [Key3; 3] {
    let [a, b, c] = t.map(|i| corner_key(positions, i));
    if a < b && a < c {
        [a, b, c]
    } else if b < c {
        [b, c, a]
    } else {
        [c, a, b]
    }
}

#[inline]
fn tri_edges(positions: &[f32], t: [u32; 3]) -> TriEdges {
    let [a, b, c] = t.map(|i| corner_key(positions, i));
    [(a, b), (b, c), (c, a)].map(|(u, v)| if u < v { ((u, v), true) } else { ((v, u), false) })
}

#[inline]
fn has_nonzero_area(positions: &[f32], t: [u32; 3]) -> bool {
    let tri = t.map(|i| {
        let b = i as usize * 3;
        [f64::from(positions[b]), f64::from(positions[b + 1]), f64::from(positions[b + 2])]
    });
    tri.iter().flatten().all(|x| x.is_finite())
        && crate::kernel::retriangulate::projection_axis(&tri).is_some()
}

impl Mesh {
    /// Lookup set of valid restored triangle indices before a compaction or
    /// split pass. Returns `None` when `self.restored_needles` is empty so
    /// ordinary meshes pay zero allocation.
    pub(crate) fn restored_index_set(&self) -> Option<FxHashSet<u32>> {
        if self.restored_needles.is_empty() {
            return None;
        }
        let tri_count = (self.indices.len() / 3) as u32;
        Some(
            self.restored_needles
                .iter()
                .copied()
                .filter(|&t| t < tri_count)
                .collect(),
        )
    }
    /// Shift and append `other_restored` across [`Self::merge`] in
    /// O(`other_restored.len()`) without scanning `self.indices`.
    /// Duplicate removal is deferred to once-per-assembly boundaries via
    /// [`Self::drop_duplicate_restored_needles`].
    #[inline(never)]
    pub(super) fn append_restored_needles(
        &mut self,
        other_restored: &[u32],
        triangle_offset: u32,
        aligned: bool,
    ) {
        if !aligned {
            self.restored_needles.clear();
            return;
        }
        if other_restored.is_empty() {
            return;
        }
        let tri_count = (self.indices.len() / 3) as u32;
        count_work(other_restored.len());
        self.restored_needles.extend(
            other_restored
                .iter()
                .filter_map(|&t| t.checked_add(triangle_offset))
                .filter(|&t| t < tri_count),
        );
    }

    /// Drop any restored needle that duplicates an original (non-restored)
    /// triangle with the exact same corners and cyclic winding. Original
    /// triangles are never removed, and opposite-wound faces are preserved.
    ///
    /// Intended for once-per-assembly boundaries (before hygiene/orientation or
    /// final degenerate cleanup) so repeated `Mesh::merge` calls stay linear.
    #[inline(never)]
    pub(crate) fn drop_duplicate_restored_needles(&mut self) {
        self.drop_duplicate_restored_needles_inner(None);
    }

    /// [`Self::drop_duplicate_restored_needles`], keeping `origin` aligned with
    /// the surviving triangles so `SourceHygiene::apply_by_origin` keeps its
    /// authored/boolean classification after any duplicate is compacted.
    #[inline(never)]
    pub(crate) fn drop_duplicate_restored_needles_with_origin(
        &mut self,
        origin: &mut crate::source_origin::SourceOrigin,
    ) {
        self.drop_duplicate_restored_needles_inner(Some(origin));
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn drop_duplicate_restored_needles_inner(
        &mut self,
        origin: Option<&mut crate::source_origin::SourceOrigin>,
    ) {
        if self.restored_needles.is_empty() {
            return;
        }
        let tri_count = (self.indices.len() / 3) as u32;
        let vertex_count = self.positions.len() / 3;
        let mut is_restored: FxHashSet<u32> = FxHashSet::default();
        let mut restored_corners: FxHashSet<Key3> = FxHashSet::default();
        for &r in &self.restored_needles {
            if r >= tri_count || !is_restored.insert(r) {
                continue;
            }
            count_work(1);
            let base = r as usize * 3;
            let t = [self.indices[base], self.indices[base + 1], self.indices[base + 2]];
            if t.iter().all(|&i| (i as usize) < vertex_count) {
                for i in t {
                    restored_corners.insert(corner_key(&self.positions, i));
                }
            }
        }
        if is_restored.is_empty() {
            self.restored_needles.clear();
            return;
        }
        let mut orig_tris: FxHashSet<[Key3; 3]> = FxHashSet::default();
        for (n, chunk) in self.indices.chunks_exact(3).enumerate() {
            count_work(1);
            let idx = n as u32;
            if is_restored.contains(&idx) {
                continue;
            }
            let t = [chunk[0], chunk[1], chunk[2]];
            if t.iter().all(|&i| (i as usize) < vertex_count)
                && t.iter().all(|&i| restored_corners.contains(&corner_key(&self.positions, i)))
            {
                orig_tris.insert(canonical_tri(&self.positions, t));
            }
        }
        if orig_tris.is_empty() {
            return;
        }
        let mut drop_tris: FxHashSet<u32> = FxHashSet::default();
        for &r in &is_restored {
            let base = r as usize * 3;
            let t = [self.indices[base], self.indices[base + 1], self.indices[base + 2]];
            if t.iter().all(|&i| (i as usize) < vertex_count)
                && orig_tris.contains(&canonical_tri(&self.positions, t))
            {
                drop_tris.insert(r);
            }
        }
        if drop_tris.is_empty() {
            return;
        }
        let prev_len = self.indices.len();
        let mut kept_indices = Vec::with_capacity(prev_len - drop_tris.len() * 3);
        let mut new_restored = Vec::with_capacity(is_restored.len() - drop_tris.len());
        let mut new_tri: u32 = 0;
        for (n, chunk) in self.indices.chunks_exact(3).enumerate() {
            let idx = n as u32;
            if drop_tris.contains(&idx) {
                continue;
            }
            kept_indices.extend_from_slice(chunk);
            if is_restored.contains(&idx) {
                new_restored.push(new_tri);
            }
            new_tri += 1;
        }
        if let Some(origin) = origin {
            origin.remap_dropped_triangles(prev_len, kept_indices.len(), &drop_tris);
        }
        self.plane_tags = None;
        self.indices = kept_indices;
        self.restored_needles = new_restored;
    }

    /// [`Self::drop_degenerate_triangles`], but a candidate whose every edge is
    /// used exactly once each way stays, as long as the triangles beside it do.
    /// Restored needles are also candidates so a post-placement collision or
    /// open seam reverts only restored triangles, never original faces.
    ///
    /// Runs in O(W) linear time in the number of candidate triangles `W` using
    /// an edge-indexed worklist (each candidate is popped at most once, and
    /// edge waiters are notified only when an edge leaves `(1, 1)`).
    #[inline(never)]
    pub(super) fn drop_degenerate_triangles_that_close_nothing(&mut self) {
        let count = self.positions.len() / 3;
        let valid = |t: &[u32; 3]| t.iter().all(|&i| (i as usize) < count);
        let tri_count = self.indices.len() / 3;
        let restored_set: FxHashSet<usize> = self
            .restored_needles
            .iter()
            .map(|&t| t as usize)
            .filter(|&t| t < tri_count)
            .collect();

        // Each candidate: `(tri_idx, precomputed_edges, is_restored, has_nonzero_area)`.
        let mut waiting: Vec<(usize, TriEdges, bool, bool)> = Vec::new();
        for (n, chunk) in self.indices.chunks_exact(3).enumerate() {
            let t = [chunk[0], chunk[1], chunk[2]];
            if valid(&t) && (self.is_degenerate_triangle(t) || restored_set.contains(&n)) {
                waiting.push((
                    n,
                    tri_edges(&self.positions, t),
                    restored_set.contains(&n),
                    has_nonzero_area(&self.positions, t),
                ));
            }
        }
        if waiting.is_empty() {
            // Only invalid indices or a trailing incomplete triangle triggered this pass.
            let kept: Vec<u32> = self
                .indices
                .chunks_exact(3)
                .filter(|c| valid(&[c[0], c[1], c[2]]))
                .flat_map(|c| [c[0], c[1], c[2]])
                .collect();
            self.forget_plane_tags_unless(kept.len() == self.indices.len());
            self.indices = kept;
            self.restored_needles.clear();
            return;
        }

        let mut uses: FxHashMap<EdgeKey, (u32, u32)> = FxHashMap::default();
        let mut edge_waiters: FxHashMap<EdgeKey, Vec<usize>> = FxHashMap::default();
        for (w, &(_, edges, _, _)) in waiting.iter().enumerate() {
            for (edge, _) in edges {
                uses.entry(edge).or_insert((0, 0));
                edge_waiters.entry(edge).or_default().push(w);
            }
        }
        for chunk in self.indices.chunks_exact(3) {
            let t = [chunk[0], chunk[1], chunk[2]];
            if !valid(&t) {
                continue;
            }
            for (edge, along) in tri_edges(&self.positions, t) {
                if let Some((f, r)) = uses.get_mut(&edge) {
                    *if along { f } else { r } += 1;
                }
            }
        }

        let mut alive = vec![true; waiting.len()];
        let mut queue: Vec<usize> = Vec::new();
        if !restored_set.is_empty() {
            peel_worklist(true, &waiting, &mut uses, &mut edge_waiters, &mut alive, &mut queue);
        }
        peel_worklist(false, &waiting, &mut uses, &mut edge_waiters, &mut alive, &mut queue);

        let mut drop_tri = vec![false; tri_count];
        for (w, &(n, _, _, _)) in waiting.iter().enumerate() {
            if !alive[w] {
                drop_tri[n] = true;
            }
        }
        let mut kept = Vec::with_capacity(self.indices.len());
        for (n, chunk) in self.indices.chunks_exact(3).enumerate() {
            let t = [chunk[0], chunk[1], chunk[2]];
            if valid(&t) && !drop_tri[n] {
                kept.extend_from_slice(&t);
            }
        }
        self.forget_plane_tags_unless(kept.len() == self.indices.len());
        self.indices = kept;
        self.restored_needles.clear();
    }
}

/// Edge-indexed Kahn peeling over `waiting`. When `only_restored` is true, only
/// restored-needle candidates are peeled; when false, all remaining candidates
/// are peeled and any edge leaving `(1, 1)` drains its waiter list once.
fn peel_worklist(
    only_restored: bool,
    waiting: &[(usize, TriEdges, bool, bool)],
    uses: &mut FxHashMap<EdgeKey, (u32, u32)>,
    edge_waiters: &mut FxHashMap<EdgeKey, Vec<usize>>,
    alive: &mut [bool],
    queue: &mut Vec<usize>,
) {
    let stays = |w: usize, uses: &FxHashMap<EdgeKey, (u32, u32)>| {
        waiting[w].3 && waiting[w].1.iter().all(|(edge, _)| edge.0 != edge.1 && uses[edge] == (1, 1))
    };
    for w in 0..waiting.len() {
        if alive[w] && (!only_restored || waiting[w].2) && !stays(w, uses) {
            alive[w] = false;
            queue.push(w);
        }
    }
    while let Some(w) = queue.pop() {
        for &(edge, along) in &waiting[w].1 {
            let was_paired = match uses.get_mut(&edge) {
                Some((f, r)) => {
                    let paired = *f == 1 && *r == 1;
                    *if along { f } else { r } -= 1;
                    paired
                }
                None => false,
            };
            // After the initial seed pass, every `alive` candidate sits exclusively
            // on `(1, 1)` edges, so only an edge leaving `(1, 1)` can invalidate a
            // surviving waiter. This keeps both long chains and high-degree fans O(W).
            if !was_paired {
                continue;
            }
            if only_restored {
                if let Some(waiters) = edge_waiters.get(&edge) {
                    for &nb in waiters {
                        if alive[nb] && waiting[nb].2 {
                            alive[nb] = false;
                            queue.push(nb);
                        }
                    }
                }
            } else if let Some(waiters) = edge_waiters.remove(&edge) {
                for nb in waiters {
                    if alive[nb] {
                        alive[nb] = false;
                        queue.push(nb);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "cleanup_peel_tests.rs"]
mod tests;
