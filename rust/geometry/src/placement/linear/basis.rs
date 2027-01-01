// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Basis-curve caching and bounded sampling for `IfcLinearPlacement` (#859, #15022).

use crate::placement::{sampled, PlacementError, PlacementResult};
use crate::alignment::station::{
    admit_station, ellipse_arc_length, ellipse_local_sample, AuthoredDomain, StationCurve,
};
use crate::math::tol;
use crate::processors::diagnostic_capture::{capture, restore};
use crate::construction::ConstructionReports;
use crate::profiles::ProfileProcessor;
use crate::{Point3, TessellationQuality, Vector3};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

pub(crate) enum BasisSample {
    Sample((Point3<f64>, Vector3<f64>)),
    OutOfRange,
    Unresolvable,
}

enum CachedLinearBasis {
    Unavailable,
    Gradient(StationCurve),
    Line {
        origin: Point3<f64>,
        tangent: Vector3<f64>,
    },
    Circle {
        center: Point3<f64>,
        x_axis: Vector3<f64>,
        y_axis: Vector3<f64>,
        radius: f64,
    },
    Ellipse {
        center: Point3<f64>,
        x_axis: Vector3<f64>,
        y_axis: Vector3<f64>,
        semi_axis1: f64,
        semi_axis2: f64,
        perimeter: f64,
    },
    Polyline {
        samples: Vec<Point3<f64>>,
        domain: Option<AuthoredDomain>,
    },
}

impl CachedLinearBasis {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn sample(&self, distance_along: f64, projected: bool) -> BasisSample {
        match self {
            Self::Unavailable => BasisSample::Unresolvable,
            Self::Gradient(alignment) => {
                // DistanceAlong on an IfcGradientCurve is measured along its
                // horizontal BaseCurve (IFC 4.3.2.0 §8.9.3.34.1, Brice §8.2.1,
                // IfcSectionedSolidHorizontal #7584).
                match alignment.evaluate_checked(distance_along) {
                    Ok(frame) => BasisSample::Sample((frame.origin, frame.tangent)),
                    Err(_) => BasisSample::OutOfRange,
                }
            }
            // IFC 4.3.2.0 §8.9.3.37: IfcLine is unbounded (-inf < u < inf).
            Self::Line { origin, tangent } => {
                let distance_along = if projected {
                    distance_along / tangent.x.hypot(tangent.y)
                } else {
                    distance_along
                };
                if !distance_along.is_finite() {
                    return BasisSample::OutOfRange;
                }
                BasisSample::Sample((*origin + *tangent * distance_along, *tangent))
            }
            // IFC 4.3.2.0 §8.9.3.18: IfcCircle parameter range is 0 <= u <= 2*pi.
            Self::Circle {
                center,
                x_axis,
                y_axis,
                radius,
            } => {
                // A tilted circle projects to an ellipse. Its station is not R * angle.
                if projected && (x_axis.z != 0.0 || y_axis.z != 0.0) {
                    return BasisSample::Unresolvable;
                }
                let circumference = std::f64::consts::TAU * radius;
                let Ok(s) = admit_station(distance_along, circumference) else {
                    return BasisSample::OutOfRange;
                };
                let theta = s / radius;
                let (sin_t, cos_t) = theta.sin_cos();
                let origin = *center + *x_axis * (*radius * cos_t) + *y_axis * (*radius * sin_t);
                let tangent = -*x_axis * sin_t + *y_axis * cos_t;
                BasisSample::Sample((origin, tangent))
            }
            // IFC 4.3.2.0 §8.9.3.32: IfcEllipse is closed over 0 <= u <= 2*pi
            // in its 3D placement plane.
            Self::Ellipse {
                center,
                x_axis,
                y_axis,
                semi_axis1,
                semi_axis2,
                perimeter,
            } => {
                if projected && (x_axis.z != 0.0 || y_axis.z != 0.0) {
                    return BasisSample::Unresolvable;
                }
                let Ok(s) = admit_station(distance_along, *perimeter) else {
                    return BasisSample::OutOfRange;
                };
                let ([lx, ly], [tx, ty]) = ellipse_local_sample(*semi_axis1, *semi_axis2, s, *perimeter);
                let origin = *center + *x_axis * lx + *y_axis * ly;
                let tangent = *x_axis * tx + *y_axis * ty;
                BasisSample::Sample((origin, tangent))
            }
            Self::Polyline { samples, .. }
                if projected && samples.iter().any(|p| p.z != samples[0].z) =>
            {
                // Only an alignment with a projection map can interpret this station.
                BasisSample::Unresolvable
            }
            Self::Polyline { samples, domain } => {
                match sample_polyline_at_distance_bounded(samples, distance_along, domain.as_ref()) {
                    Some(sample) => BasisSample::Sample(sample),
                    None => BasisSample::OutOfRange,
                }
            }
        }
    }
}

