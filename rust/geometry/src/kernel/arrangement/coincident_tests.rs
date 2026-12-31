// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::coincident_planes;
use crate::kernel::arrangement::classify::{cross3, sub_f64};

/// A raw normal tilted `deg` degrees off +Z about the Y axis.
fn tilted(deg: f64) -> [f64; 3] {
    let r = deg.to_radians();
    [r.sin(), 0.0, r.cos()]
}

#[test]
fn parallel_and_antiparallel_faces_are_coincident_and_perpendicular_ones_are_not() {
    let z = [0.0, 0.0, 1.0];
    assert!(coincident_planes(z, [0.0, 0.0, 3.5]));
    assert!(coincident_planes(z, [0.0, 0.0, -0.25]));
    assert!(!coincident_planes(z, [1.0, 0.0, 0.0]));
    assert!(!coincident_planes(z, [0.0, -2.0, 0.0]));
}

#[test]
fn the_cutoff_is_45_degrees_and_independent_of_either_magnitude() {
    for s in [1.0e-8, 1.0, 1.0e8] {
        let z = [0.0, 0.0, s];
        assert!(coincident_planes(z, tilted(44.0)), "44° at scale {s}");
        assert!(!coincident_planes(z, tilted(46.0)), "46° at scale {s}");
        // #3353 `sweep_261`: the needle sits 58° off its covering face.
        assert!(!coincident_planes(z, tilted(58.0)), "58° at scale {s}");
    }
}

/// The kernel boundary accepts any finite `f32`, so the raw fourth-degree
/// products can over- or underflow; the exact power-of-two scaling must give
/// the same 45° verdict at every finite magnitude, including mixed ones.
#[test]
fn the_verdict_survives_magnitudes_where_the_raw_products_overflow_or_underflow() {
    let scale = |v: [f64; 3], s: f64| [v[0] * s, v[1] * s, v[2] * s];
    let x = [1.0, 0.0, 0.0];
    let z = [0.0, 0.0, 1.0];
    for s in [1.0e-160, 1.0e-100, 1.0e100, 1.0e160, f64::MAX / 4.0, f64::MIN_POSITIVE / 8.0] {
        let zs = scale(z, s);
        assert!(coincident_planes(zs, scale(z, s)), "parallel at scale {s:e}");
        assert!(coincident_planes(zs, scale(tilted(44.0), s)), "44° at scale {s:e}");
        assert!(!coincident_planes(zs, scale(tilted(46.0), s)), "46° at scale {s:e}");
        assert!(!coincident_planes(zs, scale(x, s)), "perpendicular at scale {s:e}");
        // one operand huge, the other tiny (where the reciprocal is finite)
        if (1.0 / s).is_finite() {
            assert!(coincident_planes(zs, scale(z, 1.0 / s)), "parallel, mixed scales {s:e}");
            assert!(!coincident_planes(zs, scale(x, 1.0 / s)), "perpendicular, mixed scales {s:e}");
        }
    }
    // The raw form fails exactly there, which is why the scaling exists.
    let raw = |a: [f64; 3], b: [f64; 3]| {
        let d = super::dot3(a, b);
        2.0 * d * d >= super::dot3(a, a) * super::dot3(b, b)
    };
    assert!(raw(scale(z, 1.0e160), scale(tilted(46.0), 1.0e160)), "inf >= inf");
    assert!(raw(scale(z, 1.0e-160), scale(x, 1.0e-160)), "0 >= 0");
}

#[test]
fn a_flush_cap_tilt_passes_and_a_zero_normal_keeps_the_old_path() {
    let z = [0.0, 0.0, 1.0];
    // #1007-class flush cap: the per-axis snap tilts a 0.2 m face by
    // < 1e-3 rad; that must stay a coincident face.
    assert!(coincident_planes(z, tilted(1.0e-3_f64.to_degrees())));
    // An exactly degenerate sub-triangle has no plane and is not re-decided
    // here (see the doc comment).
    assert!(coincident_planes([0.0, 0.0, 0.0], z));
}

/// Issue #4439: A's +Y face needle (the three vertices share their Y bit
/// for bit, so the raw normal is exactly along +Y — 23 µm × 1.04 m)
/// against B's +X face (raw normal `dy·dz` along +X). `dot == 0` exactly,
/// which the sign test alone read as "not co-oriented" and kept.
#[test]
fn the_4439_needle_is_not_coincident_with_the_perpendicular_face_it_hugs() {
    let p = [
        [7.483367919921875, 8.65240478515625, 2.1023867130279541],
        [7.483344554901123, 8.65240478515625, 3.145187377929688],
        [7.483367919921875, 8.65240478515625, 3.143897294998169],
    ];
    let n_needle = cross3(sub_f64(p[1], p[0]), sub_f64(p[2], p[0]));
    assert_eq!((n_needle[0], n_needle[2]), (0.0, 0.0));
    assert!(n_needle[1] != 0.0, "a 23 µm sliver has a plane of its own");
    let n_b_xmax = [19.44, 0.0, 0.0];
    assert!(!coincident_planes(n_needle, n_b_xmax));
    assert!(!coincident_planes(n_b_xmax, n_needle));
}
