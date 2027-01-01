// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cross-bucket seam conforming for `consolidate_coplanar`.
//!
//! `consolidate_coplanar` re-triangulates each coplanar plane bucket independently.
//! Where a bucket's boundary runs along a facet shared with an abutting bucket, its
//! collinear simplify can drop a vertex the neighbour keeps — the shared edge is then
//! spanned by one long edge on one side and two short ones on the other. That is a
//! T-junction, and it renders as a hairline crack.
//!
//! The discrimination this module rests on: a GENUINE seam vertex is a hard corner in
//! the abutting bucket, so it survives that bucket's own simplify and gets recorded
//! here. An i_overlay PHANTOM (a fragment-boundary artefact the simplify exists to
//! remove) is near-collinear in every bucket that touches it, is dropped everywhere,
//! and therefore never becomes an insertion source. The simplify's own judgment,
//! read across buckets, is the discriminator — no geometric proxy for "is this a real
//! corner" is needed.
//!
//! Split out of `consolidate.rs` to keep both files under the module-size ratchet.

mod corners;
mod emit;
mod needle_gaps;
mod open_edges;
mod raw;
mod restore;
mod retry;
mod seam;
mod snap;

pub(super) use corners::{project, Corner};
use corners::Stored;
pub(super) use emit::dropped_needles;
#[cfg(test)]
pub(super) use emit::emit_plans;
pub(super) use emit::emit_plans_tracked;
pub(super) use needle_gaps::{close_needle_gaps, Needle};
pub(super) use open_edges::{count_open_boundary_edges_at, open_edge_endpoints_at};
use raw::conform_raw_triangles;
use restore::restore_welded;
pub(super) use retry::retry_conformed;
pub(super) use seam::build_seam_map;
#[cfg(test)]
pub(super) use seam::record_seam_vert;
use seam::{quantize, seam_bounds, SeamMap};
use snap::snap_near_duplicates;

use crate::math::tol::SEAM_PLANE_TOL;
use nalgebra::{Point3, Vector3};

/// Perpendicular / endpoint tolerance for the cross-bucket conform (0.1 mm) — the
/// same 0.1 mm as the seam-vertex quantisation, and two orders below the smallest
/// real facet width we ever conform against.
pub(super) const CONFORM_TOL: f64 = 1.0e-4;

/// Insert every candidate that lies STRICTLY INTERIOR to one of `ring`'s edges
/// (within `CONFORM_TOL` perpendicular) into that edge, ordered along it. Returns
/// whether anything moved.
///
/// Conforming by ADDITION is the point: it cannot defeat the phantom merge
/// `simplify_2d_collinear` exists to perform (blanket retention did), it only puts
/// back the boundary vertices an abutting bucket still has.
pub(super) fn conform_ring(
    ring: &mut Vec<nalgebra::Point2<f64>>,
    cands: &[nalgebra::Point2<f64>],
) -> bool {
    retry::conform_ring_with_tol(ring, cands, CONFORM_TOL)
}

/// One union region of one plane bucket: simplified rings plus phase-B copies.
pub(super) struct PlanRegion {
    pub(super) outer: Vec<nalgebra::Point2<f64>>,
    pub(super) holes: Vec<Vec<nalgebra::Point2<f64>>>,
    pub(super) outer_conformed: Vec<nalgebra::Point2<f64>>,
    pub(super) holes_conformed: Vec<Vec<nalgebra::Point2<f64>>>,
    /// Vertices the rim weld merged away from `outer` and from each hole, kept
    /// so phase B can put back one an abutting bucket still has.
    pub(super) outer_welded: Vec<super::ring_ops::Welded>,
    pub(super) holes_welded: Vec<Vec<super::ring_ops::Welded>>,
    /// Did phase B actually change this region's rings?
    pub(super) changed: bool,
    /// Pass-1 CDT result, reused verbatim by conformed and sub-result passes
    /// whenever phase B leaves the rings alone (Rc avoids cloning on reuse).
    pub(super) cached: Option<std::rc::Rc<(Vec<nalgebra::Point2<f64>>, Vec<usize>)>>,
    /// Conformed-ring CDT result (`region.changed == true`), reused across
    /// `raw_conformed` fallback and `#14833` retry emits while the conformed
    /// rings stay unchanged (cleared whenever `conform_region` mutates them
    /// or `reset_for_retry` restores the original rings).
    pub(super) cached_conformed: Option<std::rc::Rc<(Vec<nalgebra::Point2<f64>>, Vec<usize>)>>,
    /// Where this region's ring vertices are stored, once `plan` has set it.
    pub(super) corners: Option<Stored>,
    /// The same for the conformed rings, if phase B changed a region of this bucket.
    pub(super) corners_conformed: Option<Stored>,
}

