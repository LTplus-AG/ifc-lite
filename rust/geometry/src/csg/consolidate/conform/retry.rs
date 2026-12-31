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

use super::{conform_plans_inner, quantize, PlanBucket, SeamMap, CONFORM_TOL};
use crate::csg::consolidate::complete_conformed_candidate;
use crate::mesh::Mesh;
use nalgebra::Point2;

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
            // strictly interior — a candidate at an endpoint is already in the ring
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
        #[cfg(not(target_arch = "wasm32"))]
        hits.sort_by(|x, y| x.0.total_cmp(&y.0));
        #[cfg(target_arch = "wasm32")]
        crate::router::voids::compact_sort_by(&mut hits, |x, y| x.0.total_cmp(&y.0));
        let mut last_t = f64::NEG_INFINITY;
        for &(t, q) in &hits {
            // Two seam verts can land in adjacent quantisation cells; inserting both
            // would leave a sub-0.1 mm pair that the needle backstop then drops,
            // re-opening the very edge we are conforming.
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

/// Out-of-line stop/cancellation check so callers across `conform` share one
/// TLS probe instead of inlining `resource::is_stopped` at every site.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn retry_stopped() -> bool {
    crate::resource::is_stopped()
}

/// Strided progress heartbeat + stop/cancellation check (every 256 items).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn tick_and_stopped(counter: &mut u32) -> bool {
    let due = *counter & 0xFF == 0;
    *counter = counter.wrapping_add(1);
    if due {
        crate::progress::tick();
        return retry_stopped();
    }
    false
}

/// Inclusive lattice range covering every rounded key within `CONFORM_TOL` of
/// `c` (with 0.1 µm rounding margin so half-cell boundaries never miss).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cell_span(c: f64) -> (i64, i64) {
    const PAD: f64 = CONFORM_TOL * 1.001;
    (quantize(c - PAD), quantize(c + PAD))
}

/// Snap every mesh vertex within `CONFORM_TOL` of a recorded seam vertex onto
/// its canonical 3D position, removing 1-ULP per-bucket basis lift drift.
///
/// Indexes `seam` into a local `FxHashMap<(i64, i64, i64), u32>` (reusing the
/// crate's existing map type so no new `hashbrown` monomorphization is emitted)
/// and checks the vertex's own cell first; whenever the own-cell hit is strictly
/// closer than the nearest cell boundary, it is guaranteed to be the unique
/// global minimum over all neighbouring cells. Otherwise probes the bounded
/// neighbouring XYZ cells in ascending `(kx, ky, kz)` order for identical
/// deterministic tie-breaking. Returns `false` if cancelled/stopped mid-pass.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn snap_mesh_to_seam(mesh: &mut Mesh, seam: &SeamMap) -> bool {
    if seam.is_empty() {
        return true;
    }
    let mut cell_idx: rustc_hash::FxHashMap<(i64, i64, i64), u32> =
        rustc_hash::FxHashMap::default();
    let mut seam_pts: Vec<[f64; 3]> = Vec::with_capacity(seam.len());
    let mut scanned = 0u32;
    for (&key, sv) in seam {
        if tick_and_stopped(&mut scanned) {
            return false;
        }
        cell_idx.insert(key, seam_pts.len() as u32);
        seam_pts.push([sv.pos.x, sv.pos.y, sv.pos.z]);
    }
    let max_d2 = CONFORM_TOL * CONFORM_TOL;
    const CELL_HALF_SAFE: f64 = 0.499e-4;
    const FAST_MAX_COORD: f64 = 1.0e7;
    scanned = 0;
    for chunk in mesh.positions.chunks_exact_mut(3) {
        if tick_and_stopped(&mut scanned) {
            return false;
        }
        let (px, py, pz) = (chunk[0] as f64, chunk[1] as f64, chunk[2] as f64);
        if !(px.is_finite() && py.is_finite() && pz.is_finite()) {
            continue;
        }
        let qk = (quantize(px), quantize(py), quantize(pz));
        if let Some(&idx) = cell_idx.get(&qk) {
            let p = seam_pts[idx as usize];
            let (dx, dy, dz) = (p[0] - px, p[1] - py, p[2] - pz);
            let d2 = dx * dx + dy * dy + dz * dz;
            if d2 <= max_d2 {
                let unique = d2 == 0.0 || {
                    let max_c = px.abs().max(py.abs()).max(pz.abs());
                    if max_c < FAST_MAX_COORD {
                        let m = (CELL_HALF_SAFE - (px - qk.0 as f64 * CONFORM_TOL).abs())
                            .min(CELL_HALF_SAFE - (py - qk.1 as f64 * CONFORM_TOL).abs())
                            .min(CELL_HALF_SAFE - (pz - qk.2 as f64 * CONFORM_TOL).abs());
                        m > 0.0 && d2 < m * m
                    } else {
                        false
                    }
                };
                if unique {
                    chunk[0] = p[0] as f32;
                    chunk[1] = p[1] as f32;
                    chunk[2] = p[2] as f32;
                    continue;
                }
            }
        }
        let (lx, hx) = cell_span(px);
        let (ly, hy) = cell_span(py);
        let (lz, hz) = cell_span(pz);
        let mut best_d2 = f64::INFINITY;
        let mut best = [0.0_f64; 3];
        let mut found = false;
        for kx in lx..=hx {
            for ky in ly..=hy {
                for kz in lz..=hz {
                    if let Some(&idx) = cell_idx.get(&(kx, ky, kz)) {
                        let p = seam_pts[idx as usize];
                        let (dx, dy, dz) = (p[0] - px, p[1] - py, p[2] - pz);
                        let d2 = dx * dx + dy * dy + dz * dz;
                        if d2 <= max_d2 && d2 < best_d2 {
                            best_d2 = d2;
                            best = p;
                            found = true;
                        }
                    }
                }
            }
        }
        if found {
            chunk[0] = best[0] as f32;
            chunk[1] = best[1] as f32;
            chunk[2] = best[2] as f32;
        }
    }
    true
}