/// Sample the `BasisCurve` of an `IfcPointByDistanceExpression`, caching the
/// parsed/tessellated curve on `decoder` across placements. Only legacy
/// `IfcDistanceExpression.AlongHorizontal` requests an extra XY projection.
pub(crate) fn sample_basis(
    basis_curve: &DecodedEntity,
    distance_along: f64,
    projected: bool,
    decoder: &mut EntityDecoder,
) -> PlacementResult<BasisSample> {
    if let Some(cached) = decoder
        .get_linear_basis_cached(basis_curve.id)
        .and_then(|any| any.downcast::<(CachedLinearBasis, ConstructionReports)>().ok())
    {
        crate::resource::check_current().map_err(PlacementError::ProgramStopped)?;
        restore(&cached.1);
        return Ok(cached.0.sample(distance_along, projected));
    }
    // Cache a failed basis too. Otherwise each placement repeats the
    // entire valid prefix of a refused curve (#15107). Stops and decode
    // errors still escape via sampled(...)?, before we can cache anything.
    let fresh = crate::curve_segment::budget::has_full_allowance();
    // Every placement on a curve with a coarse segment reports it, not only
    // the one that builds the basis.
    let (built, reports) = capture(|| build_basis(basis_curve, decoder));
    restore(&reports);
    let built = built?.unwrap_or(CachedLinearBasis::Unavailable);
    if !fresh && matches!(built, CachedLinearBasis::Unavailable) {
        return Ok(BasisSample::Unresolvable);
    }
    let result = built.sample(distance_along, projected);
    decoder.cache_linear_basis(basis_curve.id, std::sync::Arc::new((built, reports)));
    Ok(result)
}

