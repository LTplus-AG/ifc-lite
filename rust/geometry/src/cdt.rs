// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic Constrained Delaunay Triangulation (CDT) with bounded
//! interior-only Ruppert/Chew min-angle refinement.
//!
//! Cohesive submodules under `src/cdt/`:
//! - `build` — super-triangle setup, incremental construction, triangle/edge split fallbacks
//! - `locate` / `insertion` — point location and Bowyer-Watson cavity updates
//! - `legalize` / `constraints` — diagonal flips, segment recovery and domain classification
//! - `refinement` — bounded insertion of interior Steiner points
//! - `enc_grid` / `incircle` / `predicates` — encroachment broad-phase & exact predicates

mod build;
mod constraints;
mod enc_grid;
mod incircle;
mod insertion;
mod legalize;
mod locate;
mod predicates;
mod refinement;

static RECOVERY_STUCK: AtomicU64 = AtomicU64::new(0);
static RECOVERY_EXHAUSTED: AtomicU64 = AtomicU64::new(0);

/// Read + reset `(stuck, exhausted)`: constraint segments
/// that could not be recovered since the last call.
pub fn take_cdt_recovery_fallbacks() -> (u64, u64) {
    (
        RECOVERY_STUCK.swap(0, Ordering::Relaxed),
        RECOVERY_EXHAUSTED.swap(0, Ordering::Relaxed),
    )
}

use crate::Point2;
use enc_grid::EncGrid;
use predicates::rings_to_pslg;
use refinement::refine_to_fixpoint;
#[cfg(test)]
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU64, Ordering};

/// Target minimum angle for refinement, expressed as compile-time `cos(22°)` so
/// no platform-variant transcendental enters the decision path.
const COS_MIN_ANGLE: f64 = 0.927_183_854_566_787_4;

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
        if spent > budget {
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
    triangulate_constrained_with(outer, holes, |points, segments| {
        Cdt::build_from(points, segments, 0)
    })
}

/// [`triangulate_constrained`] built under [`build_work_budget`].
pub(crate) fn triangulate_constrained_within_budget(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    triangulate_constrained_with(outer, holes, |points, segments| {
        build_within_budget(points, segments, 0)
    })
}

fn triangulate_constrained_with(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
    build: impl FnOnce(Vec<P2>, &[(usize, usize)]) -> Option<Cdt>,
) -> Option<(Vec<Point2<f64>>, Vec<usize>)> {
    let mut rings: Vec<Vec<P2>> = Vec::with_capacity(1 + holes.len());
    rings.push(outer.iter().map(p2).collect());
    for h in holes {
        if h.len() >= 3 {
            rings.push(h.iter().map(p2).collect());
        }
    }
    let (points, segments) = rings_to_pslg(&rings);
    let cdt = build(points, &segments)?;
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

#[cfg(test)]
#[path = "cdt_tests.rs"]
mod tests;
