// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Standalone curve -> polyline sampler used as the surface-of-revolution generator profile.

use crate::math::tol;
use crate::{scale_segments, Point3, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

use super::conics::{read_axis2_placement_frame, sample_circle_edge_curve, sample_ellipse_edge_curve};
use super::curves::{
    resolve_present, sample_bspline_curve_polyline,
    sample_bspline_edge_curve_range, trim_parameter_range, Refused,
};

/// Sample points along a curve in 3D. Currently handles `IfcLine`, `IfcCircle`,
/// `IfcEllipse`, `IfcPolyline`, `IfcTrimmedCurve` and `IfcBSplineCurveWithKnots`.
/// Returns a polyline that approximates the curve, used as the generator
/// profile for surfaces of revolution and for composite-curve segments.
///
/// `Err(Refused)` is a curve whose authored points do not resolve (#7687,
/// PROC-S21); `Ok` and empty is a curve this sampler does not support. A
/// composite edge refuses its loop on the former and bridges the latter, and
/// a surface of revolution refuses its face on the former and falls back to
/// its planar boundary on the latter.
pub(super) fn try_sample_curve_polyline(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Vec<Point3<f64>>, Refused> {
    let mut visited = std::collections::HashSet::new();
    sample_curve_polyline_guarded(curve, decoder, quality, 0, &mut visited)
}

/// Longest `IfcTrimmedCurve.BasisCurve` chain the sampler will follow.
///
/// The visited set below stops CYCLES; this stops LENGTH. They are not
/// interchangeable: a chain of 200k distinct trimmed curves makes every
/// `visited.insert` succeed, so the set never fires and the recursion consumes
/// one stack frame per file-supplied entity until the process aborts. A file
/// with no cycle at all reaches the same crash, and a chain is as easy to
/// author as a loop.
///
/// 32 matches the mapped-item bound used elsewhere for file-driven chains.
/// Real trimming nests one or two levels.
const MAX_BASIS_CURVE_DEPTH: u32 = 32;

/// `IfcTrimmedCurve.BasisCurve` may itself be an `IfcTrimmedCurve`, and the
/// reference comes from the file, so `#10=IFCTRIMMEDCURVE(#10,...)` — a single
/// self-referential entity — recursed forever. A Rust stack overflow ABORTS
/// rather than raising a catchable panic, so nothing downstream could turn it
/// into a load error, and this is reached by any `IfcAdvancedBrep` with a
/// composite edge curve (#2866).
///
/// Both a visited set and a depth cap, because they bound different things:
/// the set stops cycles (and any future fan-out, which the single tail call
/// here does not have today but which nothing enforces), the cap stops a long
/// ACYCLIC chain, where every insert succeeds and the set never fires.
///
/// It is global to one top-level sample, not path-scoped: the result is a pure
/// function of (curve, quality), so a curve already being sampled cannot yield
/// a different polyline further down, and the delegation returns rather than
/// accumulating.
fn sample_curve_polyline_guarded(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    depth: u32,
    visited: &mut std::collections::HashSet<u32>,
) -> Result<Vec<Point3<f64>>, Refused> {
    if depth >= MAX_BASIS_CURVE_DEPTH || !visited.insert(curve.id) {
        return Ok(Vec::new());
    }
    use std::f64::consts::TAU;
    let kind = curve.ifc_type.as_str().to_uppercase();
    // The rational variant shares attributes 0-7 with the plain one and adds
    // WeightsData, which `parse_bspline_curve` reads (#7750).
    if kind == "IFCBSPLINECURVEWITHKNOTS" || kind == "IFCRATIONALBSPLINECURVEWITHKNOTS" {
        return sample_bspline_curve_polyline(curve, decoder, quality);
    }
    if kind == "IFCLINE" {
        return sample_line(curve, decoder);
    }
    if kind == "IFCCIRCLE" {
        let radius = curve.real_at(slot::IfcCircle::RADIUS).unwrap_or(0.0);
        if radius <= 0.0 {
            return Ok(Vec::new());
        }
        let Some(placement) = resolve_present(curve.attr(slot::IfcCircle::POSITION), decoder)? else {
            return Ok(Vec::new());
        };
        let (center, axis_z, axis_x) = read_axis2_placement_frame(&placement, decoder)?;
        let axis_y = axis_z.cross(&axis_x);
        let n = scale_segments(24, 8, 96, quality);
        return Ok((0..=n)
            .map(|i| {
                let a = TAU * (i as f64) / (n as f64);
                center + axis_x * (radius * a.cos()) + axis_y * (radius * a.sin())
            })
            .collect());
    }
    if kind == "IFCPOLYLINE" {
        let refs = match curve.attr(slot::IfcPolyline::POINTS).and_then(|a| a.as_list()) {
            Some(r) => r,
            None => return Ok(Vec::new()),
        };
        return polyline_points(refs, decoder);
    }
    if kind == "IFCELLIPSE" {
        let r1 = curve.real_at(slot::IfcEllipse::SEMI_AXIS1).unwrap_or(0.0);
        let r2 = curve.real_at(slot::IfcEllipse::SEMI_AXIS2).unwrap_or(0.0);
        if r1 <= 0.0 || r2 <= 0.0 {
            return Ok(Vec::new());
        }
        let Some(placement) = resolve_present(curve.attr(slot::IfcEllipse::POSITION), decoder)? else {
            return Ok(Vec::new());
        };
        let (center, axis_z, axis_x) = read_axis2_placement_frame(&placement, decoder)?;
        let axis_y = axis_z.cross(&axis_x);
        let n = scale_segments(24, 8, 96, quality);
        return Ok((0..=n)
            .map(|i| {
                let a = TAU * (i as f64) / (n as f64);
                center + axis_x * (r1 * a.cos()) + axis_y * (r2 * a.sin())
            })
            .collect());
    }
    if kind == "IFCTRIMMEDCURVE" {
        let Some(basis) = resolve_present(curve.attr(slot::IfcTrimmedCurve::BASIS_CURVE), decoder)? else {
            return Ok(Vec::new());
        };
        let basis_kind = basis.ifc_type.as_str().to_uppercase();
        let sense = curve.logical_at(slot::IfcTrimmedCurve::SENSE_AGREEMENT).unwrap_or(true);

        let mut read_trim_point = |trim| -> Result<Option<Point3<f64>>, Refused> {
            let Some(list) = curve.list_at(trim) else {
                return Ok(None);
            };
            for value in list {
                if let Some(id) = value.as_entity_ref() {
                    let [x, y, z] = decoder.point3(id).map_err(|_| Refused)?;
                    return Ok(Some(Point3::new(x, y, z)));
                }
            }
            Ok(None)
        };

        let p1 = read_trim_point(slot::IfcTrimmedCurve::TRIM1)?;
        let p2 = read_trim_point(slot::IfcTrimmedCurve::TRIM2)?;

        if basis_kind == "IFCCIRCLE" || basis_kind == "IFCELLIPSE" {
            if let (Some(p_start), Some(p_end)) = (p1, p2) {
                if basis_kind == "IFCELLIPSE" && !ellipse_is_drawable(&basis, decoder)? {
                    return Ok(Vec::new());
                }
                // Edge-loop callers consume `start..pre_end` and rely on the
                // *next* edge to add the end vertex. When this helper is used
                // standalone (e.g. as a surface-of-revolution generator
                // profile) we have to append the terminal point ourselves so
                // the polyline isn't truncated by one segment.
                // Per CodeRabbit feedback on PR #605. An ellipse trims the
                // same way; falling through drew its whole 360° outline.
                let sample = if basis_kind == "IFCCIRCLE" { sample_circle_edge_curve } else { sample_ellipse_edge_curve };
                let mut pts = sample(&basis, &p_start, &p_end, sense, decoder, quality)?;
                pts.push(p_end);
                return Ok(pts);
            }
        }
        if basis_kind == "IFCBSPLINECURVEWITHKNOTS" || basis_kind == "IFCRATIONALBSPLINECURVEWITHKNOTS" {
            if let Some(p_start) = p1 {
                let range = trim_parameter_range(curve); // Parameter trims bound it, as in `edge_loop`.
                let mut pts = sample_bspline_edge_curve_range(&basis, &p_start, sense, range, decoder, quality)?;
                pts.extend(p2);
                return Ok(pts);
            }
        }
        if basis_kind == "IFCLINE" {
            // A trimmed line is just the segment between its two cartesian trim
            // points. Falling through to `sample_curve_polyline(&basis)` below
            // would discard Trim1/Trim2 and sample the *raw* IfcLine, whose
            // IfcVector magnitude is a tool-emitted unit length (e.g. Revit's
            // 0.3048 = 1 ft) wholly unrelated to the trimmed extent. For a
            // surface-of-revolution generator profile that inflates the
            // revolved radius/extent ~50-70x (light-fixture #189538 hull 9.5x,
            // proxy #209435 hull 3.2x in ISSUE_159).
            if let (Some(p_start), Some(p_end)) = (p1, p2) {
                return Ok(if sense {
                    vec![p_start, p_end]
                } else {
                    vec![p_end, p_start]
                });
            }
        }
        return sample_curve_polyline_guarded(&basis, decoder, quality, depth + 1, visited);
    }
    Ok(Vec::new())
}

/// An `IfcLine` as the segment from its point along its vector.
fn sample_line(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Vec<Point3<f64>>, Refused> {
    let [x, y, z] = decoder
        .point3_at(curve, slot::IfcLine::PNT.index())
        .map_err(|_| Refused)?
        .ok_or(Refused)?;
    let start = Point3::new(x, y, z);
    let vector = resolve_present(curve.attr(slot::IfcLine::DIR), decoder)?.ok_or(Refused)?;
    if !vector.ifc_type.as_str().eq_ignore_ascii_case("IFCVECTOR") {
        return Err(Refused);
    }
    let [x, y, z] = decoder
        .direction3_at(&vector, slot::IfcVector::ORIENTATION.index())
        .map_err(|_| Refused)?
        .ok_or(Refused)?;
    // Ratios whose squared length overflows are rescaled first: normalised
    // raw, `(1e200, 0, 0)` divides by an infinite norm into a zero vector
    // and the line collapses onto its start point.
    let dir = nalgebra::Vector3::from(crate::math::v3::unoverflowed([x, y, z]))
        .try_normalize(tol::DIRECTION_MIN_LEN).ok_or(Refused)?;
    let mag = vector.real_at(slot::IfcVector::MAGNITUDE).unwrap_or(1.0);
    let end = start + dir * mag;
    // A magnitude that carries the end past f64 range draws no segment.
    if !(end.x.is_finite() && end.y.is_finite() && end.z.is_finite()) {
        return Err(Refused);
    }
    Ok(vec![start, end])
}

/// Whether an `IfcEllipse` has the positive semi-axes and the placement it
/// is drawn from. The standalone branch draws nothing without them; trimmed,
/// the edge sampler's one-point fallback plus the end trim drew a chord.
fn ellipse_is_drawable(ellipse: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<bool, Refused> {
    let r1 = ellipse.real_at(slot::IfcEllipse::SEMI_AXIS1).is_some_and(|r| r > 0.0);
    let r2 = ellipse.real_at(slot::IfcEllipse::SEMI_AXIS2).is_some_and(|r| r > 0.0);
    Ok(r1 && r2 && resolve_present(ellipse.attr(slot::IfcEllipse::POSITION), decoder)?.is_some())
}

/// The points of an `IfcPolyline` (or any point-reference list), in order.
/// A reference that does not resolve to coordinates refuses the whole list
/// (#7687, PROC-S21): skipping it draws a polyline one vertex short.
pub(super) fn polyline_points(
    refs: &[ifc_lite_core::AttributeValue],
    decoder: &mut EntityDecoder,
) -> Result<Vec<Point3<f64>>, Refused> {
    refs.iter()
        .map(|r| {
            let [x, y, z] = decoder.point3(r.as_entity_ref()?).ok()?;
            Some(Point3::new(x, y, z))
        })
        .collect::<Option<Vec<_>>>()
        .ok_or(Refused)
}

#[cfg(test)]
#[path = "polyline_cycle_tests.rs"]
mod polyline_cycle_tests;

#[cfg(test)]
#[path = "polyline_leaf_tests.rs"]
mod leaf_tests;
