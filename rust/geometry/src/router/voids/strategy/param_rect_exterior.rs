// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Order- and reflection-invariant pre-merge deferral checks (#14843).

use super::{f64_max, f64_min, find_root, lateral_fits, overlaps, Cutter, MAX_CAPS};

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn is_exterior(c: &Cutter, half: &[f64; 3], tol: f64) -> bool {
    let ax = c.2.min(2);
    let (lo, hi, h) = (c.0[ax], c.1[ax], half[ax]);
    (lo < -h && hi <= -h + tol) || (hi > h && lo >= h - tol)
}

/// Returns `true` when immutable unmerged boxes must defer symmetrically before
/// directional greedy merging:
/// 1. Any strictly interior micro-sliver (`hi - lo <= 2*tol` with both ends
///    inside `(-h, h)`) or any laterally-overlapping nested pair on the same
///    axis.
/// 2. Any exterior face solid adjacent (within `tol`) to a non-exterior box
///    whose symmetric interior-touch connected component spans the wall.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn defer_unmerged(authored: &[Cutter], half: [f64; 3], tol: f64) -> bool {
    let n = authored.len();
    if n > crate::rect_fast::MAX_FAST_OPENINGS {
        return true;
    }
    let mut has_ext = false;
    for (a, box_a) in authored.iter().enumerate() {
        let ax = box_a.2.min(2);
        let h = half[ax];
        let (lo_a, hi_a) = (box_a.0[ax], box_a.1[ax]);
        if hi_a - lo_a <= 2.0 * tol && lo_a.abs() < h && hi_a.abs() < h {
            return true;
        }
        if is_exterior(box_a, &half, tol) {
            has_ext = true;
        }
        for box_b in &authored[a + 1..] {
            if box_a.2 == box_b.2
                && ((lo_a <= box_b.0[ax] && box_b.1[ax] <= hi_a)
                    || (box_b.0[ax] <= lo_a && hi_a <= box_b.1[ax]))
                && overlaps(&box_a.0, &box_a.1, &box_b.0, &box_b.1, ax, tol)
            {
                return true;
            }
        }
    }
    if n < 2 || !has_ext {
        return false;
    }
    let mut labels = [0u8; MAX_CAPS];
    let mut i = 0;
    while i < n {
        labels[i] = i as u8;
        i += 1;
    }
    for (a, box_a) in authored.iter().enumerate() {
        if is_exterior(box_a, &half, tol) {
            continue;
        }
        let ax = box_a.2.min(2);
        let h = half[ax];
        for (b, box_b) in authored.iter().enumerate() {
            if b <= a || box_a.2 != box_b.2 || is_exterior(box_b, &half, tol) {
                continue;
            }
            let j_lo = f64_max(box_a.0[ax], box_b.0[ax]);
            let j_hi = f64_min(box_a.1[ax], box_b.1[ax]);
            if (j_hi - j_lo).abs() <= tol
                && j_hi.abs() < h
                && j_lo.abs() < h
                && lateral_fits(&box_a.0, &box_a.1, &box_a.0, &box_a.1, box_b, tol)
            {
                let x = find_root(&labels, a as u8);
                let y = find_root(&labels, b as u8);
                if x != y {
                    labels[x.max(y) as usize] = x.min(y);
                }
            }
        }
    }
    for (e, box_e) in authored.iter().enumerate() {
        if !is_exterior(box_e, &half, tol) {
            continue;
        }
        let ax = box_e.2.min(2);
        let h = half[ax];
        let (lo_e, hi_e) = (box_e.0[ax], box_e.1[ax]);
        let face = if lo_e < -h { -h } else { h };
        for (u, box_u) in authored.iter().enumerate() {
            if u == e || box_u.2 != box_e.2 || is_exterior(box_u, &half, tol) {
                continue;
            }
            let j_lo = f64_max(lo_e, box_u.0[ax]);
            let j_hi = f64_min(hi_e, box_u.1[ax]);
            if (j_hi - j_lo).abs() <= tol
                && f64_min((j_lo - face).abs(), (j_hi - face).abs()) <= tol
                && lateral_fits(&box_e.0, &box_e.1, &box_e.0, &box_e.1, box_u, tol)
            {
                let r = find_root(&labels, u as u8);
                let (mut span_lo, mut span_hi) = (lo_e, hi_e);
                for (k, box_k) in authored.iter().enumerate() {
                    if find_root(&labels, k as u8) == r {
                        span_lo = f64_min(span_lo, box_k.0[ax]);
                        span_hi = f64_max(span_hi, box_k.1[ax]);
                    }
                }
                if span_lo <= -h + tol && span_hi >= h - tol {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(test)]
fn assert_all_4_perms_defer(items: [Cutter; 4], half: [f64; 3]) {
    for i in 0..4 {
        for j in 0..4 {
            for k in 0..4 {
                if i != j && i != k && j != k {
                    let order = [items[i], items[j], items[k], items[6 - i - j - k]];
                    assert!(super::padded_boxes(order.to_vec(), half).is_none());
                }
            }
        }
    }
}

/// #14843: exterior through-chain deferral, nested overlaps, and interior
/// micro-slivers are invariant across ±face reflection and input permutations,
/// while true interior joints and non-through recesses keep their behavior.
#[test]
fn exterior_through_deferral_is_face_and_order_symmetric() {
    let half = [0.75, 0.1, 0.75];
    let b = |lo, hi| ([-0.5, lo, -0.5], [0.5, hi, 0.5], 1);
    let through = b(-0.1, 0.1);
    // 2-box exterior + through: ±0.5 µm overlap/gap, exact contact, and inset-through defer.
    for delta in [-0.5e-6, 0.0, 0.5e-6] {
        for (x, y) in [
            (b(-0.2, -0.1 + delta), through),
            (through, b(0.1 - delta, 0.2)),
        ] {
            for pair in [[x, y], [y, x]] {
                assert!(super::padded_boxes(pair.to_vec(), half).is_none());
            }
        }
    }
    for (x, y) in [
        (b(-0.2, -0.0999993), b(-0.0999998, 0.1)),
        (b(-0.1, 0.0999998), b(0.0999993, 0.2)),
    ] {
        for pair in [[x, y], [y, x]] {
            assert!(super::padded_boxes(pair.to_vec(), half).is_none());
        }
    }
    // 3-box merged through-chain + exterior neighbor across all 6 permutations per reflection.
    for items in [
        [b(-0.2, -0.1000005), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.1000005, 0.2)],
        [b(-0.2, -0.1), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.1, 0.2)],
        [b(-0.2, -0.0999995), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.0999995, 0.2)],
        [b(-0.2, -0.0999993), b(-0.0999998, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.0999998), b(0.0999993, 0.2)],
    ] {
        for i in 0..3 {
            for j in 0..3 {
                if i != j {
                    let order = [items[i], items[j], items[3 - i - j]];
                    assert!(super::padded_boxes(order.to_vec(), half).is_none());
                }
            }
        }
    }
    // True interior controls (mid-wall, near-face, and oversized interior) still merge.
    for (x, y) in [
        (b(-0.1, 0.0), b(0.0, 0.1)),
        (b(-0.1, -0.1 + 0.5e-6), b(-0.1 + 0.5e-6, 0.1)),
        (b(-0.1, 0.1 - 0.5e-6), b(0.1 - 0.5e-6, 0.1)),
        (b(-0.101, -0.05), b(-0.05, 0.1)),
    ] {
        for pair in [[x, y], [y, x]] {
            assert_eq!(super::padded_boxes(pair.to_vec(), half).unwrap().len(), 1);
        }
    }
    // Non-through interior recesses merge and preserve floor depth; exterior neighbor stays unmerged.
    for (x, y, floor, neg) in [
        (b(-0.1, -0.1 + 0.5e-6), b(-0.1 + 0.5e-6, -0.04), -0.04, true),
        (b(0.04, 0.1 - 0.5e-6), b(0.1 - 0.5e-6, 0.1), 0.04, false),
    ] {
        for pair in [[x, y], [y, x]] {
            let boxes = super::padded_boxes(pair.to_vec(), half).unwrap();
            assert_eq!(boxes.len(), 1);
            assert_eq!(if neg { boxes[0].1[1] } else { boxes[0].0[1] }, floor);
        }
    }
    for delta in [0.0, 0.5e-6] {
        for (x, y) in [
            (b(-0.2, -0.1 + delta), b(-0.1, -0.04)),
            (b(0.04, 0.1), b(0.1 - delta, 0.2)),
        ] {
            for pair in [[x, y], [y, x]] {
                assert_eq!(super::padded_boxes(pair.to_vec(), half).unwrap().len(), 2);
            }
        }
    }
}