/// Parse or tessellate the curve, independent of any station. `None` when it
/// cannot be resolved.
fn build_basis(
    basis_curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> PlacementResult<Option<CachedLinearBasis>> {
    // Sampling and the station map of one curve spend a single allowance.
    let _budget = crate::curve_segment::budget::scope();
    let built = match basis_curve.ifc_type {
        IfcType::IfcGradientCurve => {
            let Some(alignment) = sampled(StationCurve::parse(basis_curve, decoder))?.flatten()
            else {
                return Ok(None);
            };
            CachedLinearBasis::Gradient(alignment)
        }
        IfcType::IfcLine => {
            let Some((origin, tangent)) = sampled(unit_line_basis(basis_curve, decoder))? else {
                return Ok(None);
            };
            CachedLinearBasis::Line { origin, tangent }
        }
        IfcType::IfcCircle => {
            let Some((center, x_axis, y_axis)) = sampled(linear_conic_frame(basis_curve, decoder))?
            else {
                return Ok(None);
            };
            let Some(radius) = basis_curve
                .real_at(ifc_lite_core::slot::IfcCircle::RADIUS)
                .filter(|r| r.is_finite() && *r > 0.0)
            else {
                return Ok(None);
            };
            CachedLinearBasis::Circle { center, x_axis, y_axis, radius }
        }
        IfcType::IfcEllipse => {
            let Some((center, x_axis, y_axis)) = sampled(linear_conic_frame(basis_curve, decoder))?
            else {
                return Ok(None);
            };
            let (Some(semi_axis1), Some(semi_axis2)) = (
                basis_curve
                    .real_at(ifc_lite_core::slot::IfcEllipse::SEMI_AXIS1)
                    .filter(|r| r.is_finite() && *r > 0.0),
                basis_curve
                    .real_at(ifc_lite_core::slot::IfcEllipse::SEMI_AXIS2)
                    .filter(|r| r.is_finite() && *r > 0.0),
            ) else {
                return Ok(None);
            };
            let perimeter = ellipse_arc_length(semi_axis1, semi_axis2, 0.0, std::f64::consts::TAU);
            if !(perimeter.is_finite() && perimeter > 0.0) {
                return Ok(None);
            }
            CachedLinearBasis::Ellipse { center, x_axis, y_axis, semi_axis1, semi_axis2, perimeter }
        }
        _ => {
            let Some(samples) = sampled(ProfileProcessor::new(IfcSchema::new()).get_curve_points(
                basis_curve,
                decoder,
                TessellationQuality::Medium,
            ))?
            .filter(|pts| pts.len() >= 2) else {
                return Ok(None);
            };
            let poly_len = polyline_arc_length(&samples);
            if !(poly_len.is_finite() && poly_len > 0.0) {
                return Ok(None);
            }
            let Some(domain) = sampled(AuthoredDomain::spatial(basis_curve, &samples, decoder))?
            else {
                return Ok(None);
            };
            CachedLinearBasis::Polyline { samples, domain }
        }
    };
    Ok(Some(built))
}

/// Read an `IfcLine`'s origin and unit orientation while requiring a finite
/// positive `Dir.Magnitude` (IFC 4.3.2.0 §8.9.3.71 WR1 and non-degenerate line
/// parameterisation). Keeping the unit orientation directly avoids norm
/// overflow on large magnitudes and underflow on tiny positive magnitudes.
/// Raw direction ratios are validated as finite and normalized before use, so
/// finite ratios outside `f32` range (which never become vertex coordinates)
/// remain accepted.
fn unit_line_basis(
    line: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> crate::Result<(Point3<f64>, Vector3<f64>)> {
    use crate::curve_source::{invalid, point_from_ref, resolve};
    use ifc_lite_core::slot;

    let origin = point_from_ref(
        line.attr(slot::IfcLine::PNT)
            .ok_or_else(|| invalid("Line missing Pnt"))?,
        decoder,
    )?;
    let vector = resolve(line.attr(slot::IfcLine::DIR), decoder)?;
    let ratios = decoder
        .direction3_at(&vector, slot::IfcVector::ORIENTATION.index())?
        .ok_or_else(|| invalid("Vector missing Orientation"))?;
    let tangent = Vector3::from(crate::math::v3::unoverflowed(ratios))
        .try_normalize(tol::DIRECTION_MIN_LEN)
        .ok_or_else(|| invalid("invalid zero Direction"))?;
    let magnitude = vector
        .real_at(slot::IfcVector::MAGNITUDE.index())
        .ok_or_else(|| invalid("Vector missing Magnitude"))?;
    if !(magnitude.is_finite() && magnitude > 0.0) {
        return Err(invalid("IfcVector missing positive Magnitude"));
    }
    Ok((Point3::from(origin), tangent))
}

/// Read an `IfcConic` (`IfcCircle` or `IfcEllipse`) placement frame for linear
/// placement without applying the vertex `f32` range check to raw 2D
/// `RefDirection` ratios before normalization. Scoped to linear basis sampling
/// so shared [`crate::curve_source::circle_basis`] retains its existing
/// contract for other callers.
fn linear_conic_frame(
    conic: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> crate::Result<(Point3<f64>, Vector3<f64>, Vector3<f64>)> {
    use crate::curve_source::{invalid, point_from_ref, resolve};
    use ifc_lite_core::slot;

    let placement = resolve(conic.attr(slot::IfcConic::POSITION.index()), decoder)?;
    let center = point_from_ref(
        placement
            .attr(slot::IfcPlacement::LOCATION.index())
            .ok_or_else(|| invalid("Placement missing Location"))?,
        decoder,
    )?;
    let (x_axis, y_axis) = if placement.ifc_type == IfcType::IfcAxis2Placement3D {
        let frame = crate::placement::Axis2Placement::read_3d(&placement, decoder)?.matrix();
        (
            Vector3::new(frame[(0, 0)], frame[(1, 0)], frame[(2, 0)]),
            Vector3::new(frame[(0, 1)], frame[(1, 1)], frame[(2, 1)]),
        )
    } else if placement.ifc_type == IfcType::IfcAxis2Placement2D {
        let x = match decoder.direction3_at(
            &placement,
            slot::IfcAxis2Placement2D::REF_DIRECTION.index(),
        )? {
            Some(ratios) => {
                let planar = crate::math::v3::unoverflowed([ratios[0], ratios[1], 0.0]);
                Vector3::from(planar)
                    .try_normalize(tol::DIRECTION_MIN_LEN)
                    .ok_or_else(|| invalid("invalid planar conic RefDirection"))?
            }
            None => Vector3::x(),
        };
        (x, Vector3::new(-x.y, x.x, 0.0))
    } else {
        return Err(invalid("Conic Position is not an Axis2Placement"));
    };
    Ok((Point3::from(center), x_axis, y_axis))
}

fn polyline_arc_length(samples: &[Point3<f64>]) -> f64 {
    let mut total = 0.0;
    for window in samples.windows(2) {
        let len = (window[1] - window[0]).norm();
        if len >= 1e-12 {
            total += len;
        }
    }
    total
}

/// Walk a bounded polyline-sampled curve and interpolate to `distance` within
/// `[0, total_length]`. Out-of-range distances (< 0 or past the end beyond
/// endpoint rounding) and degenerate polylines return `None`.
#[cfg(test)]
pub(in crate::placement) fn sample_polyline_at_distance(
    samples: &[Point3<f64>],
    distance: f64,
) -> Option<(Point3<f64>, Vector3<f64>)> {
    sample_polyline_at_distance_bounded(samples, distance, None)
}

fn sample_polyline_at_distance_bounded(
    samples: &[Point3<f64>],
    distance: f64,
    domain: Option<&AuthoredDomain>,
) -> Option<(Point3<f64>, Vector3<f64>)> {
    if samples.len() < 2 {
        return None;
    }
    let poly_len = polyline_arc_length(samples);
    if !(poly_len.is_finite() && poly_len > 0.0) {
        return None;
    }
    // An authored distance on an arc is longer than its chords.
    let d = match domain {
        Some(domain) => {
            let admitted = admit_station(distance, domain.length.max(poly_len)).ok()?;
            domain.chord_at(admitted, poly_len)
        }
        None => admit_station(distance, poly_len).ok()?,
    };

    let mut acc = 0.0;
    let mut last_tangent = Vector3::new(1.0, 0.0, 0.0);
    for window in samples.windows(2) {
        let a = window[0];
        let b = window[1];
        let seg = b - a;
        let len = seg.norm();
        if len < 1e-12 {
            continue;
        }
        let tangent = (seg / len)
            .try_normalize(tol::DIRECTION_MIN_LEN)
            .unwrap_or_else(|| Vector3::new(1.0, 0.0, 0.0));
        last_tangent = tangent;
        if d <= acc + len {
            let t = ((d - acc) / len).clamp(0.0, 1.0);
            return Some((a + seg * t, tangent));
        }
        acc += len;
    }

    Some((samples[samples.len() - 1], last_tangent))
}
