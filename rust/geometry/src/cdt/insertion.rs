/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Progress-aware incremental point insertion for untrusted PSLGs.

use super::{ekey, in_circle_sign, orient, Cdt, NONE};
use super::predicates::strictly_between;
use crate::terrain_cdt::TerrainCdtError;

/// Reusable scratch buffers for `Cdt::insert_point_at_with_progress`.
/// Generation-stamped flat `Vec`s replace per-point `BTreeSet`/`BTreeMap`
/// allocations while keeping O(1) worst-case cavity spoke pairing.
#[derive(Default)]
pub(super) struct InsertScratch {
    bad: Vec<usize>,
    queue: Vec<usize>,
    /// Sorted by start, end and outside triangle, with NONE last.
    boundary: Vec<Spoke>,
    new_tris: Vec<usize>,
    stack: Vec<(usize, usize)>,
    /// Even `epoch` = visited in this call, `epoch + 1` = in bad cavity.
    tri_gen: Vec<u32>,
    owner_gen: Vec<u32>,
    /// Packed `(tri_idx << 2) | edge_idx` for cavity spoke pairing.
    owner_te: Vec<usize>,
    epoch: u32,
}

// Three 32-bit indices fit in u128. Wider targets keep the tuple so that
// even an outside triangle at u32::MAX stays distinct from usize::MAX (NONE).
#[cfg(target_pointer_width = "32")]
type Spoke = u128;
#[cfg(not(target_pointer_width = "32"))]
type Spoke = (usize, usize, usize);

#[cfg(target_pointer_width = "32")]
fn pack_spoke(a: usize, b: usize, outside: usize) -> Spoke {
    (a as u128) << 64 | (b as u128) << 32 | outside as u128
}

#[cfg(target_pointer_width = "32")]
fn unpack_spoke(&spoke: &Spoke) -> (usize, usize, usize) {
    ((spoke >> 64) as usize, (spoke >> 32) as usize, spoke as usize)
}

#[cfg(not(target_pointer_width = "32"))]
fn pack_spoke(a: usize, b: usize, outside: usize) -> Spoke {
    (a, b, outside)
}

#[cfg(not(target_pointer_width = "32"))]
fn unpack_spoke(&spoke: &Spoke) -> (usize, usize, usize) {
    spoke
}

impl InsertScratch {
    fn next_epoch(&mut self, n_tris: usize, n_pts: usize) -> u32 {
        self.epoch = self.epoch.wrapping_add(2);
        if self.epoch == 0 {
            self.tri_gen.fill(0);
            self.owner_gen.fill(0);
            self.epoch = 2;
        }
        if self.tri_gen.len() < n_tris {
            self.tri_gen.resize(n_tris, 0);
        }
        if self.owner_gen.len() < n_pts {
            self.owner_gen.resize(n_pts, 0);
            self.owner_te.resize(n_pts, 0);
        }
        self.bad.clear();
        self.queue.clear();
        self.boundary.clear();
        self.new_tris.clear();
        self.stack.clear();
        self.epoch
    }
}

impl Cdt {
    /// Insertion reaches walk location, the exact-predicate cavity walk, and
    /// Lawson legalization; every potentially unbounded walk shares the
    /// caller's work/cancellation budget.
    pub(super) fn insert_point_with_progress(
        &mut self,
        vi: usize,
        progress: &mut dyn FnMut() -> Result<(), TerrainCdtError>,
    ) -> Result<(), TerrainCdtError> {
        let p = self.points[vi];
        let start = match self.walk_strict_with_progress(self.last_loc, p, progress)? {
            Some(t) => t,
            None => match self.locate_with_progress(p, progress)? {
                Some(t) => t,
                None => return Ok(()),
            },
        };
        self.insert_point_at_with_progress(vi, start, progress)
    }

