// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline under an `IfcTrimmedCurve`, sampled on its own.

use super::{parse_bspline_curve, sample_between, Refused};
use crate::curve_source::TrimBound;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// The trimmed curve from `Trim1` to `Trim2`, both included. A parameter is
/// evaluated on the curve, held to its domain; `range` bounds the samples
/// between the ends. An unusable basis leaves the chord between two authored
/// points, and nothing where only its parameters could have placed the ends.
pub(in super::super) fn sample_bspline_trimmed(
    curve: &DecodedEntity,
    (first, second): (TrimBound, TrimBound),
    sense: bool,
    range: Option<(f64, f64)>,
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
    let at = |bound| match bound {
        TrimBound::Point(p) => p.into(),
        TrimBound::Parameter(t) => parsed.at(t.max(lo).min(hi)),
    };
    let tolerance = quality.chord_tolerance(decoder.length_unit_scale());
    let mut points = sample_between(&parsed, &at(first), sense, range, quality, tolerance);
    points.push(at(second));
    Ok(points)
}
