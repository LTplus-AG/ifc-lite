// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic Constrained Delaunay Triangulation (CDT) with bounded
//! interior-only Ruppert/Chew min-angle refinement.
//!
//! Cohesive submodules under `src/cdt/`:
//! - `build` — super-triangle setup, incremental construction, triangle/edge split fallbacks
//! - `insertion` — Bowyer-Watson cavity search & re-fanning
//! - `enc_grid` / `incircle` / `predicates` — encroachment broad-phase & exact predicates

mod build;
mod enc_grid;
mod incircle;
mod insertion;
mod predicates;

static RECOVERY_STUCK: AtomicU64 = AtomicU64::new(0);
static RECOVERY_EXHAUSTED: AtomicU64 = AtomicU64::new(0);

/// Read + reset `(stuck, exhausted)`: constraint segments
/// [`Cdt::recover_segment_with_progress`] gave up on since the last call.
pub fn take_cdt_recovery_fallbacks() -> (u64, u64) {
    (
        RECOVERY_STUCK.swap(0, Ordering::Relaxed),
        RECOVERY_EXHAUSTED.swap(0, Ordering::Relaxed),
    )
}

use crate::Point2;
use enc_grid::EncGrid;
use predicates::{dist2, rings_to_pslg, segments_properly_cross};
#[cfg(test)]
use std::collections::BTreeMap;
use std::collections::{BTreeSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};

/// Target minimum angle for refinement, expressed as compile-time `cos(22°)` so
/// no platform-variant transcendental enters the decision path.
const COS_MIN_ANGLE: f64 = 0.927_183_854_566_787_4;

/// Secondary trigger: maximum acceptable edge-length aspect (longest/shortest).
const MAX_ASPECT: f64 = 7.0;

/// Absolute iteration cap on the refinement loop (independent of the budget).
const MAX_REFINE_ITERS: usize = 20_000;

/// Work budget for building the CDT of [`triangulate_refined`], in progress
/// steps (linear in the input; prevents O(segments * 100k * T) stalls, #7787).
fn build_work_budget(points: usize) -> u64 {
    (1u64 << 22).saturating_add((points as u64).saturating_mul(2048))
}

/// [`Cdt::build_from`] under [`build_work_budget`].
fn build_within_budget(
    points: Vec<P2>,
    segments: &[(usize, usize)],
    steiner_cap: usize,
) -> Option<Cdt> {
    let budget = build_work_budget(points.len());
    build_with_budget(points, segments, steiner_cap, budget)
}

fn build_with_budget(
    points: Vec<P2>,
    segments: &[(usize, usize)],
    steiner_cap: usize,
    budget: u64,
) -> Option<Cdt> {
    let (mut calls, mut spent) = (0u32, 0u64);
    let mut step = || {
        crate::progress::tick_strided(&mut calls, 0xFFF);
        spent += 1;
        if spent > budget || (calls & 0xFFF == 0 && crate::resource::cancellation_requested()) {
            return Err(crate::terrain_cdt::TerrainCdtError::WorkLimitExceeded);
        }
        Ok(())
    };
    Cdt::build_from_with_progress_mode(points, segments, steiner_cap, false, &mut step)
        .ok()
        .flatten()
}

type P2 = [f64; 2];
const NONE: usize = usize::MAX;

#[inline]
fn p2(p: &Point2<f64>) -> P2 {
    [p.x, p.y]
}

/// Exact orientation sign of `(a, b, c)`: `+1` CCW, `-1` CW, `0` collinear.
use crate::math::geom2d::orientation as orient;

/// Exact in-circle sign: `> 0` when `d` is strictly inside the circumcircle of
/// the CCW triangle `(a, b, c)`.
#[inline]
fn in_circle_sign(a: P2, b: P2, c: P2, d: P2) -> i32 {
    let v = incircle::incircle(a, b, c, d);
    if v > 0.0 {
        1
    } else if v < 0.0 {
        -1
    } else {
        0
    }
}

/// Canonical undirected-edge key (sorted vertex indices).
#[inline]
fn ekey(a: usize, b: usize) -> (usize, usize) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

/// Triangle: CCW vertex triple + neighbour across each *edge*.
#[derive(Clone, Copy)]
struct Tri {
    v: [usize; 3],
    n: [usize; 3],
    alive: bool,
}

impl Tri {
    /// Local edge index (0,1,2) whose endpoints are `{a,b}`, or `None`.
    #[inline]
    fn edge_of(&self, a: usize, b: usize) -> Option<usize> {
        for e in 0..3 {
            let x = self.v[e];
            let y = self.v[(e + 1) % 3];
            if (x == a && y == b) || (x == b && y == a) {
                return Some(e);
            }
        }
        None
    }
}

