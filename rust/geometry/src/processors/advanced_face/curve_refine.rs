// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Halving one span of a B-spline edge's samples until its chord follows it.

use super::curve_breaks::probe_valid;
use super::curves::BSplineCurve;
use crate::Point3;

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
pub(super) fn refine_span(
    curve: &BSplineCurve,
    lo: (f64, Point3<f64>),
    hi: (f64, Point3<f64>),
    mid: Option<(f64, Point3<f64>)>,
    depth: u32,
    off_chord: &impl Fn(&Point3<f64>, &Point3<f64>, &Point3<f64>) -> bool,
    emit: &mut impl FnMut(f64, Point3<f64>),
) {
    if depth > 0 {
        let probe = |t: f64| probe_valid(&curve.knots, t).then(|| (t, curve.at(t)));
        let off = |p: &(f64, Point3<f64>)| off_chord(&p.1, &lo.1, &hi.1);
        if let Some(mid) = mid.or_else(|| probe(f64::midpoint(lo.0, hi.0))) {
            let (mut left, mut right) = (None, None);
            let mut split = off(&mid);
            // With one level left the halves could not follow the bend.
            if !split && depth > 1 {
                let next = curve.knots.partition_point(|&k| k <= lo.0);
                let across = curve.knots.get(next).is_some_and(|&k| k < hi.0);
                let more = if across { 3 } else { curve.degree.saturating_sub(2) };
                if more > 0 {
                    left = probe(f64::midpoint(lo.0, mid.0));
                    split = left.as_ref().is_some_and(off);
                }
                if more > 1 && !split {
                    right = probe(f64::midpoint(mid.0, hi.0));
                    split = right.as_ref().is_some_and(off);
                }
                if more > 2 && !split {
                    split = probe(lo.0 + 0.382 * (hi.0 - lo.0)).as_ref().is_some_and(off);
                }
            }
            if split {
                refine_span(curve, lo, mid, left, depth - 1, off_chord, emit);
                refine_span(curve, mid, hi, right, depth - 1, off_chord, emit);
                return;
            }
        }
    }
    emit(hi.0, hi.1);
}