/// One plane bucket after phase A: basis, fallback raw tris, and regions.
pub(super) struct PlanBucket {
    pub(super) bid: u32,
    pub(super) normal: Vector3<f64>,
    pub(super) origin: Point3<f64>,
    pub(super) u_axis: Vector3<f64>,
    pub(super) v_axis: Vector3<f64>,
    pub(super) raw: Vec<[Point3<f64>; 3]>,
    /// Conformed copies of `raw` singleton/fallback triangles. `None` keeps the
    /// baseline byte-identical when no peer seam vertex touches a raw edge.
    pub(super) raw_conformed: Option<Vec<[Point3<f64>; 3]>>,
    pub(super) regions: Vec<PlanRegion>,
    /// Original union operands retained only for a possible remote-plane retry.
    pub(super) retry: Option<super::plan::RetryGeometry>,
}

impl PlanBucket {
    /// A retry has a new bucket/seam map. Retain the original CDT, but discard
    /// every insertion or snap considered by the previous conform attempt.
    pub(super) fn reset_for_retry(&mut self) {
        self.raw_conformed = None;
        for region in &mut self.regions {
            region.outer_conformed.clone_from(&region.outer);
            region.holes_conformed.clone_from(&region.holes);
            region.changed = false;
            region.cached_conformed = None;
            region.corners_conformed = None;
        }
    }
}

/// 2D bounds and 3D AABB of one bucket's rings. The AABB keeps the seam query to
/// cells that can hold a candidate: scanning the whole map for every bucket was the
/// bulk of a +61% geometry regression on ISSUE_129 (300 buckets on one host).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn bucket_bounds(plan: &PlanBucket, ulp_mode: bool) -> (f64, f64, f64, f64, [f64; 3], [f64; 3]) {
    let (mut minx, mut miny, mut maxx, mut maxy) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    if !ulp_mode {
        for tri in &plan.raw {
            for p in tri {
                let d = *p - plan.origin;
                let (x, y) = (d.dot(&plan.u_axis), d.dot(&plan.v_axis));
                minx = minx.min(x);
                miny = miny.min(y);
                maxx = maxx.max(x);
                maxy = maxy.max(y);
                for k in 0..3 {
                    lo[k] = lo[k].min(p[k]);
                    hi[k] = hi[k].max(p[k]);
                }
            }
        }
    }
    for r in &plan.regions {
        let (outer, holes) = if ulp_mode {
            (&r.outer_conformed, &r.holes_conformed)
        } else {
            (&r.outer, &r.holes)
        };
        for p in outer.iter().chain(holes.iter().flatten()) {
            minx = minx.min(p.x);
            miny = miny.min(p.y);
            maxx = maxx.max(p.x);
            maxy = maxy.max(p.y);
            let w = plan.origin + plan.u_axis * p.x + plan.v_axis * p.y;
            for k in 0..3 {
                lo[k] = lo[k].min(w[k]);
                hi[k] = hi[k].max(w[k]);
            }
        }
    }
    (minx, miny, maxx, maxy, lo, hi)
}

