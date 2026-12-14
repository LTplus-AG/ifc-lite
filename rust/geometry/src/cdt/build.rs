// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! CDT construction (`build_from*`) and fallback triangle/edge splitting
//! (`split_in_triangle*`, `split_at*`, `split_on_edge*`).

use std::collections::BTreeSet;

use super::enc_grid::EncGrid;
use super::insertion;
use super::predicates::strictly_between;
use super::{ekey, orient, Cdt, Tri, COS_MIN_ANGLE, NONE, P2};

impl Cdt {
    /// Build a CDT from an explicit point list + constraint segment list.
    pub(super) fn build_from(
        points: Vec<P2>,
        segments: &[(usize, usize)],
        steiner_cap: usize,
    ) -> Option<Cdt> {
        let mut calls = 0u32;
        let mut heartbeat = || {
            crate::progress::tick_strided(&mut calls, 0xFFF);
            if calls & 0xFFF == 0 && crate::resource::cancellation_requested() {
                Err(crate::terrain_cdt::TerrainCdtError::WorkLimitExceeded)
            } else {
                Ok(())
            }
        };
        Self::build_from_with_progress_mode(points, segments, steiner_cap, false, &mut heartbeat)
            .ok()
            .flatten()
    }

    pub(super) fn build_from_with_progress(
        points: Vec<P2>,
        segments: &[(usize, usize)],
        steiner_cap: usize,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<Cdt>, crate::terrain_cdt::TerrainCdtError> {
        Self::build_from_with_progress_mode(points, segments, steiner_cap, true, progress)
    }

    pub(super) fn build_from_with_progress_mode(
        mut points: Vec<P2>,
        segments: &[(usize, usize)],
        steiner_cap: usize,
        fail_on_legalization_guard: bool,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<Cdt>, crate::terrain_cdt::TerrainCdtError> {
        let n_input = points.len();
        if n_input < 3 {
            return Ok(None);
        }
        let mut constraints = BTreeSet::new();
        for &(a, b) in segments {
            progress()?;
            if a != b && a < n_input && b < n_input {
                constraints.insert(ekey(a, b));
            }
        }

        // Super-triangle containing every input point with wide clearance.
        let (mut minx, mut miny, mut maxx, mut maxy) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for p in &points {
            progress()?;
            if !p[0].is_finite() || !p[1].is_finite() {
                return Ok(None);
            }
            minx = minx.min(p[0]);
            miny = miny.min(p[1]);
            maxx = maxx.max(p[0]);
            maxy = maxy.max(p[1]);
        }
        let span = (maxx - minx).max(maxy - miny);
        if !(span > 0.0) || !span.is_finite() {
            return Ok(None);
        }
        let cx = (minx + maxx) * 0.5;
        let cy = (miny + maxy) * 0.5;
        let big = span * 32.0;
        // Reserve the Steiner budget below the super vertices so super ids stay constant.
        points.resize(n_input + steiner_cap, [0.0, 0.0]);
        let super_base = points.len();
        points.push([cx - big, cy - big]);
        points.push([cx + big, cy - big]);
        points.push([cx, cy + big]);

        let mut cdt = Cdt {
            points,
            tris: Vec::new(),
            cset: constraints.iter().copied().collect(),
            constraints,
            super_base,
            n_real: n_input,
            last_loc: 0,
            enc: EncGrid::default(),
            inside: Vec::new(),
            skinny: BTreeSet::new(),
            track: false,
            cos_min_angle: COS_MIN_ANGLE,
            failed: false,
            fail_on_legalization_guard,
            scratch: insertion::InsertScratch::default(),
        };
        cdt.tris.push(Tri {
            v: [super_base, super_base + 1, super_base + 2],
            n: [NONE; 3],
            alive: true,
        });
        cdt.inside.push(false);

        // Incremental Delaunay insertion in canonical index order.
        for vi in 0..n_input {
            progress()?;
            cdt.insert_point_with_progress(vi, progress)?;
        }
        if cdt.failed {
            return Ok(None);
        }
        if !cdt.enforce_constraints_with_progress(progress)? {
            return Ok(None);
        }
        cdt.restore_constrained_delaunay_with_progress(progress)?;
        Ok(Some(cdt))
    }

    /// Split a triangle that strictly contains `vi` (or has `vi` on an edge)
    /// into up to three children and legalize. Fallback for the no-bad-tri case.
    pub(super) fn split_in_triangle_with_progress(
        &mut self,
        t: usize,
        vi: usize,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<(), crate::terrain_cdt::TerrainCdtError> {
        if !self.tris[t].alive {
            return Ok(());
        }
        let region = self.inside.get(t).copied().unwrap_or(false);
        let v = self.tris[t].v;
        let n = self.tris[t].n;
        let degenerate: [bool; 3] = std::array::from_fn(|e| {
            orient(
                self.points[v[e]],
                self.points[v[(e + 1) % 3]],
                self.points[vi],
            ) == 0
        });
        if degenerate.iter().filter(|&&d| d).count() >= 2 {
            // `vi` coincides with a vertex of `t`: leave `t` alone and skip the duplicate.
            return Ok(());
        }
        self.tris[t].alive = false;
        let mut owner: [(usize, usize, usize); 3] = [(NONE, 0, 0); 3];
        let mut owner_len = 0usize;
        let first_child = self.tris.len();
        for e in 0..3 {
            progress()?;
            let a = v[e];
            let b = v[(e + 1) % 3];
            if degenerate[e] {
                continue;
            }
            let ti = self.tris.len();
            self.tris.push(Tri {
                v: [a, b, vi],
                n: [n[e], NONE, NONE],
                alive: true,
            });
            self.inside.push(region);
            if n[e] != NONE {
                if let Some(oe) = self.tris[n[e]].edge_of(a, b) {
                    self.tris[n[e]].n[oe] = ti;
                }
            }
            for (other, edge) in [(b, 1usize), (a, 2usize)] {
                if let Some(&(_, ot, oe)) = owner[..owner_len].iter().find(|&&(k, _, _)| k == other)
                {
                    self.tris[ti].n[edge] = ot;
                    self.tris[ot].n[oe] = ti;
                } else if owner_len < 3 {
                    owner[owner_len] = (other, ti, edge);
                    owner_len += 1;
                }
            }
        }
        // Children are appended consecutively. Freeze the range before legalization.
        let children = first_child..self.tris.len();
        let mut stack: Vec<_> = children.clone().map(|c| (c, 0)).collect();
        self.legalize_with_progress(&mut stack, progress)?;
        for c in children {
            progress()?;
            self.track_tri(c);
        }
        Ok(())
    }

    /// Insertion fallback for an empty Bowyer–Watson cavity.
    #[cfg(test)]
    pub(super) fn split_at(&mut self, start: usize, vi: usize) {
        let _ = self.split_at_with_progress(start, vi, &mut || Ok(()));
    }

    pub(super) fn split_at_with_progress(
        &mut self,
        start: usize,
        vi: usize,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<(), crate::terrain_cdt::TerrainCdtError> {
        if !self.tris[start].alive {
            return Ok(());
        }
        let v = self.tris[start].v;
        let p = self.points[vi];
        for e in 0..3 {
            progress()?;
            let a = self.points[v[e]];
            let b = self.points[v[(e + 1) % 3]];
            if orient(a, b, p) == 0 && strictly_between(a, b, p) {
                return self.split_on_edge_with_progress(start, e, vi, progress);
            }
        }
        self.split_in_triangle_with_progress(start, vi, progress)
    }

    /// Split triangle `t` around `vi`, which lies strictly on `t`'s local edge `e`,
    /// together with its neighbour across that edge in lockstep.
    pub(super) fn split_on_edge_with_progress(
        &mut self,
        t: usize,
        e: usize,
        vi: usize,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<(), crate::terrain_cdt::TerrainCdtError> {
        let v = self.tris[t].v;
        let n = self.tris[t].n;
        let a = v[e];
        let b = v[(e + 1) % 3];
        let c = v[(e + 2) % 3];
        let nb = n[e];
        let n_bc = n[(e + 1) % 3];
        let n_ca = n[(e + 2) % 3];
        let region_t = self.inside.get(t).copied().unwrap_or(false);

        if self.constraints.remove(&ekey(a, b)) {
            self.constraints.insert(ekey(a, vi));
            self.constraints.insert(ekey(vi, b));
            self.cset.remove(&ekey(a, b));
            self.cset.insert(ekey(a, vi));
            self.cset.insert(ekey(vi, b));
            self.enc = EncGrid::default();
        }

        self.tris[t].alive = false;

        if nb == NONE {
            let t1 = self.tris.len(); // (vi, b, c)
            let t2 = t1 + 1; //          (a, vi, c)
            self.tris.push(Tri {
                v: [vi, b, c],
                n: [NONE, n_bc, t2],
                alive: true,
            });
            self.tris.push(Tri {
                v: [a, vi, c],
                n: [NONE, t1, n_ca],
                alive: true,
            });
            self.inside.push(region_t);
            self.inside.push(region_t);
            for (ext, x, y, child) in [(n_bc, b, c, t1), (n_ca, c, a, t2)] {
                if ext != NONE {
                    if let Some(oe) = self.tris[ext].edge_of(x, y) {
                        self.tris[ext].n[oe] = child;
                    }
                }
            }
            let mut stack: Vec<(usize, usize)> = vec![(t1, 1), (t2, 2)];
            self.legalize_with_progress(&mut stack, progress)?;
            self.track_tri(t1);
            self.track_tri(t2);
            return Ok(());
        }

        let region_nb = self.inside.get(nb).copied().unwrap_or(false);
        let Some(d) = self.tris[nb].v.iter().copied().find(|&x| x != a && x != b) else {
            self.failed = true;
            return Ok(());
        };
        let outer_of = |s: &Self, t: usize, x: usize, y: usize| -> usize {
            s.tris[t]
                .edge_of(x, y)
                .map(|oe| s.tris[t].n[oe])
                .unwrap_or(NONE)
        };
        let n_ad = outer_of(self, nb, a, d);
        let n_db = outer_of(self, nb, d, b);
        self.tris[nb].alive = false;

        let t1 = self.tris.len(); // (vi, b, c) — t's side
        let t2 = t1 + 1; //          (a, vi, c) — t's side
        let t3 = t1 + 2; //          (b, vi, d) — neighbour's side
        let t4 = t1 + 3; //          (vi, a, d) — neighbour's side
        self.tris.push(Tri {
            v: [vi, b, c],
            n: [t3, n_bc, t2],
            alive: true,
        });
        self.tris.push(Tri {
            v: [a, vi, c],
            n: [t4, t1, n_ca],
            alive: true,
        });
        self.tris.push(Tri {
            v: [b, vi, d],
            n: [t1, t4, n_db],
            alive: true,
        });
        self.tris.push(Tri {
            v: [vi, a, d],
            n: [t2, n_ad, t3],
            alive: true,
        });
        self.inside.push(region_t);
        self.inside.push(region_t);
        self.inside.push(region_nb);
        self.inside.push(region_nb);

        for (ext, x, y, child) in [
            (n_bc, b, c, t1),
            (n_ca, c, a, t2),
            (n_db, d, b, t3),
            (n_ad, a, d, t4),
        ] {
            if ext != NONE {
                if let Some(oe) = self.tris[ext].edge_of(x, y) {
                    self.tris[ext].n[oe] = child;
                }
            }
        }

        let mut stack: Vec<(usize, usize)> = vec![(t1, 1), (t2, 2), (t3, 2), (t4, 1)];
        self.legalize_with_progress(&mut stack, progress)?;
        for ti in [t1, t2, t3, t4] {
            progress()?;
            self.track_tri(ti);
        }
        Ok(())
    }
}
