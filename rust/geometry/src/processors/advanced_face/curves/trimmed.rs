// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

use super::{parse_bspline_curve, sample_between, BSplineCurve, Refused};
use crate::curve_source::TrimBound;
use crate::math::tol;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// The trimmed curve from `Trim1` to `Trim2`, both included. A parameter is
/// evaluated on the curve, held to its domain; a point keeps its coordinates,
/// and the curve is followed from where it passes that point. A parameter the
/// file gives beside a selected point is not used: the two may disagree, and
/// the curve would run past its own end and back (#14574). An unusable basis
/// leaves the chord between two authored points, and nothing where only its
/// parameters could have placed the ends.
pub(in super::super) fn sample_bspline_trimmed(
    curve: &DecodedEntity,
    (first, second): (TrimBound, TrimBound),
    sense: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Vec<Point3<f64>>, Refused> {
    let Some(parsed) = parse_bspline_curve(curve, decoder)? else {
        return Ok(match (first, second) {
            (TrimBound::Point(first), TrimBound::Point(second)) => {
                vec![first.into(), second.into()]
            }
            _ => Vec::new(),
        });
    };
    let (lo, hi) = parsed.domain();
    let on_curve = |bound| match bound {
        TrimBound::Point(p) => (nearest_parameter(&parsed, &p.into()), p.into()),
        TrimBound::Parameter(t) => {
            let t = t.max(lo).min(hi);
            (t, parsed.at(t))
        }
    };
    let ((mut from, start), (mut to, end)) = (on_curve(first), on_curve(second));
    let closed = (parsed.at(lo) - parsed.at(hi)).norm() <= seam_gap(&parsed);
    if !closed && (from - to).abs() <= tol::TRIM_SPAN_MIN {
        return Ok(vec![start, end]); // Nothing lies between them.
    }
    // On a closed curve the seam is both ends of the domain: take the one the
    // sense walks from or to.
    if closed && (from > to) == sense {
        let (before, after) = if sense { (lo, hi) } else { (hi, lo) };
        if to == before {
            to = after;
        } else if from == after {
            from = before;
        }
    }
    let tolerance = quality.chord_tolerance(decoder.length_unit_scale());
    let range = Some((from, to));
    let mut points = sample_between(&parsed, &start, from <= to, range, quality, tolerance);
    points.push(end);
    Ok(points)
}

/// How far apart the two ends of a curve may be to be one seam.
fn seam_gap(parsed: &BSplineCurve) -> f64 {
    let first = parsed.control_points[0];
    let size = parsed
        .control_points
        .iter()
        .map(|p| (p - first).norm())
        .fold(0.0, f64::max);
    tol::ARC_COINCIDENT_REL * size
}

/// Where the curve passes `p`, or comes closest to it: the nearest of evenly
/// spaced samples, narrowed between its neighbours. An end of the domain is
/// returned exactly, and the first of two equally near places wins.
fn nearest_parameter(parsed: &BSplineCurve, p: &Point3<f64>) -> f64 {
    let (lo, hi) = parsed.domain();
    let off = |t: f64| (parsed.at(t) - p).norm_squared();
    let steps = (parsed.control_points.len() * 4).clamp(16, 4096);
    let grid = |i: usize| lo + (hi - lo) * (i as f64 / steps as f64);
    let mut best = (0, off(lo));
    for i in 1..=steps {
        let distance = off(grid(i));
        if distance < best.1 {
            best = (i, distance);
        }
    }
    let (mut a, mut b) = (
        grid(best.0.saturating_sub(1)),
        grid((best.0 + 1).min(steps)),
    );
    for _ in 0..64 {
        let third = (b - a) / 3.0;
        if off(a + third) <= off(b - third) {
            b -= third;
        } else {
            a += third;
        }
    }
    let t = 0.5 * (a + b);
    [lo, hi]
        .into_iter()
        .find(|end| (t - end).abs() <= tol::ARC_COINCIDENT_REL * (hi - lo))
        .unwrap_or(t)
}