struct Cdt {
    points: Vec<P2>,
    tris: Vec<Tri>,
    /// Constraint segments (canonical edge keys), Ord-keyed for deterministic recovery.
    constraints: BTreeSet<(usize, usize)>,
    /// Membership-only hash mirror of `constraints`.
    cset: rustc_hash::FxHashSet<(usize, usize)>,
    /// Index of the first super-triangle vertex (fixed at build time).
    super_base: usize,
    /// Count of real points in use (input + Steiner emitted so far).
    n_real: usize,
    /// Walk-locate hint: a triangle incident to the last inserted point.
    last_loc: usize,
    /// Broad-phase for encroachment tests during refinement.
    enc: EncGrid,
    /// Per-triangle inside-domain flag, maintained during no-split refinement.
    inside: Vec<bool>,
    /// Ordered worklist of skinny-candidate triangle indices.
    skinny: BTreeSet<usize>,
    /// Incremental-refinement tracking hooks enabled.
    track: bool,
    /// Quality target used by the tracking hooks.
    cos_min_angle: f64,
    /// Topology-invariant failure flag (degrades to caller ear-clipping).
    failed: bool,
    /// Whether hitting the legalization guard returns `WorkLimitExceeded`.
    fail_on_legalization_guard: bool,
    /// Reusable per-insertion cavity scratch.
    scratch: insertion::InsertScratch,
}

// ─────────────────────────── public entry points ──────────────────────────

/// Quality-triangulate a polygon-with-holes with bounded interior-only Ruppert
/// refinement (never splits boundary/hole rings).
pub(crate) fn triangulate_refined(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let mut rings: Vec<Vec<P2>> = Vec::with_capacity(1 + holes.len());
    rings.push(outer.iter().map(p2).collect());
    for h in holes {
        if h.len() >= 3 {
            rings.push(h.iter().map(p2).collect());
        }
    }
    let (points, segments) = rings_to_pslg(&rings);
    let cdt = refine_to_fixpoint(points, segments)?;
    let (pts, idx) = cdt.emit();
    if idx.is_empty() {
        return None;
    }
    let out_pts: Vec<Point2<f64>> = pts.iter().map(|p| Point2::new(p[0], p[1])).collect();
    Some((out_pts, idx))
}

/// Constrained Delaunay triangulation of a polygon-with-holes without Ruppert refinement.
pub(crate) fn triangulate_constrained(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let mut rings: Vec<Vec<P2>> = Vec::with_capacity(1 + holes.len());
    rings.push(outer.iter().map(p2).collect());
    for h in holes {
        if h.len() >= 3 {
            rings.push(h.iter().map(p2).collect());
        }
    }
    let (points, segments) = rings_to_pslg(&rings);
    let cdt = Cdt::build_from(points, &segments, 0)?;
    let (pts, idx) = cdt.emit();
    if idx.is_empty() {
        return None;
    }
    let out_pts: Vec<Point2<f64>> = pts.iter().map(|p| Point2::new(p[0], p[1])).collect();
    Some((out_pts, idx))
}

/// Conforming (constrained) Delaunay triangulation of an arbitrary PSLG,
/// returning every triangle of the convex hull without domain filtering.
pub(crate) fn triangulate_pslg(
    points: &[Point2<f64>],
    segments: &[(usize, usize)],
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let pts: Vec<P2> = points.iter().map(p2).collect();
    pslg_triangles(&Cdt::build_from(pts, segments, 0)?)
}

/// [`triangulate_pslg`] built under [`build_work_budget`].
pub(crate) fn triangulate_pslg_within_budget(
    points: &[Point2<f64>],
    segments: &[(usize, usize)],
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let pts: Vec<P2> = points.iter().map(p2).collect();
    pslg_triangles(&build_within_budget(pts, segments, 0)?)
}

/// Every CCW triangle of `cdt` off its super-triangle, over the input points.
fn pslg_triangles(cdt: &Cdt) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let keep_upto = cdt.super_base;
    let mut indices: Vec<usize> = Vec::new();
    for tri in &cdt.tris {
        if !tri.alive {
            continue;
        }
        let v = tri.v;
        if v.iter().any(|&x| x >= keep_upto) {
            continue;
        }
        let a = cdt.points[v[0]];
        let b = cdt.points[v[1]];
        let c = cdt.points[v[2]];
        if orient(a, b, c) >= 0 {
            indices.extend_from_slice(&[v[0], v[1], v[2]]);
        } else {
            indices.extend_from_slice(&[v[0], v[2], v[1]]);
        }
    }
    if indices.is_empty() {
        return None;
    }
    let out_pts: Vec<Point2<f64>> = cdt.points[..keep_upto]
        .iter()
        .map(|p| Point2::new(p[0], p[1]))
        .collect();
    Some((out_pts, indices))
}