/// #14843: drifted 4-box through-chains, nested-sliver A-D (both variants,
/// standalone and with X), and straddling micro-slivers defer symmetrically.
#[test]
fn drifted_chains_and_nested_slivers_defer_symmetrically() {
    let half = [0.75, 0.1, 0.75];
    let bx = |x, lo, hi| ([x, lo, -0.5], [0.5, hi, 0.5], 1);
    for items in [
        [
            bx(0.0, -0.2, -0.1000005),
            bx(0.0, -0.1, 0.0),
            bx(0.8e-6, 0.0, 0.0999995),
            bx(1.6e-6, 0.0999995, 0.1),
        ],
        [
            bx(1.6e-6, -0.1, -0.0999995),
            bx(0.8e-6, -0.0999995, 0.0),
            bx(0.0, 0.0, 0.1),
            bx(0.0, 0.1000005, 0.2),
        ],
        [
            bx(1.6e-6, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(0.0, -0.5e-6, -0.3e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(0.0, 0.3e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(1.6e-6, 0.05, 0.1),
        ],
        [
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, 0.1e-6, 0.5e-6),
            bx(2.4e-6, 0.0, 0.1),
        ],
        [
            bx(2.4e-6, -0.1, 0.0),
            bx(1.6e-6, -0.5e-6, -0.1e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
        ],
        [
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, -0.5e-6, 1.0e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(1.6e-6, -1.0e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
        ],
    ] {
        assert_all_4_perms_defer(items, half);
    }
    for items in [
        [
            bx(1.6e-6, -0.2, -0.1000005),
            bx(1.6e-6, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(0.0, -0.5e-6, -0.3e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(0.0, 0.3e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(1.6e-6, 0.05, 0.1),
            bx(1.6e-6, 0.1000005, 0.2),
        ],
        [
            bx(0.0, -0.2, -0.1000005),
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, 0.1e-6, 0.5e-6),
            bx(2.4e-6, 0.0, 0.1),
        ],
        [
            bx(2.4e-6, -0.1, 0.0),
            bx(1.6e-6, -0.5e-6, -0.1e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
            bx(0.0, 0.1000005, 0.2),
        ],
    ] {
        assert!(super::padded_boxes(items.to_vec(), half).is_none());
        let mut rev = items;
        rev.reverse();
        assert!(super::padded_boxes(rev.to_vec(), half).is_none());
    }
}
