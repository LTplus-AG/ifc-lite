// SPDX-License-Identifier: MPL-2.0
//! Linear monotone triangle-strip stitchers for cylindrical and revolved faces
//! whose two rims (or two vertical generators) carry independent samples.

use std::f64::consts::{PI, TAU};

/// Append one triangle. Every stitcher shares this one growth path on wasm.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors::advanced_face) fn push_tri(
    indices: &mut Vec<u32>,
    a: u32,
    b: u32,
    c: u32,
) {
    indices.extend_from_slice(&[a, b, c]);
}

/// Fan from `apex` over one vertical generator, from its foot over its own
/// interior samples to its head. The `end` generator runs the other way round.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_fan(
    (foot, head): (u32, u32),
    (mid_base, mid_len): (u32, usize),
    apex: u32,
    end: bool,
    indices: &mut Vec<u32>,
) {
    let mut prev = foot;
    for k in 0..=mid_len {
        let cur = if k < mid_len {
            mid_base + k as u32
        } else {
            head
        };
        if end {
            push_tri(indices, prev, cur, apex);
        } else {
            push_tri(indices, prev, apex, cur);
        }
        prev = cur;
    }
}

/// Monotone triangle-strip stitch between two open chains of `(offset, angle)`
/// stations covering the same angular span. The first and last triangle become
/// fans along the vertical generators that carry interior samples, each given
/// as its first vertex and its count.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors::advanced_face) fn stitch_open_strip(
    (lo_base, lo_rim): (u32, &[(f64, f64)]),
    (hi_base, hi_rim): (u32, &[(f64, f64)]),
    start_mid: (u32, usize),
    end_mid: (u32, usize),
    indices: &mut Vec<u32>,
) {
    let (nl, nh) = (lo_rim.len(), hi_rim.len());
    let steps = (nl - 1) + (nh - 1);
    let (mut i, mut j) = (0usize, 0usize);
    for step in 0..steps {
        let advance_lo = if i + 1 == nl {
            false
        } else if j + 1 == nh {
            true
        } else {
            lo_rim[i + 1].0 <= hi_rim[j + 1].0
        };
        let (lo, hi) = (lo_base + i as u32, hi_base + j as u32);
        // The station stepped to, and the one it leaves behind on that rim.
        let (next, left) = if advance_lo {
            i += 1;
            (lo + 1, lo)
        } else {
            j += 1;
            (hi + 1, hi)
        };
        if step == 0 && start_mid.1 > 0 {
            push_fan((lo, hi), start_mid, next, false, indices);
        } else if step + 1 == steps && end_mid.1 > 0 {
            let ends = (lo_base + nl as u32 - 1, hi_base + nh as u32 - 1);
            push_fan(ends, end_mid, left, true, indices);
        } else {
            push_tri(indices, lo, next, hi);
        }
    }
}

/// Triangulate between two parallel lines of `(place, vertex)` stations in
/// increasing order. The shorter new diagonal has the smaller difference in
/// place. Advance exactly one side per triangle, the left one on a tie.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors::advanced_face) fn join(
    left: &[(f64, u32)],
    right: &[(f64, u32)],
    indices: &mut Vec<u32>,
) {
    let (mut i, mut j) = (0usize, 0usize);
    while i + 1 < left.len() || j + 1 < right.len() {
        let (a, b) = (left[i], right[j]);
        let advance_left = match (left.get(i + 1), right.get(j + 1)) {
            (Some(x), Some(y)) => (x.0 - b.0).abs() <= (a.0 - y.0).abs(),
            (x, _) => x.is_some(),
        };
        let tip = if advance_left {
            i += 1;
            left[i].1
        } else {
            j += 1;
            right[j].1
        };
        push_tri(indices, a.1, b.1, tip);
    }
}

/// Monotone cyclic triangle-strip stitch between two closed rings of distinct
/// angles sorted ascending in `[0, TAU)`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn stitch_cyclic_strip(
    (lo_base, lo_rim): (u32, &[(f64, f64)]),
    (hi_base, hi_rim): (u32, &[(f64, f64)]),
    indices: &mut Vec<u32>,
) {
    let (nl, nh) = (lo_rim.len(), hi_rim.len());
    let b0 = lo_rim[0].1;
    let signed_diff = |a: f64| {
        let mut d = a - b0;
        if d > PI {
            d -= TAU;
        } else if d <= -PI {
            d += TAU;
        }
        d
    };
    let mut j0 = 0usize;
    let mut best_d = signed_diff(hi_rim[0].1);
    for (j, &(_, a)) in hi_rim.iter().enumerate().skip(1) {
        let d = signed_diff(a);
        if d.abs() < best_d.abs() {
            j0 = j;
            best_d = d;
        }
    }
    let t0 = hi_rim[j0].1;
    let ub = |i: usize| if i < nl { lo_rim[i].1 - b0 } else { TAU };
    let ut = |m: usize| {
        if m == nh {
            best_d + TAU
        } else {
            let raw = hi_rim[(j0 + m) % nh].1;
            let unwrapped = if j0 + m < nh { raw } else { raw + TAU };
            best_d + (unwrapped - t0)
        }
    };
    let lo_v = |i: usize| lo_base + (i % nl) as u32;
    let hi_v = |m: usize| hi_base + ((j0 + m) % nh) as u32;

    let (mut i, mut m) = (0usize, 0usize);
    for _ in 0..(nl + nh) {
        let advance_lo = if i == nl {
            false
        } else if m == nh {
            true
        } else {
            ub(i + 1) <= ut(m + 1)
        };
        if advance_lo {
            push_tri(indices, lo_v(i), lo_v(i + 1), hi_v(m));
            i += 1;
        } else {
            push_tri(indices, lo_v(i), hi_v(m + 1), hi_v(m));
            m += 1;
        }
    }
}