pub(crate) fn triangulate_pslg_with_progress(
    points: &[Point2<f64>],
    segments: &[(usize, usize)],
    progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
) -> Result<Option<(Vec<Point2<f64>>, Vec<usize>)>, crate::terrain_cdt::TerrainCdtError> {
    let pts: Vec<P2> = points.iter().map(p2).collect();
    let Some(cdt) = Cdt::build_from_with_progress(pts, segments, 0, progress)? else {
        return Ok(None);
    };
    let keep_upto = cdt.super_base;
    let mut indices: Vec<usize> = Vec::new();
    for tri in &cdt.tris {
        progress()?;
        if !tri.alive {
            continue;
        }
        let v = tri.v;
        if v.iter().any(|&x| x >= keep_upto) {
            continue;
        }
        let a = cdt.points[v[0]];
        let b = cdt.points[v[1]];
        let c = cdt.points[v[2]];
        if orient(a, b, c) >= 0 {
            indices.extend_from_slice(&[v[0], v[1], v[2]]);
        } else {
            indices.extend_from_slice(&[v[0], v[2], v[1]]);
        }
    }
    if indices.is_empty() {
        return Ok(None);
    }
    let out_pts: Vec<Point2<f64>> = cdt.points[..keep_upto]
        .iter()
        .map(|p| Point2::new(p[0], p[1]))
        .collect();
    Ok(Some((out_pts, indices)))
}


