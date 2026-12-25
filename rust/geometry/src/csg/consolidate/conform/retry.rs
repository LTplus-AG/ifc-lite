// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Strict-closed retry when the ordinary seam conform leaves a boundary open
//! (#14833).
//!
//! Runs ONLY after both the baseline and ordinary conform passes fail on a
//! host with no protected fold or thin-cell buckets (`supported_bids.is_empty()`),
//! and adopts a candidate ONLY when it passes the exact closure and `0.1 mm`
//! bars (`strict_closed_mesh`).

use super::{conform_plans_ulp, seam_bounds, PlanBucket, SeamMap, CONFORM_TOL};
use crate::csg::consolidate::complete_conformed_candidate;
use crate::mesh::Mesh;
use nalgebra::{Point2, Point3};

/// Insert every candidate strictly interior to one of `ring`'s edges whose
/// perpendicular distance is within `perp_tol`, ordered along the edge.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn conform_ring_with_tol(
    ring: &mut Vec<Point2<f64>>,
    cands: &[Point2<f64>],
    perp_tol: f64,
) -> bool {
    let n = ring.len();
    if n < 3 || cands.is_empty() {
        return false;
    }
    let mut out: Vec<Point2<f64>> = Vec::with_capacity(n + cands.len());
    let mut inserted = false;
    let mut hits: Vec<(f64, Point2<f64>)> = Vec::new();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        out.push(a);
        let (ex, ey) = (b.x - a.x, b.y - a.y);
        let len2 = ex * ex + ey * ey;
        if len2 <= 0.0 {
            continue;
        }
        let len = len2.sqrt();
        hits.clear();
        for &q in cands {
            let (dx, dy) = (q.x - a.x, q.y - a.y);
            let t = (dx * ex + dy * ey) / len2;
            if t * len <= CONFORM_TOL || (1.0 - t) * len <= CONFORM_TOL {
                continue;
            }
            if (dx * ey - dy * ex).abs() / len > perp_tol {
                continue;
            }
            hits.push((t, q));
        }
        if hits.is_empty() {
            continue;
        }
        hits.sort_by(|x, y| x.0.total_cmp(&y.0));
        let mut last_t = f64::NEG_INFINITY;
        for &(t, q) in &hits {
            if (t - last_t) * len <= CONFORM_TOL {
                continue;
            }
            out.push(q);
            last_t = t;
            inserted = true;
        }
    }
    if inserted {
        *ring = out;
    }
    inserted
}

/// Snap every mesh vertex within `CONFORM_TOL` of a recorded seam vertex onto
/// its canonical 3D position, removing 1-ULP per-bucket basis lift drift.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn snap_mesh_to_seam(mesh: &mut Mesh, seam: &SeamMap) {
    let max_d2 = CONFORM_TOL * CONFORM_TOL;
    for chunk in mesh.positions.chunks_exact_mut(3) {
        let p = [chunk[0] as f64, chunk[1] as f64, chunk[2] as f64];
        let vp = Point3::from(p);
        let (klo, khi) = seam_bounds(p, p);
        let mut best: Option<(f64, Point3<f64>)> = None;
        for (_, sv) in seam.range(klo..=khi) {
            let d2 = (sv.pos - vp).norm_squared();
            if d2 <= max_d2 && best.is_none_or(|(bd, _)| d2 < bd) {
                best = Some((d2, sv.pos));
            }
        }
        if let Some((_, s)) = best {
            chunk[0] = s.x as f32;
            chunk[1] = s.y as f32;
            chunk[2] = s.z as f32;
        }
    }
}

/// Try needle-preserving + canonical-seam-snapped emission on already-conformed
/// plans, and if still open, one 1-ULP perpendicular conform pass for large
/// file-unit coordinates. Returns a candidate ONLY when strictly closed.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::csg::consolidate) fn retry_conformed(
    plans: &mut [PlanBucket],
    seam: &SeamMap,
    dropped_flags: u8,
) -> Option<Mesh> {
    if dropped_flags & 1 != 0 {
        if let Some(c) = try_retry_emit(plans, seam, false) {
            return Some(c);
        }
    }
    if conform_plans_ulp(plans, seam) || dropped_flags & 2 != 0 {
        return try_retry_emit(plans, seam, true);
    }
    None
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn try_retry_emit(plans: &mut [PlanBucket], seam: &SeamMap, keep_raw_needles: bool) -> Option<Mesh> {
    let (mut candidate, complete) = super::emit::emit_plans_retry(plans, keep_raw_needles);
    snap_mesh_to_seam(&mut candidate, seam);
    let candidate = complete_conformed_candidate(candidate, complete, true)?;
    crate::exact_topology::strict_closed_mesh(&candidate).then_some(candidate)
}
