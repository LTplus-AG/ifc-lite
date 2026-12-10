// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Lawson legalization, diagonal flipping, and deterministic point location.

use super::{ekey, in_circle_sign, orient, Cdt, Tri, NONE, P2};

impl Cdt {
    /// Lawson legalization. Each `(ti, e)` names an edge of a just-built
    /// triangle to test for the Delaunay (empty-circumcircle) condition.
    /// Constraint edges are skipped. Diagonal flips never touch constraints.
    pub(super) fn legalize_with_progress(
        &mut self,
        stack: &mut Vec<(usize, usize)>,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<(), crate::terrain_cdt::TerrainCdtError> {
        let mut guard = 0usize;
        while let Some((ti, e)) = stack.pop() {
            guard += 1;
            progress()?;
            if guard > 4_000_000 {
                if self.fail_on_legalization_guard {
                    return Err(crate::terrain_cdt::TerrainCdtError::WorkLimitExceeded);
                }
                break;
            }
            if !self.tris[ti].alive {
                continue;
            }
            let a = self.tris[ti].v[e];
            let b = self.tris[ti].v[(e + 1) % 3];
            let apex = self.tris[ti].v[(e + 2) % 3];
            if self.cset.contains(&ekey(a, b)) {
                continue;
            }
            let opp = self.tris[ti].n[e];
            if opp == NONE || !self.tris[opp].alive {
                continue;
            }
            let ov = self.tris[opp].v;
            let q = ov.iter().copied().find(|&x| x != a && x != b);
            let Some(q) = q else { continue };
            let tv = self.tris[ti].v;
            if in_circle_sign(
                self.points[tv[0]],
                self.points[tv[1]],
                self.points[tv[2]],
                self.points[q],
            ) <= 0
            {
                continue;
            }
            // Convexity guard: a and b must lie strictly on opposite sides of apex-q.
            let sa = orient(self.points[apex], self.points[q], self.points[a]);
            let sb = orient(self.points[apex], self.points[q], self.points[b]);
            if sa == 0 || sb == 0 || sa == sb {
                continue;
            }
            self.flip(ti, opp, a, b, apex, q, stack);
        }
        Ok(())
    }

    /// Flip shared edge `a-b` of triangles `ti=(…apex…)` / `opp=(…q…)` to the
    /// diagonal `apex-q`. Rebuilds both triangles CCW and re-links adjacency,
    /// then queues the four outer edges for re-legalization.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn flip(
        &mut self,
        ti: usize,
        opp: usize,
        a: usize,
        b: usize,
        apex: usize,
        q: usize,
        stack: &mut Vec<(usize, usize)>,
    ) {
        let outer = |s: &Self, t: usize, x: usize, y: usize| -> usize {
            s.tris[t]
                .edge_of(x, y)
                .map(|e| s.tris[t].n[e])
                .unwrap_or(NONE)
        };
        let n_apex_a = outer(self, ti, apex, a);
        let n_apex_b = outer(self, ti, apex, b);
        let n_q_a = outer(self, opp, q, a);
        let n_q_b = outer(self, opp, q, b);

        let mk = |s: &Self, x: usize, y: usize, z: usize| -> [usize; 3] {
            if orient(s.points[x], s.points[y], s.points[z]) >= 0 {
                [x, y, z]
            } else {
                [x, z, y]
            }
        };
        let t0 = mk(self, apex, q, a);
        let t1 = mk(self, apex, q, b);
        self.tris[ti] = Tri {
            v: t0,
            n: [NONE; 3],
            alive: true,
        };
        self.tris[opp] = Tri {
            v: t1,
            n: [NONE; 3],
            alive: true,
        };

        let set_nb = |s: &mut Self, t: usize, x: usize, y: usize, val: usize| {
            if let Some(e) = s.tris[t].edge_of(x, y) {
                s.tris[t].n[e] = val;
            }
        };
        set_nb(self, ti, apex, q, opp);
        set_nb(self, opp, apex, q, ti);
        set_nb(self, ti, apex, a, n_apex_a);
        set_nb(self, ti, q, a, n_q_a);
        set_nb(self, opp, apex, b, n_apex_b);
        set_nb(self, opp, q, b, n_q_b);
        if n_apex_a != NONE {
            if let Some(e) = self.tris[n_apex_a].edge_of(apex, a) {
                self.tris[n_apex_a].n[e] = ti;
            }
        }
        if n_q_a != NONE {
            if let Some(e) = self.tris[n_q_a].edge_of(q, a) {
                self.tris[n_q_a].n[e] = ti;
            }
        }
        if n_apex_b != NONE {
            if let Some(e) = self.tris[n_apex_b].edge_of(apex, b) {
                self.tris[n_apex_b].n[e] = opp;
            }
        }
        if n_q_b != NONE {
            if let Some(e) = self.tris[n_q_b].edge_of(q, b) {
                self.tris[n_q_b].n[e] = opp;
            }
        }

        for (t, x, y) in [(ti, apex, a), (ti, q, a), (opp, apex, b), (opp, q, b)] {
            if let Some(e) = self.tris[t].edge_of(x, y) {
                stack.push((t, e));
            }
        }
        self.track_tri(ti);
        self.track_tri(opp);
    }

