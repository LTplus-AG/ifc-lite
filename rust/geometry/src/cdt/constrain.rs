// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Constraint-segment recovery, constrained-Delaunay restoration, and
//! depth-parity domain classification for [`Cdt`].

use std::collections::VecDeque;
use std::sync::atomic::Ordering;

use super::predicates::segments_properly_cross;
use super::{ekey, orient, Cdt, NONE, RECOVERY_EXHAUSTED, RECOVERY_STUCK};

impl Cdt {
    pub(super) fn enforce_constraints_with_progress(
        &mut self,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<bool, crate::terrain_cdt::TerrainCdtError> {
        let mut edges: rustc_hash::FxHashSet<(usize, usize)> = rustc_hash::FxHashSet::default();
        for t in self.tris.iter().filter(|t| t.alive) {
            progress()?;
            for e in 0..3 {
                edges.insert(ekey(t.v[e], t.v[(e + 1) % 3]));
            }
        }
        let segs: Vec<(usize, usize)> = self.constraints.iter().copied().collect();
        for (a, b) in segs {
            progress()?;
            if !self.recover_segment_with_progress(a, b, &mut edges, progress)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Recover a single constraint segment `a-b` by flipping crossing edges in
    /// canonical index order (reordering changes cocircular triangulation pins).
    fn recover_segment_with_progress(
        &mut self,
        a: usize,
        b: usize,
        edges: &mut rustc_hash::FxHashSet<(usize, usize)>,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<bool, crate::terrain_cdt::TerrainCdtError> {
        if edges.contains(&ekey(a, b)) {
            return Ok(true);
        }
        let pa = self.points[a];
        let pb = self.points[b];
        let mut guard = 0usize;
        loop {
            progress()?;
            guard += 1;
            if guard > 100_000 {
                RECOVERY_EXHAUSTED.fetch_add(1, Ordering::Relaxed);
                return Ok(false);
            }
            if edges.contains(&ekey(a, b)) {
                return Ok(true);
            }
            let mut flipped = false;
            'scan: for ti in 0..self.tris.len() {
                if ti % 64 == 0 {
                    progress()?;
                }
                if !self.tris[ti].alive {
                    continue;
                }
                for e in 0..3 {
                    let u = self.tris[ti].v[e];
                    let w = self.tris[ti].v[(e + 1) % 3];
                    if u == a || u == b || w == a || w == b {
                        continue;
                    }
                    if self.cset.contains(&ekey(u, w)) {
                        continue;
                    }
                    if !segments_properly_cross(pa, pb, self.points[u], self.points[w]) {
                        continue;
                    }
                    let opp = self.tris[ti].n[e];
                    if opp == NONE || !self.tris[opp].alive {
                        continue;
                    }
                    let apex = self.tris[ti].v[(e + 2) % 3];
                    let q = self.tris[opp].v.iter().copied().find(|&x| x != u && x != w);
                    let Some(q) = q else { continue };
                    if orient(self.points[u], self.points[apex], self.points[q]) == 0
                        || orient(self.points[w], self.points[apex], self.points[q]) == 0
                    {
                        continue;
                    }
                    let s1 = orient(self.points[apex], self.points[q], self.points[u]);
                    let s2 = orient(self.points[apex], self.points[q], self.points[w]);
                    if s1 == 0 || s2 == 0 || s1 == s2 {
                        continue;
                    }
                    let mut tmp = Vec::new();
                    self.flip(ti, opp, u, w, apex, q, &mut tmp);
                    edges.remove(&ekey(u, w));
                    edges.insert(ekey(apex, q));
                    flipped = true;
                    break 'scan;
                }
            }
            if !flipped {
                if edges.contains(&ekey(a, b)) {
                    return Ok(true);
                }
                RECOVERY_STUCK.fetch_add(1, Ordering::Relaxed);
                return Ok(false);
            }
        }
    }

    /// Does an alive triangle carry undirected edge `a-b`? Test-only.
    #[cfg(test)]
    pub(super) fn edge_exists(&self, a: usize, b: usize) -> bool {
        self.tris
            .iter()
            .any(|t| t.alive && t.edge_of(a, b).is_some())
    }

    /// Restore the Delaunay property everywhere except across constraint edges.
    pub(super) fn restore_constrained_delaunay_with_progress(
        &mut self,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<(), crate::terrain_cdt::TerrainCdtError> {
        let mut stack: Vec<(usize, usize)> = Vec::new();
        for ti in 0..self.tris.len() {
            progress()?;
            if !self.tris[ti].alive {
                continue;
            }
            let v = self.tris[ti].v;
            let n = self.tris[ti].n;
            for e in 0..3 {
                let nb = n[e];
                if nb == NONE || ti <= nb || !self.tris[nb].alive {
                    continue;
                }
                if self.cset.contains(&ekey(v[e], v[(e + 1) % 3])) {
                    continue;
                }
                stack.push((ti, e));
            }
        }
        self.legalize_with_progress(&mut stack, progress)
    }

    /// Mark which triangles are INSIDE the domain (outer ring minus holes) via
    /// deterministic depth-parity BFS from the super-triangle outside.
    pub(super) fn inside_flags(&self) -> Vec<bool> {
        let n = self.tris.len();
        let mut depth: Vec<i32> = vec![-1; n];
        let mut queue: VecDeque<usize> = VecDeque::new();

        for ti in 0..n {
            if !self.tris[ti].alive {
                continue;
            }
            if self.tris[ti].v.iter().any(|&x| x >= self.super_base) && depth[ti] == -1 {
                depth[ti] = 0;
                queue.push_back(ti);
            }
        }

        let bfs = |start_queue: &mut VecDeque<usize>, depth: &mut [i32]| {
            while let Some(ti) = start_queue.pop_front() {
                let d = depth[ti];
                for e in 0..3 {
                    let nb = self.tris[ti].n[e];
                    if nb == NONE || !self.tris[nb].alive || depth[nb] != -1 {
                        continue;
                    }
                    let a = self.tris[ti].v[e];
                    let b = self.tris[ti].v[(e + 1) % 3];
                    let nd = if self.cset.contains(&ekey(a, b)) {
                        d + 1
                    } else {
                        d
                    };
                    depth[nb] = nd;
                    start_queue.push_back(nb);
                }
            }
        };
        bfs(&mut queue, &mut depth);

        for seed in 0..n {
            if self.tris[seed].alive && depth[seed] == -1 {
                depth[seed] = 0;
                let mut q2 = VecDeque::new();
                q2.push_back(seed);
                bfs(&mut q2, &mut depth);
            }
        }

        depth.iter().map(|&d| d > 0 && d % 2 == 1).collect()
    }
}
