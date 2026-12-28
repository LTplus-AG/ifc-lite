// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A B-spline segment of an area profile's curve (#14115). An edge the
//! sampler cannot follow degrades to a chord between its vertices; a profile
//! doing so would enclose another area, so here it is refused.

use super::bspline_budget::{curve_visits, note_curve_capped};
use super::curve_breaks::{chord_distance, chord_test, turns_at, turns_past};
use super::curves::{parse_bspline_curve, parse_curve_knots, sample_whole, BSplineCurve};
use super::knot_merge::merged_knots;
use crate::math::tol;
use crate::{Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for a profile, both ends included, with the sampler the
/// surface-of-revolution profile and composite edges use.
///
/// Refused: a degree or point count past its bound, too few points, knots
/// that do not fit them, data that does not resolve, a curve with a point
/// that is not finite, and one with more corners than one sampled curve can
/// keep whose outline cuts one off. Below `Medium` such a curve is sampled
/// again at `Medium`, which keeps more. `spend` charges the profile's
/// traversal budget with the work of each sampling, the first before any
/// control point is read; a refusal there, or for lost corners, is reported
/// through `take_curve_capped`, like the other bounds.
pub(crate) fn sample_bspline_profile_curve(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    spend: impl Fn(u32) -> Result<()>,
) -> Result<Vec<Point3<f64>>> {
    let degree = curve.attr(slot::IfcBSplineCurve::DEGREE).and_then(|a| a.as_float()).unwrap_or(3.0) as usize;
    let points = curve.attr(slot::IfcBSplineCurve::CONTROL_POINTS_LIST).and_then(|a| a.as_list()).map_or(0, <[_]>::len);
    let charge = || spend(curve_visits(degree, points)).inspect_err(|_| note_curve_capped());
    let refused = || Error::geometry(format!("B-spline curve #{} does not describe a profile segment", curve.id));
    charge()?;
    let parsed = parse_bspline_curve(curve, decoder)
        .ok()
        .flatten()
        .filter(|parsed| has_consistent_knots(parsed) && has_positive_multiplicities(curve))
        .ok_or_else(refused)?;
    let mut outline = sample_whole(&parsed, decoder, quality, true);
    let medium = TessellationQuality::Medium;
    if parsed.over_cap() && quality.density_factor() < medium.density_factor() {
        charge()?;
        outline = sample_whole(&parsed, decoder, medium, true);
    }
    if parsed.over_cap() && !keeps_corners(&parsed, &outline, medium.chord_tolerance(decoder.length_unit_scale())) {
        note_curve_capped();
        return Err(refused());
    }
    if outline.len() < 2 || parsed.overflowed() {
        return Err(refused());
    }
    Ok(outline)
}

/// Whether `outline` passes every corner of `curve`, in order. At a knot of
/// multiplicity `degree` the curve passes through a control point, and turns
/// there when its control polygon does; which knots are one is the sampler's own
/// rule ([`merged_knots`]). A turn no sharper than one segment's
/// may be chorded as the sampler chords an arc ([`chord_test`]); a sharper one
/// must be within `tolerance`, however long the chord: the teeth of a zigzag
/// are small beside a chord over many of them. Both lists are walked once.
fn keeps_corners(curve: &BSplineCurve, outline: &[Point3<f64>], tolerance: f64) -> bool {
    let (p, points) = (curve.degree, &curve.control_points);
    let knots = merged_knots(&curve.knots, p, curve.weights.as_deref());
    let off_chord = chord_test(tolerance, TessellationQuality::Medium);
    let sharp = tol::EDGE_SEGMENT_ANGLE.tan();
    let mut chords = outline.windows(2).peekable();
    (1..points.len() - 1).filter(|&i| knots[i + p] == knots[i + 1] && turns_at(points, i)).all(|i| {
        let (at, is_sharp) = (&points[i], turns_past(points, i, sharp));
        let cut = |chord: &&[Point3<f64>]| {
            if is_sharp { chord_distance(at, &chord[0], &chord[1]) > tolerance } else { off_chord(at, &chord[0], &chord[1]) }
        };
        while chords.next_if(cut).is_some() {}
        chords.peek().is_some()
    })
}

/// Whether every authored knot counts at least once, the same rule: expanding
/// the vector drops one that does not, so its absence shows nowhere else.
fn has_positive_multiplicities(curve: &DecodedEntity) -> bool {
    matches!(parse_curve_knots(curve), Ok(Some((multiplicities, _))) if multiplicities.iter().all(|&count| count > 0))
}

/// Whether the knots describe one connected curve over the control points,
/// the rule of `IfcConstraintsParamBSpline`: `points + degree + 1` of them,
/// none decreasing, at most `degree + 1` equal at either end and `degree`
/// between, and a domain that is not empty. Other knots still
/// sample to something, but not to the authored curve.
fn has_consistent_knots(curve: &BSplineCurve) -> bool {
    let (p, n, knots) = (curve.degree, curve.control_points.len(), &curve.knots);
    p >= 1
        && knots.len() == n + p + 1
        && knots.windows(2).all(|pair| pair[0] <= pair[1])
        && (1..n).all(|i| knots[i] < knots[i + p])
        && knots[p] < knots[n]
}
