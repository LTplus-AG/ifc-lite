// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parametric box sorting, stacked-recess joining, interior joint alignment,
//! and wall-face margin padding for `param_rect::try_cut` (#14697 / #14843).

#[path = "param_rect_exterior.rs"]
mod exterior;
use exterior::{defer_unmerged, is_exterior};

pub(super) type Bounds = ([f64; 3], [f64; 3]);
pub(super) type Cutter = ([f64; 3], [f64; 3], usize);

const MAX_CAPS: usize = 2 * crate::rect_fast::MAX_FAST_OPENINGS;
const _: () = assert!(MAX_CAPS <= u8::MAX as usize + 1);

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn f64_min(a: f64, b: f64) -> f64 {
    a.min(b)
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn f64_max(a: f64, b: f64) -> f64 {
    a.max(b)
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cmp_next(ord: std::cmp::Ordering, a: f64, b: f64) -> std::cmp::Ordering {
    if ord.is_eq() {
        crate::cmp_f64_nan_last(a, b)
    } else {
        ord
    }
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cmp_cutter(a: &Cutter, b: &Cutter) -> std::cmp::Ordering {
    let ax = a.2.min(2);
    let mut ord = cmp_next(a.2.cmp(&b.2), a.0[ax], b.0[ax]);
    for k in 0..3 {
        ord = cmp_next(ord, a.0[k], b.0[k]);
        ord = cmp_next(ord, a.1[k], b.1[k]);
    }
    ord
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn lateral_fits(
    lo: &[f64; 3],
    hi: &[f64; 3],
    mlo: &[f64; 3],
    mhi: &[f64; 3],
    other: &Cutter,
    tol: f64,
) -> bool {
    let ax = other.2;
    (0..3).all(|k| {
        k == ax
            || (mlo[k] - other.0[k] <= tol
                && other.0[k] - lo[k] <= tol
                && hi[k] - other.1[k] <= tol
                && other.1[k] - mhi[k] <= tol)
    })
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn widen_k(lo: &mut f64, hi: &mut f64, mlo: &mut f64, mhi: &mut f64, a: f64, b: f64) {
    *lo = f64_min(*lo, a);
    *hi = f64_max(*hi, b);
    *mlo = f64_max(*mlo, a);
    *mhi = f64_min(*mhi, b);
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn overlaps(
    a0: &[f64; 3],
    a1: &[f64; 3],
    b0: &[f64; 3],
    b1: &[f64; 3],
    s: usize,
    t: f64,
) -> bool {
    (0..3).all(|k| k == s || (a0[k] < b1[k] - t && b0[k] < a1[k] - t))
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn find_root(labels: &[u8; MAX_CAPS], mut x: u8) -> u8 {
    while labels[x as usize] != x {
        x = labels[x as usize];
    }
    x
}

#[cfg(test)]
fn padded_boxes(mut authored: Vec<Cutter>, half: [f64; 3]) -> Option<Vec<Bounds>> {
    padded_boxes_in_place(&mut authored, half)
}

/// #14697 / #14843: join matching stacked boxes, align stepped interior joints,
/// and extend only wall-face ends so recess floors keep their modelled depth.
/// Defers through-cut + exterior face pairs or incompatible stepped joints.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn padded_boxes_in_place(
    authored: &mut [Cutter],
    half: [f64; 3],
) -> Option<Vec<Bounds>> {
    if authored.iter().any(|c| c.2 >= 3) {
        return None;
    }
    let tol = crate::math::tol::OPENING_JOIN_EPS_M;
    let face_tol = 0.5 * crate::kernel::mesh_bridge::SNAP_GRID;
    // #14843: evaluate exterior through-chains, nested overlaps, and interior
    // micro-slivers on immutable unmerged boxes before directional merging.
    if defer_unmerged(authored, half, tol) {
        return None;
    }
    // Canonical stable order via plain insertion sort (<= MAX_FAST_OPENINGS).
    for end in 1..authored.len() {
        let mut pos = end;
        while pos > 0 && cmp_cutter(&authored[pos - 1], &authored[pos]).is_gt() {
            authored.swap(pos - 1, pos);
            pos -= 1;
        }
    }
    for i in 0..authored.len() {
        let (mut lo, mut hi, axis) = authored[i];
        if axis >= 3 || is_exterior(&authored[i], &half, tol) {
            continue;
        }
        let half_ax = half[axis];
        // Track both extrema per edge so drift chains cannot exceed tol.
        let (mut mlo, mut mhi) = (lo, hi);
        let mut j = i + 1;
        while j < authored.len() {
            let (a, b, other) = authored[j];
            if axis == other && !is_exterior(&authored[j], &half, tol) {
                let j_lo = f64_max(lo[axis], a[axis]);
                let j_hi = f64_min(hi[axis], b[axis]);
                if ((lo[axis] < a[axis] && hi[axis] < b[axis])
                    || (a[axis] < lo[axis] && b[axis] < hi[axis]))
                    && (j_hi - j_lo).abs() <= tol
                    && j_hi.abs() < half_ax
                    && j_lo.abs() < half_ax
                    && lateral_fits(&lo, &hi, &mlo, &mhi, &authored[j], tol)
                {
                    for k in 0..3 {
                        widen_k(&mut lo[k], &mut hi[k], &mut mlo[k], &mut mhi[k], a[k], b[k]);
                    }
                    authored[j].2 = 3;
                    j = i + 1;
                    continue;
                }
            }
            j += 1;
        }
        authored[i] = (lo, hi, axis);
    }
    let mut len = 0;
    for i in 0..authored.len() {
        if authored[i].2 < 3 {
            authored.swap(len, i);
            len += 1;
        }
    }
    let active = &mut authored[..len];
    if !align_touching_planes(active, half, face_tol, tol) {
        return None;
    }
    let margin = 1.0e-4;
    let mut boxes = Vec::with_capacity(active.len());
    for &(mut lo, mut hi, axis) in active.iter() {
        let ax = axis.min(2);
        if lo[ax] <= -half[ax] + face_tol {
            lo[ax] -= margin;
        }
        if hi[ax] >= half[ax] - face_tol {
            hi[ax] += margin;
        }
        boxes.push((lo, hi));
    }
    Some(boxes)
}

/// Align interior meeting planes of stepped boxes within `tol` using only
/// immutable original caps; returns `false` on incompatible, collapsed, or
/// crossing alignments so the caller defers deterministically.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn align_touching_planes(boxes: &mut [Cutter], half: [f64; 3], face_tol: f64, tol: f64) -> bool {
    let n = boxes.len();
    if n < 2 {
        return true;
    }
    if n > crate::rect_fast::MAX_FAST_OPENINGS {
        return false;
    }
    let cap_count = 2 * n;
    let mut labels = [0u8; MAX_CAPS];
    let mut planes = [0.0; MAX_CAPS];
    for (i, &(lo, hi, axis)) in boxes.iter().enumerate() {
        let ax = axis.min(2);
        labels[2 * i] = (2 * i) as u8;
        labels[2 * i + 1] = (2 * i + 1) as u8;
        planes[2 * i] = lo[ax];
        planes[2 * i + 1] = hi[ax];
    }
    // Build contact edges from immutable original coordinates only.
    for (a, box_a) in boxes.iter().enumerate() {
        let axis = box_a.2.min(2);
        let face_lim = half[axis] - face_tol;
        let hi_a = planes[2 * a + 1];
        if hi_a.abs() >= face_lim {
            continue;
        }
        for (b, box_b) in boxes.iter().enumerate() {
            if a == b
                || axis != box_b.2
                || planes[2 * b].abs() >= face_lim
                || (hi_a - planes[2 * b]).abs() > tol
            {
                continue;
            }
            let x = find_root(&labels, (2 * a + 1) as u8);
            let y = find_root(&labels, (2 * b) as u8);
            if x != y && overlaps(&box_a.0, &box_a.1, &box_b.0, &box_b.1, axis, tol) {
                labels[x.max(y) as usize] = x.min(y);
            }
        }
    }
    // Since labels[k] <= k for all k, one forward pass flattens every root.
    for i in 0..cap_count {
        let root = labels[labels[i] as usize];
        labels[i] = root;
    }
    for i in 0..cap_count {
        if labels[i] as usize != i {
            continue;
        }
        let (mut lo, mut hi, mut merged) = (planes[i], planes[i], false);
        for j in (i + 1)..cap_count {
            if labels[j] as usize == i {
                lo = f64_min(lo, planes[j]);
                hi = f64_max(hi, planes[j]);
                merged = true;
            }
        }
        if merged {
            let plane = 0.5 * (lo + hi);
            if (plane - lo).abs() > tol || (hi - plane).abs() > tol {
                return false;
            }
            planes[i] = plane;
        }
    }
    for (a, box_a) in boxes.iter().enumerate() {
        let axis = box_a.2.min(2);
        let new_hi_a = planes[labels[2 * a + 1] as usize];
        if planes[labels[2 * a] as usize] >= new_hi_a {
            return false;
        }
        for (b, box_b) in boxes.iter().enumerate() {
            if a != b
                && axis == box_b.2
                && box_a.1[axis] <= box_b.0[axis]
                && overlaps(&box_a.0, &box_a.1, &box_b.0, &box_b.1, axis, tol)
                && new_hi_a > planes[labels[2 * b] as usize]
            {
                return false;
            }
        }
    }
    for (i, entry) in boxes.iter_mut().enumerate() {
        let ax = entry.2.min(2);
        entry.0[ax] = planes[labels[2 * i] as usize];
        entry.1[ax] = planes[labels[2 * i + 1] as usize];
    }
    true
}

/// #14843: adjacent footprints match within 1 µm, but the two ends do not.
#[test]
fn stacked_recess_footprints_are_order_independent() {
    let mid = 0.5 * crate::kernel::mesh_bridge::SNAP_GRID;
    let half = [0.75, 0.1, 0.75];
    for drift in [0.8e-6, -0.8e-6] {
        let slice = |x, y, end| ([x, y, -0.5], [0.5, end, 0.5], 1);
        let a = slice(mid - 0.4e-6, -0.1, -0.08);
        let b = slice(a.0[0] + drift, -0.08, -0.06);
        let c = slice(b.0[0] + drift, -0.06, -0.04);
        let items = [a, b, c];
        for i in 0..3 {
            for j in 0..3 {
                if i == j {
                    continue;
                }
                let order = [items[i], items[j], items[3 - i - j]];
                let boxes = padded_boxes(order.to_vec(), half).unwrap();
                assert_eq!(boxes.len(), 2);
                assert_eq!(boxes[0].0[0], a.0[0].min(b.0[0]));
                assert_eq!(boxes[0].1, b.1);
                assert_eq!(boxes[1], (c.0, c.1));
            }
        }
    }
}

/// #14980: a blind box keeps its authored floor from either face. The rule itself came with #14843.
#[test]
fn blind_boxes_keep_the_inner_cap_on_either_side_14980() {
    let half = [1.25, 1.25, 0.2];
    let opening = |a, b| ([-0.25, -0.25, a], [0.25, 0.25, b], 2);
    let top = padded_boxes(vec![opening(0.05, 0.2)], half).unwrap();
    let bottom = padded_boxes(vec![opening(-0.2, -0.05)], half).unwrap();
    assert!(top[0].0[2] == 0.05 && top[0].1[2] > half[2]);
    assert!(bottom[0].0[2] < -half[2] && bottom[0].1[2] == -0.05);

    // #14697: joining two flush halves still clears both exits.
    let joined = padded_boxes(vec![opening(-0.2, 0.0), opening(0.0, 0.2)], half).unwrap();
    assert_eq!(joined.len(), 1);
    assert!(joined[0].0[2] < -half[2] && joined[0].1[2] > half[2]);
}