/// Whether triangle `tri` clears the kernel's degenerate-height threshold
/// (`SNAP_GRID`), matching `clean_degenerate`'s keep criterion.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn tri_clears_grid(pos: &[f32], tri: &[u32]) -> bool {
    let mut pts = [[0.0_f64; 3]; 3];
    for (dst, &idx) in pts.iter_mut().zip(tri) {
        let base = idx as usize * 3;
        let Some(s) = pos.get(base..base + 3) else {
            return false;
        };
        *dst = [s[0] as f64, s[1] as f64, s[2] as f64];
    }
    let sub = |u: [f64; 3], v: [f64; 3]| [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    let len2 = |v: [f64; 3]| v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    let (ab, ac, bc) = (sub(pts[1], pts[0]), sub(pts[2], pts[0]), sub(pts[2], pts[1]));
    let longest2 = len2(ab).max(len2(ac)).max(len2(bc));
    if longest2 <= 0.0 {
        return false;
    }
    let c = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let g = crate::kernel::mesh_bridge::SNAP_GRID;
    len2(c) >= g * g * longest2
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
    if retry_stopped() {
        return None;
    }
    if dropped_flags & 1 != 0 {
        if let Some(c) = try_retry_emit(plans, seam, false) {
            return Some(c);
        }
    }
    if conform_plans_inner(plans, seam, true) || dropped_flags & 2 != 0 {
        return try_retry_emit(plans, seam, true);
    }
    None
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn try_retry_emit(plans: &mut [PlanBucket], seam: &SeamMap, keep_raw_needles: bool) -> Option<Mesh> {
    let (mut candidate, complete, _) = super::emit::emit_plans_inner(plans, true, true, keep_raw_needles);
    if !complete || retry_stopped() {
        return None;
    }
    let mut pre_real = Vec::with_capacity(candidate.indices.len() / 3);
    let mut scanned = 0u32;
    for tri in candidate.indices.chunks_exact(3) {
        if tick_and_stopped(&mut scanned) {
            return None;
        }
        pre_real.push(u8::from(tri_clears_grid(&candidate.positions, tri)));
    }
    if !snap_mesh_to_seam(&mut candidate, seam) {
        return None;
    }
    // Reject the retry if canonical snapping collapsed any face that cleared
    // the kernel height threshold before snapping (e.g. a small closed
    // component whose corners share one SeamMap cell).
    scanned = 0;
    for (idx, (&was, tri)) in pre_real.iter().zip(candidate.indices.chunks_exact(3)).enumerate() {
        #[cfg(test)]
        post_snap_probe_visit(idx);
        #[cfg(not(test))]
        let _ = idx;
        if tick_and_stopped(&mut scanned) {
            return None;
        }
        if was != 0 && !tri_clears_grid(&candidate.positions, tri) {
            return None;
        }
    }
    if retry_stopped() {
        return None;
    }
    let candidate = complete_conformed_candidate(candidate, true, true)?;
    if retry_stopped() || !crate::exact_topology::strict_closed_mesh(&candidate) || retry_stopped() {
        return None;
    }
    Some(candidate)
}

#[cfg(test)]
thread_local! {
    static POST_SNAP_PROBE: std::cell::RefCell<Option<Box<dyn FnMut(usize)>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn post_snap_probe_visit(tri_index: usize) {
    POST_SNAP_PROBE.with_borrow_mut(|slot| {
        if let Some(probe) = slot.as_mut() {
            probe(tri_index);
        }
    });
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
