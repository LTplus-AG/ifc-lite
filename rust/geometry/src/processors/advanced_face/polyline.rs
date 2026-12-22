// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Standalone curve -> polyline sampler used as the surface-of-revolution generator profile.

use crate::curve_source::{trim_bound, CartesianTrimRead, TrimBound};
use crate::math::tol;
use crate::trimmed_curve::TrimSelectors;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

use super::conics::{Conic, Span};
use super::curves::{
    resolve_present, sample_bspline_curve_polyline, sample_bspline_trimmed, trim_parameter_range,
    Refused,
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
        return Conic::Circle.sample(curve, decoder, quality, Span::Full);
    }
    if kind == "IFCPOLYLINE" {
        let refs = match curve.attr(slot::IfcPolyline::POINTS).and_then(|a| a.as_list()) {
            Some(r) => r,
            None => return Ok(Vec::new()),
        };
        return polyline_points(refs, decoder);
    }
    if kind == "IFCELLIPSE" {
        return Conic::Ellipse.sample(curve, decoder, quality, Span::Full);
    }
    if kind == "IFCTRIMMEDCURVE" {
        let Some(basis) = resolve_present(curve.attr(slot::IfcTrimmedCurve::BASIS_CURVE), decoder)? else {
            return Ok(Vec::new());
        };
        if let Some(points) = sample_trimmed(curve, &basis, decoder, quality)? {
            return Ok(points);
        }
        return sample_curve_polyline_guarded(&basis, decoder, quality, depth + 1, visited);
    }
    Ok(Vec::new())
}

/// An `IfcTrimmedCurve` between its two bounds, from `Trim1` to `Trim2`
/// whatever `SenseAgreement` says (IFC4.3 `IfcTrimmedCurve`; on a line .F. only
/// states that the parameter decreases). `None` for a basis without a
/// parametrisation here, or without both bounds: the caller samples the basis.
///
/// `Trim1` and `Trim2` hold a point, a parameter or both. Sampling the basis
/// where only parameters are given drew a full circle for an arc, and for a
/// line its `IfcVector`, whose magnitude is a tool-emitted unit length (e.g.
/// Revit's 0.3048 = 1 ft) unrelated to the trimmed extent (#14574).
fn sample_trimmed(
    curve: &DecodedEntity,
    basis: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Option<Vec<Point3<f64>>>, Refused> {
    let trims = TrimSelectors::read(curve);
    let mut bound = |attr| {
        trim_bound(
            attr,
            trims.cartesian,
            CartesianTrimRead::CanonicalLeaf,
            decoder,
        )
        .map_err(|_| Refused)
    };
    let (Some(first), Some(second)) = (bound(trims.first)?, bound(trims.second)?) else {
        return Ok(None);
    };
    Ok(Some(match basis.ifc_type {
        IfcType::IfcCircle => Conic::Circle.sample(
            basis,
            decoder,
            quality,
            Span::Trimmed(first, second, trims.sense),
        )?,
        IfcType::IfcEllipse => Conic::Ellipse.sample(
            basis,
            decoder,
            quality,
            Span::Trimmed(first, second, trims.sense),
        )?,
        IfcType::IfcLine => {
            let (origin, v) = match (first, second) {
                // Two points are the segment; the basis adds nothing.
                (TrimBound::Point(_), TrimBound::Point(_)) => Default::default(),
                _ => line_basis(basis, decoder)?,
            };
            let ends = [first, second].map(|bound| Point3::from(bound.on_line(origin, v)));
            if !ends.iter().flat_map(|p| p.iter()).all(|c| c.is_finite()) {
                return Err(Refused);
            }
            ends.to_vec()
        }
        IfcType::IfcBSplineCurveWithKnots | IfcType::IfcRationalBSplineCurveWithKnots => {
            let range = trim_parameter_range(curve); // Parameter trims bound it, as in `edge_loop`.
            sample_bspline_trimmed(basis, (first, second), trims.sense, range, decoder, quality)?
        }
        _ => return Ok(None),
    }))
}

/// An `IfcLine` as the segment from its point along its vector.
fn sample_line(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Vec<Point3<f64>>, Refused> {
    let (origin, v) = line_basis(curve, decoder)?;
    let end = Point3::from(TrimBound::Parameter(1.0).on_line(origin, v));
    // A magnitude that carries the end past f64 range draws no segment.
    if !end.iter().all(|c| c.is_finite()) {
        return Err(Refused);
    }
    Ok(vec![origin.into(), end])
}

/// An `IfcLine`'s point and its vector, magnitude included. Stricter than the
/// profile reader (`mesh_line_basis`): a direction that does not read refuses
/// the line rather than running it along +X (#7779).
fn line_basis(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<([f64; 3], [f64; 3]), Refused> {
    let origin = decoder
        .point3_at(curve, slot::IfcLine::PNT.index())
        .map_err(|_| Refused)?
        .ok_or(Refused)?;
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
    Ok((origin, (dir * mag).into()))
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
