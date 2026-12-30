// SPDX-License-Identifier: MPL-2.0
//! Linear monotone triangle-strip stitchers for cylindrical and revolved faces
//! whose two rims (or two vertical generators) carry independent samples.

use std::f64::consts::{PI, TAU};

fn push_start_fan(
    bot: u32,
    top: u32,
    (mid_base, mid_len): (u32, usize),
    apex: u32,
    indices: &mut Vec<u32>,
) {
    let mut prev = bot;
    for k in 0..mid_len {
        let cur = mid_base + k as u32;
        indices.extend_from_slice(&[prev, apex, cur]);
        prev = cur;
    }
    indices.extend_from_slice(&[prev, apex, top]);
}

fn push_end_fan(
    bot: u32,
    top: u32,
    (mid_base, mid_len): (u32, usize),
    apex: u32,
    indices: &mut Vec<u32>,
) {
    let mut prev = bot;
    for k in 0..mid_len {
        let cur = mid_base + k as u32;
        indices.extend_from_slice(&[prev, cur, apex]);
        prev = cur;
    }
    indices.extend_from_slice(&[prev, top, apex]);
}

/// Stitch a partial cylindrical strip between `bottom_rim` (`0..nb`) and
/// `top_rim` (`nb..nb+nt`), replacing the start and end triangles with fans
/// along each vertical generator's own interior heights when present.
pub(super) fn stitch_partial_cylinder_strip(
    bottom_rim: &[(f64, f64)],
    top_rim: &[(f64, f64)],
    start_mid: (u32, usize),
    end_mid: (u32, usize),
    indices: &mut Vec<u32>,
) {
    let (nb, nt) = (bottom_rim.len(), top_rim.len());
    let b = |i: usize| i as u32;
    let t = |j: usize| (nb + j) as u32;

    let steps = (nb - 1) + (nt - 1);
    let (mut i, mut j) = (0usize, 0usize);
    for step in 0..steps {
        let advance_bottom = if i + 1 == nb {
            false
        } else if j + 1 == nt {
            true
        } else {
            bottom_rim[i + 1].0 <= top_rim[j + 1].0
        };
        let is_first = step == 0;
        let is_last = step + 1 == steps;
        if advance_bottom {
            if is_first && start_mid.1 > 0 {
                push_start_fan(b(0), t(0), start_mid, b(1), indices);
            } else if is_last && end_mid.1 > 0 {
                push_end_fan(b(nb - 1), t(nt - 1), end_mid, b(nb - 2), indices);
            } else {
                indices.extend_from_slice(&[b(i), b(i + 1), t(j)]);
            }
            i += 1;
        } else {
            if is_first && start_mid.1 > 0 {
                push_start_fan(b(0), t(0), start_mid, t(1), indices);
            } else if is_last && end_mid.1 > 0 {
                push_end_fan(b(nb - 1), t(nt - 1), end_mid, t(nt - 2), indices);
            } else {
                indices.extend_from_slice(&[b(i), t(j + 1), t(j)]);
            }
            j += 1;
        }
    }
}

/// Monotone triangle-strip stitch between two open chains of `(offset, angle)`
/// stations covering the same angular span.
pub(super) fn stitch_open_strip(
    lo_base: u32,
    lo_rim: &[(f64, f64)],
    hi_base: u32,
    hi_rim: &[(f64, f64)],
    indices: &mut Vec<u32>,
) {
    let (nl, nh) = (lo_rim.len(), hi_rim.len());
    let (mut i, mut j) = (0usize, 0usize);
    for _ in 0..(nl - 1) + (nh - 1) {
        let advance_lo = if i + 1 == nl {
            false
        } else if j + 1 == nh {
            true
        } else {
            lo_rim[i + 1].0 <= hi_rim[j + 1].0
        };
        let lo_i = lo_base + i as u32;
        let hi_j = hi_base + j as u32;
        if advance_lo {
            indices.extend_from_slice(&[lo_i, lo_i + 1, hi_j]);
            i += 1;
        } else {
            indices.extend_from_slice(&[lo_i, hi_j + 1, hi_j]);
            j += 1;
        }
    }
}

/// Monotone cyclic triangle-strip stitch between two closed rings of distinct
/// angles sorted ascending in `[0, TAU)`.
pub(super) fn stitch_cyclic_strip(
    lo_base: u32,
    lo_rim: &[(f64, f64)],
    hi_base: u32,
    hi_rim: &[(f64, f64)],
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
            indices.extend_from_slice(&[lo_v(i), lo_v(i + 1), hi_v(m)]);
            i += 1;
        } else {
            indices.extend_from_slice(&[lo_v(i), hi_v(m + 1), hi_v(m)]);
            m += 1;
        }
    }
}