    /// Locate an alive triangle whose closed region contains `p` (ascending-index scan).
    pub(super) fn locate(&self, p: P2) -> Option<usize> {
        self.locate_with_progress(p, &mut || Ok(())).ok().flatten()
    }

    pub(super) fn locate_with_progress(
        &self,
        p: P2,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<usize>, crate::terrain_cdt::TerrainCdtError> {
        let mut on_edge = None;
        for ti in 0..self.tris.len() {
            progress()?;
            if !self.tris[ti].alive {
                continue;
            }
            let v = self.tris[ti].v;
            let o0 = orient(self.points[v[0]], self.points[v[1]], p);
            let o1 = orient(self.points[v[1]], self.points[v[2]], p);
            let o2 = orient(self.points[v[2]], self.points[v[0]], p);
            if o0 >= 0 && o1 >= 0 && o2 >= 0 {
                if o0 > 0 && o1 > 0 && o2 > 0 {
                    return Ok(Some(ti));
                }
                on_edge.get_or_insert(ti);
            }
        }
        Ok(on_edge)
    }

    /// Deterministic straight-line walk from alive triangle `start`, falling back to `locate`.
    pub(super) fn locate_from(&self, start: usize, p: P2) -> Option<usize> {
        if !self.tris.get(start).is_some_and(|t| t.alive) {
            return self.locate(p);
        }
        let mut cur = start;
        let cap = self.tris.len() * 2 + 16;
        for _ in 0..cap {
            let v = self.tris[cur].v;
            let mut moved = false;
            for e in 0..3 {
                let a = self.points[v[e]];
                let b = self.points[v[(e + 1) % 3]];
                if orient(a, b, p) < 0 {
                    let nb = self.tris[cur].n[e];
                    if nb == NONE || !self.tris[nb].alive {
                        return self.locate(p);
                    }
                    cur = nb;
                    moved = true;
                    break;
                }
            }
            if !moved {
                return Some(cur);
            }
        }
        self.locate(p)
    }

    /// Strict-containment walk-locate (returns `None` on boundary/miss so callers
    /// fall back to canonical lowest-index `locate`).
    pub(super) fn walk_strict_with_progress(
        &self,
        start: usize,
        p: P2,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<usize>, crate::terrain_cdt::TerrainCdtError> {
        if !self.tris.get(start).is_some_and(|t| t.alive) {
            return Ok(None);
        }
        let mut cur = start;
        let cap = self.tris.len().min(4096) + 16;
        for _ in 0..cap {
            progress()?;
            let v = self.tris[cur].v;
            let o0 = orient(self.points[v[0]], self.points[v[1]], p);
            let o1 = orient(self.points[v[1]], self.points[v[2]], p);
            let o2 = orient(self.points[v[2]], self.points[v[0]], p);
            if o0 > 0 && o1 > 0 && o2 > 0 {
                return Ok(Some(cur));
            }
            let e = if o0 < 0 {
                0
            } else if o1 < 0 {
                1
            } else if o2 < 0 {
                2
            } else {
                return Ok(None);
            };
            let nb = self.tris[cur].n[e];
            if nb == NONE || !self.tris[nb].alive {
                return Ok(None);
            }
            cur = nb;
        }
        Ok(None)
    }
}