impl Cdt {
    /// Lawson legalization. Each `(ti, e)` names an edge of a just-built
    /// triangle to test for the Delaunay (empty-circumcircle) condition.
    /// Constraint edges are skipped. Diagonal flips never touch constraints.
    fn legalize_with_progress(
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
    fn flip(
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
    fn locate(&self, p: P2) -> Option<usize> {
        self.locate_with_progress(p, &mut || Ok(())).ok().flatten()
    }

    fn locate_with_progress(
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
    fn locate_from(&self, start: usize, p: P2) -> Option<usize> {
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
    fn walk_strict_with_progress(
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

impl Cdt {
    fn enforce_constraints_with_progress(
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
    fn edge_exists(&self, a: usize, b: usize) -> bool {
        self.tris
            .iter()
            .any(|t| t.alive && t.edge_of(a, b).is_some())
    }

    /// Restore the Delaunay property everywhere except across constraint edges.
    fn restore_constrained_delaunay_with_progress(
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
    fn inside_flags(&self) -> Vec<bool> {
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

impl Cdt {
    /// Incremental-refinement hook: (re-)evaluate triangle slot `ti` for the
    /// skinny worklist. No-op unless [`Cdt::start_refinement`] enabled tracking.
    #[inline]
    fn track_tri(&mut self, ti: usize) {
        if !self.track {
            return;
        }
        let cand = self.tris[ti].alive
            && self.inside.get(ti).copied().unwrap_or(false)
            && !self.tris[ti].v.iter().any(|&x| x >= self.super_base)
            && self.tri_is_skinny(ti, self.cos_min_angle);
        if cand {
            self.skinny.insert(ti);
        } else {
            self.skinny.remove(&ti);
        }
    }

    /// Enable incremental refinement: materialise per-triangle inside flags,
    /// build the encroachment grid, and seed the skinny worklist.
    fn start_refinement(&mut self, cos_min_angle: f64) {
        self.inside = self.inside_flags();
        self.build_enc_grid();
        self.cos_min_angle = cos_min_angle;
        self.track = true;
        self.skinny.clear();
        for ti in 0..self.tris.len() {
            self.track_tri(ti);
        }
    }

    /// NO-SPLIT refinement step: pull the lowest-index skinny candidate from
    /// the maintained worklist and return `(circumcenter, containing_tri)`.
    fn next_steiner(&mut self) -> Option<(P2, usize)> {
        loop {
            let &ti = self.skinny.iter().next()?;
            if !self.tris[ti].alive
                || !self.inside.get(ti).copied().unwrap_or(false)
                || self.tris[ti].v.iter().any(|&x| x >= self.super_base)
                || !self.tri_is_skinny(ti, self.cos_min_angle)
            {
                self.skinny.remove(&ti);
                continue;
            }
            let Some(cc) = self.circumcenter(ti) else {
                self.skinny.remove(&ti);
                continue;
            };
            if self.is_encroached(cc) {
                self.skinny.remove(&ti);
                continue;
            }
            match self.locate_from(ti, cc) {
                Some(loc) if self.inside.get(loc).copied().unwrap_or(false) => {
                    return Some((cc, loc));
                }
                _ => {
                    self.skinny.remove(&ti);
                    continue;
                }
            }
        }
    }

    /// Incrementally insert Steiner point `p` into the live CDT using the
    /// pre-reserved slot below `super_base`.
    fn insert_steiner(&mut self, p: P2, loc: usize) {
        let vi = self.n_real;
        if vi >= self.super_base {
            self.failed = true;
            return;
        }
        self.points[vi] = p;
        self.n_real += 1;
        let _ = self.insert_point_at_with_progress(vi, loc, &mut || Ok(()));
    }

    /// Transcendental-free skinny test (`cos θ > cos_min_angle` or aspect > `MAX_ASPECT`).
    fn tri_is_skinny(&self, ti: usize, cos_min_angle: f64) -> bool {
        let v = self.tris[ti].v;
        let a = self.points[v[0]];
        let b = self.points[v[1]];
        let c = self.points[v[2]];
        let la2 = dist2(b, c);
        let lb2 = dist2(c, a);
        let lc2 = dist2(a, b);
        let (mut e0, mut e1, mut e2) = (la2.sqrt(), lb2.sqrt(), lc2.sqrt());
        if e0 > e1 {
            std::mem::swap(&mut e0, &mut e1);
        }
        if e1 > e2 {
            std::mem::swap(&mut e1, &mut e2);
        }
        if e0 > e1 {
            std::mem::swap(&mut e0, &mut e1);
        }
        if e0 <= 1e-15 {
            return false;
        }
        if e2 / e0 > MAX_ASPECT {
            return true;
        }
        let cos_min = (e1 * e1 + e2 * e2 - e0 * e0) / (2.0 * e1 * e2);
        cos_min > cos_min_angle
    }

    /// Circumcenter of triangle `ti` (plain f64; deterministic). `None` if degenerate.
    fn circumcenter(&self, ti: usize) -> Option<P2> {
        let v = self.tris[ti].v;
        let a = self.points[v[0]];
        let b = self.points[v[1]];
        let c = self.points[v[2]];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let ex = c[0] - a[0];
        let ey = c[1] - a[1];
        let d = 2.0 * (dx * ey - dy * ex);
        if d.abs() < 1e-20 {
            return None;
        }
        let b2 = dx * dx + dy * dy;
        let c2 = ex * ex + ey * ey;
        let ux = (ey * b2 - dy * c2) / d;
        let uy = (dx * c2 - ex * b2) / d;
        let cc = [a[0] + ux, a[1] + uy];
        if !cc[0].is_finite() || !cc[1].is_finite() {
            return None;
        }
        Some(cc)
    }

    /// Emit the interior triangulation as a vertex list (`0..n_real`) + CCW index list.
    fn emit(&self) -> (Vec<P2>, Vec<usize>) {
        let inside = self.inside_flags();
        let keep_upto = self.n_real;
        let out_points: Vec<P2> = self.points[..keep_upto].to_vec();
        let mut indices: Vec<usize> = Vec::new();
        for ti in 0..self.tris.len() {
            if !self.tris[ti].alive || !inside[ti] {
                continue;
            }
            let v = self.tris[ti].v;
            if v.iter().any(|&x| x >= keep_upto) {
                continue;
            }
            let a = self.points[v[0]];
            let b = self.points[v[1]];
            let c = self.points[v[2]];
            if orient(a, b, c) >= 0 {
                indices.extend_from_slice(&[v[0], v[1], v[2]]);
            } else {
                indices.extend_from_slice(&[v[0], v[2], v[1]]);
            }
        }
        (out_points, indices)
    }
}

/// Run bounded, interior-only Ruppert/Chew refinement on a PSLG without splitting
/// boundary/hole constraint segments.
fn refine_to_fixpoint(points: Vec<P2>, segments: Vec<(usize, usize)>) -> Option<Cdt> {
    let n_input = points.len();
    let max_steiner = (n_input * 3).max(32);
    let mut steiner = 0usize;
    let mut cdt = build_within_budget(points, &segments, max_steiner.min(MAX_REFINE_ITERS))?;

    cdt.start_refinement(COS_MIN_ANGLE);
    while steiner < max_steiner.min(MAX_REFINE_ITERS) {
        let Some((p, loc)) = cdt.next_steiner() else {
            break;
        };
        cdt.insert_steiner(p, loc);
        if cdt.failed {
            return None;
        }
        steiner += 1;
        if steiner & 0x3FF == 0 {
            crate::progress::tick();
        }
    }
    Some(cdt)
}

#[cfg(test)]
#[path = "cdt_tests.rs"]
mod tests;
