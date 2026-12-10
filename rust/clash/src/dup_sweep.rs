// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Off-thread exact one-axis sort-and-sweep duplicate finder matching
//! `packages/clash/src/duplicates.ts` & `duplicate-metric.ts` operation for
//! operation: widest spread of `min[axis]`, `sweepKey` (`is_finite ? v : +Inf`),
//! stable sort, backwards swap-remove eviction, exact `boxesTouch`/`boxDistance`
//! and deprecated `iouThreshold` gates, and exact sweep emission order.

use crate::aabb::Aabb;
use crate::bvh::{js_max, js_min};

/// One duplicate candidate pair that passed the exact AABB distance/IoU gate.
pub struct DuplicateCandidate {
    pub a: u32,
    pub b: u32,
    /// True when the box gate qualifies for the `major` (exact) check — caller
    /// then checks lazy `shapeSignature` to confirm `major` vs `minor`.
    pub box_exact: bool,
}

#[inline]
fn boxes_touch(a: &Aabb, b: &Aabb) -> bool {
    for i in 0..3 {
        if js_min(a.max[i], b.max[i]) < js_max(a.min[i], b.min[i]) {
            return false;
        }
    }
    true
}

#[inline]
fn box_distance(a: &Aabb, b: &Aabb) -> f64 {
    let mut sum = 0.0f64;
    for i in 0..3 {
        let d = js_max((a.min[i] - b.min[i]).abs(), (a.max[i] - b.max[i]).abs());
        sum += d * d;
    }
    sum.sqrt()
}

#[inline]
fn aabb_volume(b: &Aabb) -> f64 {
    let dx = js_max(0.0, b.max[0] - b.min[0]);
    let dy = js_max(0.0, b.max[1] - b.min[1]);
    let dz = js_max(0.0, b.max[2] - b.min[2]);
    dx * dy * dz
}

#[inline]
fn aabb_iou(a: &Aabb, b: &Aabb) -> f64 {
    let ox = js_min(a.max[0], b.max[0]) - js_max(a.min[0], b.min[0]);
    let oy = js_min(a.max[1], b.max[1]) - js_max(a.min[1], b.min[1]);
    let oz = js_min(a.max[2], b.max[2]) - js_max(a.min[2], b.min[2]);
    if ox <= 0.0 || oy <= 0.0 || oz <= 0.0 {
        return 0.0;
    }
    let inter = ox * oy * oz;
    let union = aabb_volume(a) + aabb_volume(b) - inter;
    if union > 0.0 { inter / union } else { 0.0 }
}

#[inline]
fn aabb_approx_equal(a: &Aabb, b: &Aabb, tol: f64) -> bool {
    for i in 0..3 {
        if (a.min[i] - b.min[i]).abs() > tol {
            return false;
        }
        if (a.max[i] - b.max[i]).abs() > tol {
            return false;
        }
    }
    true
}

fn legacy_similarity(a: &Aabb, b: &Aabb, tol: f64) -> f64 {
    let iou = aabb_iou(a, b);
    if iou > 0.0 {
        return iou;
    }
    if aabb_volume(a) <= 0.0 || aabb_volume(b) <= 0.0 {
        return if aabb_approx_equal(a, b, tol) { 1.0 } else { 0.0 };
    }
    0.0
}

#[inline]
fn sweep_key(v: f64) -> f64 {
    if v.is_finite() { v } else { f64::INFINITY }
}

/// Run the exact `duplicates.ts` sort-and-sweep over flat `f64` AABBs (`6` per element).
///
/// `extra_pad`: when `0.0`, evaluates exact AABBs (default for exact sweeps);
/// when `> 0.0` (e.g. conservative pre-filter), skips exact gate and emits
/// all overlapping/near-coincident pairs for exact main-thread/worker check.
#[allow(clippy::too_many_arguments)]
pub fn find_duplicates_sweep(
    aabbs_f64: &[f64],
    object_ids: Option<&[u32]>,
    position_tolerance: f64,
    exact_tolerance: f64,
    legacy_iou: bool,
    iou_threshold: f64,
    exact_threshold: f64,
) -> Vec<DuplicateCandidate> {
    let n = aabbs_f64.len() / 6;
    if n < 2 {
        return Vec::new();
    }
    let mut aabbs = Vec::with_capacity(n);
    for e in 0..n {
        let o = e * 6;
        aabbs.push(Aabb::new(
            [aabbs_f64[o], aabbs_f64[o + 1], aabbs_f64[o + 2]],
            [aabbs_f64[o + 3], aabbs_f64[o + 4], aabbs_f64[o + 5]],
        ));
    }
    let obj_id = |idx: usize| -> u32 {
        match object_ids {
            Some(ids) if idx < ids.len() => ids[idx],
            _ => idx as u32,
        }
    };

    let mut axis = 0usize;
    let mut best_spread = f64::NEG_INFINITY;
    for a in 0..3 {
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for b in &aabbs {
            let v = b.min[a];
            if v < lo { lo = v; }
            if v > hi { hi = v; }
        }
        let spread = hi - lo;
        if spread > best_spread {
            best_spread = spread;
            axis = a;
        }
    }

    // Bottom-up iterative stable merge sort over precomputed sweep keys
    // (avoids `slice::sort_by` driftsort monomorphization in WASM; exact JS stability).
    let keys: Vec<f64> = aabbs.iter().map(|b| sweep_key(b.min[axis])).collect();
    let mut order: Vec<usize> = (0..n).collect();
    let mut tmp = vec![0usize; n];
    let mut width = 1usize;
    while width < n {
        let mut left = 0usize;
        while left < n {
            let mid = (left + width).min(n);
            let right = (left + width * 2).min(n);
            let (mut i, mut j, mut dst) = (left, mid, left);
            while i < mid && j < right {
                if keys[order[i]] <= keys[order[j]] {
                    tmp[dst] = order[i];
                    i += 1;
                } else {
                    tmp[dst] = order[j];
                    j += 1;
                }
                dst += 1;
            }
            while i < mid { tmp[dst] = order[i]; i += 1; dst += 1; }
            while j < right { tmp[dst] = order[j]; j += 1; dst += 1; }
            left = right;
        }
        std::mem::swap(&mut order, &mut tmp);
        width <<= 1;
    }

    let mut active: Vec<usize> = Vec::new();
    let mut out: Vec<DuplicateCandidate> = Vec::new();

    for &idx in &order {
        let min_a = aabbs[idx].min[axis];
        // Backwards swap-remove mirrors duplicates.ts:392-397 identically.
        let mut k = active.len();
        while k > 0 {
            k -= 1;
            if aabbs[active[k]].max[axis] < min_a {
                active.swap_remove(k);
            }
        }
        for &other in &active {
            let (i, j) = if idx < other { (idx, other) } else { (other, idx) };
            if i >= j || obj_id(i) == obj_id(j) {
                continue;
            }
            let box_exact = if legacy_iou {
                let sim = legacy_similarity(&aabbs[i], &aabbs[j], position_tolerance);
                if sim < iou_threshold {
                    continue;
                }
                sim >= exact_threshold
            } else {
                if !boxes_touch(&aabbs[i], &aabbs[j]) {
                    continue;
                }
                let dist = box_distance(&aabbs[i], &aabbs[j]);
                if !(dist <= position_tolerance) {
                    continue;
                }
                dist <= exact_tolerance
            };
            out.push(DuplicateCandidate {
                a: i as u32,
                b: j as u32,
                box_exact,
            });
        }
        active.push(idx);
    }

    out
}