    /// Insert with the containing triangle already located. The incremental
    /// refinement entry skips the O(T) `locate` scan by passing its walk seed.
    pub(super) fn insert_point_at_with_progress(
        &mut self,
        vi: usize,
        start: usize,
        progress: &mut dyn FnMut() -> Result<(), TerrainCdtError>,
    ) -> Result<(), TerrainCdtError> {
        if self.failed {
            return Ok(());
        }
        let p = self.points[vi];
        let region = self.inside.get(start).copied().unwrap_or(false);

        let mut sc = std::mem::take(&mut self.scratch);
        let res = self.insert_point_at_inner(vi, start, p, region, &mut sc, progress);
        self.scratch = sc;
        res
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn insert_point_at_inner(
        &mut self,
        vi: usize,
        start: usize,
        p: [f64; 2],
        region: bool,
        sc: &mut InsertScratch,
        progress: &mut dyn FnMut() -> Result<(), TerrainCdtError>,
    ) -> Result<(), TerrainCdtError> {
        let epoch = sc.next_epoch(self.tris.len(), self.points.len());
        let bad_mark = epoch + 1;
        sc.queue.push(start);
        sc.tri_gen[start] = epoch;
        let mut q_head = 0;
        while q_head < sc.queue.len() {
            let ti = sc.queue[q_head];
            q_head += 1;
            progress()?;
            if !self.tris[ti].alive {
                continue;
            }
            let v = self.tris[ti].v;
            if in_circle_sign(self.points[v[0]], self.points[v[1]], self.points[v[2]], p) <= 0 {
                continue;
            }
            sc.bad.push(ti);
            sc.tri_gen[ti] = bad_mark;
            for e in 0..3 {
                let a = v[e];
                let b = v[(e + 1) % 3];
                if self.cset.contains(&ekey(a, b)) {
                    continue;
                }
                let nb = self.tris[ti].n[e];
                if nb != NONE && sc.tri_gen[nb] < epoch {
                    sc.tri_gen[nb] = epoch;
                    sc.queue.push(nb);
                }
            }
        }
        if sc.bad.is_empty() {
            self.split_at_with_progress(start, vi, progress)?;
            self.last_loc = self.tris.len() - 1;
            return Ok(());
        }

        for &ti in &sc.bad {
            progress()?;
            let v = self.tris[ti].v;
            for e in 0..3 {
                progress()?;
                let nb = self.tris[ti].n[e];
                if nb == NONE || sc.tri_gen[nb] != bad_mark {
                    sc.boundary.push(pack_spoke(v[e], v[(e + 1) % 3], nb));
                }
            }
        }
        // Charge sorting before its non-interruptible standard-library call.
        for _ in 0..sc.boundary.len().saturating_mul(sc.boundary.len().ilog2() as usize + 1) {
            progress()?;
        }
        sc.boundary.sort_unstable();

        if let Some((a, b, _)) = sc.boundary.iter().map(unpack_spoke).find(|&(a, b, _)| orient(self.points[a], self.points[b], p) == 0) {
            if strictly_between(self.points[a], self.points[b], p) {
                let mut on = None;
                for &ti in &sc.bad {
                    progress()?;
                    if let Some(e) = self.tris[ti].edge_of(a, b) {
                        on = Some((ti, e));
                        break;
                    }
                }
                if let Some((ti, e)) = on {
                    self.split_on_edge_with_progress(ti, e, vi, progress)?;
                    self.last_loc = self.tris.len() - 1;
                }
            }
            return Ok(());
        }

        for &ti in &sc.bad {
            progress()?;
            self.tris[ti].alive = false;
        }
        for (a, b, outside) in sc.boundary.iter().map(unpack_spoke) {
            progress()?;
            let ti = self.tris.len();
            self.tris.push(super::Tri { v: [a, b, vi], n: [NONE; 3], alive: true });
            self.inside.push(region);
            sc.new_tris.push(ti);
            self.tris[ti].n[0] = outside;
            if outside != NONE {
                if let Some(e) = self.tris[outside].edge_of(a, b) {
                    self.tris[outside].n[e] = ti;
                }
            }
            for (other, edge) in [(b, 1usize), (a, 2usize)] {
                if sc.owner_gen[other] == epoch {
                    let packed = sc.owner_te[other];
                    let (ot, oe) = (packed >> 2, packed & 3);
                    self.tris[ti].n[edge] = ot;
                    self.tris[ot].n[oe] = ti;
                } else {
                    sc.owner_gen[other] = epoch;
                    sc.owner_te[other] = (ti << 2) | edge;
                }
            }
        }
        sc.stack.extend(sc.new_tris.iter().map(|&t| (t, 0usize)));
        self.legalize_with_progress(&mut sc.stack, progress)?;
        for &t in &sc.new_tris {
            progress()?;
            self.track_tri(t);
        }
        self.last_loc = self.tris.len() - 1;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{pack_spoke, unpack_spoke, NONE};

    #[test]
    fn packed_spokes_round_trip_and_sort_as_their_tuples() {
        // #13918. Include indices that used to collide with the adjacent field or NONE.
        #[cfg(target_pointer_width = "64")]
        let ids = [0, 1, 70_000, u32::MAX as usize - 1, u32::MAX as usize, 1 << 32, usize::MAX - 1];
        #[cfg(not(target_pointer_width = "64"))]
        let ids = [0, 1, 70_000, u32::MAX as usize - 1];
        let mut spokes = Vec::new();
        for a in ids.into_iter().rev() {
            for b in ids {
                spokes.extend(ids.into_iter().chain([NONE]).map(|outside| (a, b, outside)));
            }
        }
        let mut packed: Vec<_> = spokes.iter().map(|&(a, b, outside)| pack_spoke(a, b, outside)).collect();
        packed.sort_unstable();
        spokes.sort_unstable();
        assert_eq!(packed.iter().map(unpack_spoke).collect::<Vec<_>>(), spokes);
    }
}
