// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which knots of a B-spline curve are one knot to the sampler's corner search.

use crate::math::tol;

/// `knots` with those a [`hair`] apart made equal, to the last of them: a
/// corner split into a sliver of a span is still one corner.
pub(super) fn merged_knots(knots: &[f64], degree: usize, weights: Option<&[f64]>) -> Vec<f64> {
    let mut merged = knots.to_vec();
    for i in (1..knots.len()).rev() {
        if knots[i] == knots[i - 1] || hair(knots, degree, weights, i) {
            merged[i - 1] = merged[i];
        }
    }
    merged
}

/// Whether knot `i` lies so close to the one before it that the curve hardly
/// moves between them. It runs along each leg of its control polygon over
/// `degree + 1` consecutive knots, so a gap within [`tol::KNOT_MERGE_EPS`] of
/// all such stretches around it holds that share of the legs. Weights speed
/// that up by at most the ratio between those of the `degree + 1` control
/// points in play there. A distance taken from the whole knot range merged a
/// peak between three close knots, and a fixed one depended on the scale of
/// the knots (#14262, #14732).
fn hair(knots: &[f64], degree: usize, weights: Option<&[f64]>, i: usize) -> bool {
    let first = i.saturating_sub(degree + 1);
    let near = weights.and_then(|weights| weights.get(first..i.min(weights.len()))).unwrap_or(&[]);
    let (least, most) = near.iter().fold((f64::INFINITY, 0.0), |(least, most): (f64, f64), &w| (least.min(w), most.max(w)));
    let gap = (knots[i] - knots[i - 1]).abs() * (most / least).max(1.0);
    let mut stretches = (i.saturating_sub(degree)..i).filter_map(|j| Some(knots.get(j + degree)? - knots[j]));
    degree > 0 && stretches.all(|stretch| gap < tol::KNOT_MERGE_EPS * stretch)
}

#[cfg(test)]
mod tests {
    use super::merged_knots;

    /// How many knots of `knots` times `scale` stand at each merged value.
    fn runs(knots: &[f64], scale: f64, degree: usize, weights: Option<&[f64]>) -> Vec<usize> {
        let knots: Vec<f64> = knots.iter().map(|knot| knot * scale).collect();
        merged_knots(&knots, degree, weights).chunk_by(|a, b| a == b).map(<[f64]>::len).collect()
    }

    /// #14732: how close two knots must be to count as one depended on the
    /// scale of the knots, above a range of 1.
    #[test]
    fn close_knots_merge_alike_at_any_scale() {
        for scale in [0.001, 1.0, 100.0, 1e6] {
            // A quadratic's corner, split by rounding.
            assert_eq!(runs(&[0.0, 0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0, 1.0], scale, 2, None), [3, 2, 3], "scale {scale}");
            // A quadratic runs along a whole leg between three knots.
            let close = [0.0, 0.0, 0.0, 0.3, 0.30000000002, 0.30000000004, 1.0, 1.0, 1.0];
            assert_eq!(runs(&close, scale, 2, None), [3, 1, 1, 1, 3], "scale {scale}");
            // A polyline runs along one between any two.
            assert_eq!(runs(&[0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0], scale, 1, None), [2, 1, 1, 2], "scale {scale}");
            // Unclamped ends stand on their own.
            assert_eq!(runs(&[0.0, 1.0, 2.0, 3.0, 4.0, 5.0], scale, 2, None), [1; 6], "scale {scale}");
        }
    }

    /// The gap is a share of 4e-11 of the range: weights decide by their ratios.
    #[test]
    fn weights_in_play_decide_what_merges() {
        let runs = |weights: &[f64]| runs(&[0.0, 0.0, 0.0, 0.5, 0.50000000002, 1.0, 1.0, 1.0], 1.0, 2, Some(weights)).len();
        assert_eq!(runs(&[1.0, 1.0, 0.8, 1.0, 1.0]), 3, "ordinary weights");
        assert_eq!(runs(&[1.0, 1.0, 1e6, 1.0, 1.0]), 4, "a heavy point in play");
        assert_eq!(runs(&[1e9, 1.0, 1.0, 1.0, 1.0]), 3, "a heavy point elsewhere");
    }

    /// Gaps as rounding leaves them are one knot, a real span is not.
    #[test]
    fn rounding_gaps_merge_and_real_spans_do_not() {
        for (gap, expected) in [(2e-13, 3), (5e-11, 3), (2e-10, 3), (2e-8, 3), (2e-4, 4)] {
            for scale in [1.0 / 256.0, 1.0, 256.0] {
                let knots = [0.0, 0.0, 0.0, 1.0, 1.0 + gap, 2.0, 2.0, 2.0];
                assert_eq!(runs(&knots, scale, 2, None).len(), expected, "gap {gap:e} times {scale}");
            }
        }
    }

    /// A merged knot stands at the last authored value, equal ones included.
    #[test]
    fn a_merged_knot_stands_at_the_last_of_its_knots() {
        let knots = [0.0, 0.0, 0.0, 0.0, 0.5, 0.5, 0.50000000002, 1.0, 1.0, 1.0, 1.0];
        assert_eq!(merged_knots(&knots, 3, None)[4..7], [0.50000000002; 3]);
    }
}
