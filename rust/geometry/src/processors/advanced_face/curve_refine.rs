// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Halving one span of a B-spline edge's samples until its chord follows it,
//! plus shared curve-search helpers kept out-of-line on `wasm32`.

use super::curve_breaks::chord_distance;
use super::curves::BSplineCurve;
use crate::Point3;

/// Chord tolerance and angular turn threshold for curve refinement.
#[derive(Clone, Copy)]
pub(super) struct ChordRule {
    pub(super) tolerance: f64,
    pub(super) turn_ratio: f64,
}

impl ChordRule {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn off_chord(self, p: &Point3<f64>, a: &Point3<f64>, b: &Point3<f64>) -> bool {
        let sagitta = chord_distance(p, a, b);
        sagitta > self.tolerance && sagitta > self.turn_ratio * (b - a).norm()
    }
}

/// First index in sorted `samples` with `sample >= x`. Shared so `wasm32`
/// emits one binary search rather than per-closure copies.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn lower_bound(samples: &[f64], x: f64) -> usize {
    samples.partition_point(|&t| t < x)
}

/// First index in sorted `samples` with `sample > x`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn upper_bound(samples: &[f64], x: f64) -> usize {
    samples.partition_point(|&t| t <= x)
}

/// Emit the right end of each accepted chord in increasing parameter order.
/// Depth is bounded by log2(MAX_BSPLINE_EDGE_SEGMENTS * density), at most
/// nine subdivisions on a path. No file references are followed here.
/// `mid` is the span's middle sample when its parent already evaluated it.
///
/// A middle on the chord is not yet a straight span: an S has one too. The
/// curve's distance from the chord is a polynomial of its degree between two
/// knots, 0 at both ends, so `degree - 1` probes on the chord settle it. That
/// many are taken up to degree 5, and never more than four.
/// Across a knot no number does; there the quarters and one point off every
/// halving, which a periodic curve cannot all put on its axis, are tested.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn refine_span(
    curve: &BSplineCurve,
    lo: (f64, Point3<f64>),
    hi: (f64, Point3<f64>),
    mid: Option<(f64, Point3<f64>)>,
    depth: u32,
    rule: ChordRule,
    emit: &mut impl FnMut(f64, Point3<f64>),
) {
    if depth > 0 {
        let probe = |t: f64| (t, curve.at(t));
        let off = |p: &(f64, Point3<f64>)| rule.off_chord(&p.1, &lo.1, &hi.1);
        let mid = mid.unwrap_or_else(|| probe(f64::midpoint(lo.0, hi.0)));
        let (mut left, mut right) = (None, None);
        let mut split = off(&mid);
        // With one level left the halves could not follow the bend.
        if !split && depth > 1 {
            let next = upper_bound(&curve.knots, lo.0);
            let across = curve.knots.get(next).is_some_and(|&k| k < hi.0);
            let more = if across { 3 } else { curve.degree.saturating_sub(2) };
            if more > 0 {
                left = Some(probe(f64::midpoint(lo.0, mid.0)));
                split = left.as_ref().is_some_and(off);
            }
            if more > 1 && !split {
                right = Some(probe(f64::midpoint(mid.0, hi.0)));
                split = right.as_ref().is_some_and(off);
            }
            if more > 2 && !split {
                split = off(&probe(lo.0 + 0.382 * (hi.0 - lo.0)));
            }
        }
        if split {
            refine_span(curve, lo, mid, left, depth - 1, rule, emit);
            refine_span(curve, mid, hi, right, depth - 1, rule, emit);
            return;
        }
    }
    emit(hi.0, hi.1);
}