/// Phase B — for every bucket, insert into its regions and raw fallback triangles
/// the seam vertices that land on this bucket's plane and strictly inside one of
/// its edges. Simplified regions retain the original cross-bucket asymmetry rule;
/// raw triangles also conform to sibling corners in their own fallback bucket.
/// Returns whether any ring or raw triangle changed.
///
/// The plane test is the strong filter — only positions landing exactly on this
/// bucket's plane survive it — so the per-bucket scan of `seam` stays cheap. That
/// prefilter is what the earlier post-hoc conforming attempts (run outside the bucket
/// structure, in `tris_to_mesh` and after consolidation) could not have.
pub(super) fn conform_plans(plans: &mut [PlanBucket], seam: &SeamMap) -> bool {
    conform_plans_inner(plans, seam, false)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn conform_plans_inner(plans: &mut [PlanBucket], seam: &SeamMap, ulp_mode: bool) -> bool {
    let mut changed = false;
    let share_corners = crate::csg::shared_corners::enabled();
    for plan in plans.iter_mut() {
        crate::progress::tick();
        if ulp_mode {
            if retry::retry_stopped() {
                return false;
            }
            if plan.regions.is_empty() {
                continue;
            }
        } else if plan.regions.is_empty() && plan.raw.is_empty() {
            continue;
        }
        let (minx, miny, maxx, maxy, lo, hi) = bucket_bounds(plan, ulp_mode);
        if lo[0] > hi[0] {
            continue;
        }
        let perp_tol = if ulp_mode {
            let max_c = lo.iter().chain(hi.iter()).fold(0.0_f64, |m, &v| m.max(v.abs()));
            let tol = (f32::EPSILON as f64) * max_c;
            if tol <= CONFORM_TOL {
                continue;
            }
            tol
        } else {
            CONFORM_TOL
        };
        let mut cands: Vec<nalgebra::Point2<f64>> = Vec::new();
        let mut raw_cands: Vec<nalgebra::Point2<f64>> = Vec::new();
        let mut seam_corners: Vec<Point3<f64>> = Vec::new();
        let (klo, khi) = seam_bounds(lo, hi, if ulp_mode { perp_tol + SEAM_PLANE_TOL } else { 0.0 });
        let mut scanned = 0u32;
        for sv in seam.range(klo..=khi).map(|(_, v)| v) {
            if ulp_mode && retry::tick_and_stopped(&mut scanned) {
                return false;
            }
            let d = sv.pos - plan.origin;
            if plan.normal.dot(&d).abs() > SEAM_PLANE_TOL {
                continue;
            }
            let (x, y) = (d.dot(&plan.u_axis), d.dot(&plan.v_axis));
            if x < minx - perp_tol
                || x > maxx + perp_tol
                || y < miny - perp_tol
                || y > maxy + perp_tol
            {
                continue;
            }
            let candidate = nalgebra::Point2::new(x, y);
            if share_corners {
                seam_corners.push(sv.pos);
            }
            if !ulp_mode && !plan.raw.is_empty() {
                // A fallback bucket can hold several raw triangles: its own corners must
                // split sibling edges, with no neighbour to give the asymmetry signal.
                raw_cands.push(candidate);
            }
            // Union regions still need a corner kept by some OTHER bucket.
            if sv.buckets >= 2 || sv.first != plan.bid {
                cands.push(candidate);
            }
        }
        if !ulp_mode && conform_raw_triangles(plan, &raw_cands, &seam_corners) {
            changed = true;
        }
        if cands.is_empty() {
            continue;
        }
        let mut plan_changed = false;
        for region in plan.regions.iter_mut() {
            plan_changed |= conform_region(region, plan.origin, plan.u_axis, plan.v_axis, &cands, perp_tol, ulp_mode);
        }
        changed |= plan_changed;
        if !ulp_mode || plan_changed {
            plan.keep_conformed_corners(&seam_corners);
        }
    }
    changed
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn conform_region(
    region: &mut PlanRegion,
    origin: Point3<f64>,
    u_axis: Vector3<f64>,
    v_axis: Vector3<f64>,
    cands: &[nalgebra::Point2<f64>],
    perp_tol: f64,
    ulp_mode: bool,
) -> bool {
    let mut this = false;
    if !ulp_mode {
        // Phase B0, in this order: see `snap`'s module doc.
        this = restore_welded(&mut region.outer_conformed, &region.outer_welded, cands);
        for (hole, welded) in region.holes_conformed.iter_mut().zip(&region.holes_welded) {
            this |= restore_welded(hole, welded, cands);
        }
        this |= snap_near_duplicates(&mut region.outer_conformed, cands, origin, u_axis, v_axis);
        for hole in region.holes_conformed.iter_mut() {
            crate::progress::tick();
            this |= snap_near_duplicates(hole, cands, origin, u_axis, v_axis);
        }
    }
    let (check_outer, check_holes) = if ulp_mode {
        (&region.outer_conformed, &region.holes_conformed)
    } else {
        (&region.outer, &region.holes)
    };
    // Never re-insert a corner this region ALREADY carries: a duplicate ring vertex
    // fails the CDT and drops the region. Many-hole faces take seconds, hence the tick.
    let mut scanned = 0u32;
    let local: Vec<nalgebra::Point2<f64>> = cands
        .iter()
        .copied()
        .inspect(|_| crate::progress::tick_strided(&mut scanned, 0x3F))
        .filter(|q| {
            !check_outer
                .iter()
                .chain(check_holes.iter().flatten())
                .any(|p| (p.x - q.x).abs() <= CONFORM_TOL && (p.y - q.y).abs() <= CONFORM_TOL)
        })
        .collect();
    if !local.is_empty() {
        this |= retry::conform_ring_with_tol(&mut region.outer_conformed, &local, perp_tol);
        for hole in region.holes_conformed.iter_mut() {
            crate::progress::tick();
            this |= retry::conform_ring_with_tol(hole, &local, perp_tol);
        }
    }
    if ulp_mode {
        if this {
            region.cached_conformed = None;
        }
        region.changed |= this;
    } else {
        region.cached_conformed = None;
        region.changed = this;
    }
    this
}

#[cfg(test)]
#[path = "conform_tests.rs"]
mod tests;
