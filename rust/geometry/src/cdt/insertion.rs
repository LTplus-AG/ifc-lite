/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Progress-aware incremental point insertion for untrusted PSLGs.

use super::{ekey, in_circle_sign, orient, Cdt, NONE};
use super::predicates::strictly_between;
use crate::terrain_cdt::TerrainCdtError;
use rustc_hash::FxHashMap;
use std::collections::VecDeque;

/// Reusable scratch buffers for `Cdt::insert_point_at_with_progress`.
/// Generation-stamped `Vec<u32>` replaces per-point `BTreeSet`s, and a reused
/// `FxHashMap` (lookup-only, never iterated) replaces per-point `BTreeMap`s.
#[derive(Default)]
pub(super) struct InsertScratch {
    bad: Vec<usize>,
    queue: VecDeque<usize>,
    boundary: Vec<(usize, usize, usize)>,
    new_tris: Vec<usize>,
    stack: Vec<(usize, usize)>,
    owner: FxHashMap<(usize, usize), (usize, usize)>,
    vis_gen: Vec<u32>,
    bad_gen: Vec<u32>,
    epoch: u32,
}

impl InsertScratch {
    fn next_epoch(&mut self, n_tris: usize) -> u32 {
        self.epoch = self.epoch.wrapping_add(1);
        if self.epoch == 0 {
            self.vis_gen.fill(0);
            self.bad_gen.fill(0);
            self.epoch = 1;
        }
        if self.vis_gen.len() < n_tris {
            self.vis_gen.resize(n_tris, 0);
            self.bad_gen.resize(n_tris, 0);
        }
        self.bad.clear();
        self.queue.clear();
        self.boundary.clear();
        self.new_tris.clear();
        self.stack.clear();
        self.owner.clear();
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

    fn insert_point_at_inner(
        &mut self,
        vi: usize,
        start: usize,
        p: [f64; 2],
        region: bool,
        sc: &mut InsertScratch,
        progress: &mut dyn FnMut() -> Result<(), TerrainCdtError>,
    ) -> Result<(), TerrainCdtError> {
        let epoch = sc.next_epoch(self.tris.len());
        sc.queue.push_back(start);
        sc.vis_gen[start] = epoch;
        while let Some(ti) = sc.queue.pop_front() {
            progress()?;
            if !self.tris[ti].alive {
                continue;
            }
            let v = self.tris[ti].v;
            if in_circle_sign(self.points[v[0]], self.points[v[1]], self.points[v[2]], p) <= 0 {
                continue;
            }
            sc.bad.push(ti);
            sc.bad_gen[ti] = epoch;
            for e in 0..3 {
                let a = v[e];
                let b = v[(e + 1) % 3];
                if self.cset.contains(&ekey(a, b)) {
                    continue;
                }
                let nb = self.tris[ti].n[e];
                if nb != NONE && sc.vis_gen[nb] != epoch {
                    sc.vis_gen[nb] = epoch;
                    sc.queue.push_back(nb);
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
                if nb == NONE || sc.bad_gen[nb] != epoch {
                    sc.boundary.push((v[e], v[(e + 1) % 3], nb));
                }
            }
        }
        // Charge sorting before its non-interruptible standard-library call.
        for _ in 0..sc.boundary.len().saturating_mul(sc.boundary.len().ilog2() as usize + 1) {
            progress()?;
        }
        sc.boundary.sort_unstable();

        if let Some(&(a, b, _)) = sc.boundary.iter().find(|&&(a, b, _)| orient(self.points[a], self.points[b], p) == 0) {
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
        for &(a, b, outside) in &sc.boundary {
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
            self.link_internal(&mut sc.owner, ekey(b, vi), ti, 1);
            self.link_internal(&mut sc.owner, ekey(vi, a), ti, 2);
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
