// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Basis-curve caching and bounded sampling for `IfcLinearPlacement` (#859, #15022).

use crate::placement::{sampled, PlacementError, PlacementResult};
use crate::alignment::station::{admit_station, authored_curve_length, StationCurve};
use crate::math::tol;
use crate::profiles::ProfileProcessor;
use crate::{Point3, TessellationQuality, Vector3};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

pub(crate) enum BasisSample {
    Sample((Point3<f64>, Vector3<f64>)),
    OutOfRange,
    Unresolvable,
}

enum CachedLinearBasis {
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
    Polyline {
        samples: Vec<Point3<f64>>,
        domain_length: f64,
    },
}

impl CachedLinearBasis {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn sample(&self, distance_along: f64, projected: bool) -> BasisSample {
        match self {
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
                let Ok(s) = admit_station(distance_along, circumference, circumference) else {
                    return BasisSample::OutOfRange;
                };
                let theta = s / radius;
                let (sin_t, cos_t) = theta.sin_cos();
                let origin = *center + *x_axis * (*radius * cos_t) + *y_axis * (*radius * sin_t);
                let tangent = -*x_axis * sin_t + *y_axis * cos_t;
                BasisSample::Sample((origin, tangent))
            }
            Self::Polyline { samples, .. }
                if projected && samples.iter().any(|p| p.z != samples[0].z) =>
            {
                // Only an alignment with a projection map can interpret this station.
                BasisSample::Unresolvable
            }
            Self::Polyline {
                samples,
                domain_length,
            } => match sample_polyline_at_distance_bounded(samples, distance_along, *domain_length) {
                Some(sample) => BasisSample::Sample(sample),
                None => BasisSample::OutOfRange,
            },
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
        .and_then(|any| any.downcast::<CachedLinearBasis>().ok())
    {
        crate::resource::check_current().map_err(PlacementError::ProgramStopped)?;
        return Ok(cached.sample(distance_along, projected));
    }
    let built = match basis_curve.ifc_type {
        IfcType::IfcGradientCurve => {
            let Some(alignment) = sampled(StationCurve::parse(basis_curve, decoder))?.flatten()
            else {
                return Ok(BasisSample::Unresolvable);
            };
            CachedLinearBasis::Gradient(alignment)
        }
        IfcType::IfcLine => {
            let Some((origin, tangent)) = sampled(unit_line_basis(basis_curve, decoder))? else {
                return Ok(BasisSample::Unresolvable);
            };
            CachedLinearBasis::Line { origin, tangent }
        }
        IfcType::IfcCircle => {
            let Some((center, _, x_axis, y_axis, radius)) =
                sampled(crate::curve_source::circle_basis(basis_curve, decoder))?
            else {
                return Ok(BasisSample::Unresolvable);
            };
            CachedLinearBasis::Circle {
                center: Point3::from(center),
                x_axis: Vector3::from(x_axis),
                y_axis: Vector3::from(y_axis),
                radius,
            }
        }
        _ => {
            let Some(samples) = sampled(ProfileProcessor::new(IfcSchema::new()).get_curve_points(
                basis_curve,
                decoder,
                TessellationQuality::Medium,
            ))?
            .filter(|pts| pts.len() >= 2) else {
                return Ok(BasisSample::Unresolvable);
            };
            let poly_len = polyline_arc_length(&samples);
            if !(poly_len.is_finite() && poly_len > 0.0) {
                return Ok(BasisSample::Unresolvable);
            }
            let authored = authored_curve_length(basis_curve, decoder);
            CachedLinearBasis::Polyline {
                samples,
                domain_length: authored.unwrap_or(0.0).max(poly_len),
            }
        }
    };
    let result = built.sample(distance_along, projected);
    decoder.cache_linear_basis(basis_curve.id, std::sync::Arc::new(built));
    Ok(result)
}

/// Read an `IfcLine`'s origin and unit orientation while requiring a finite
/// positive `Dir.Magnitude` (IFC 4.3.2.0 §8.9.3.71 WR1 and non-degenerate line
/// parameterisation). Keeping the unit orientation directly avoids norm
/// overflow on large magnitudes and underflow on tiny positive magnitudes.
fn unit_line_basis(
    line: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> crate::Result<(Point3<f64>, Vector3<f64>)> {
    use crate::curve_source::{invalid, point_from_ref, resolve, vector_from_ref};
    use ifc_lite_core::slot;

    let origin = point_from_ref(
        line.attr(slot::IfcLine::PNT)
            .ok_or_else(|| invalid("Line missing Pnt"))?,
        decoder,
    )?;
    let vector = resolve(line.attr(slot::IfcLine::DIR), decoder)?;
    let tangent = vector_from_ref(
        vector
            .attr(slot::IfcVector::ORIENTATION.index())
            .ok_or_else(|| invalid("Vector missing Orientation"))?,
        decoder,
    )?;
    let magnitude = vector
        .real_at(slot::IfcVector::MAGNITUDE.index())
        .ok_or_else(|| invalid("Vector missing Magnitude"))?;
    if !(magnitude.is_finite() && magnitude > 0.0) {
        return Err(invalid("IfcVector missing positive Magnitude"));
    }
    Ok((Point3::from(origin), tangent))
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
    let poly_len = polyline_arc_length(samples);
    sample_polyline_at_distance_bounded(samples, distance, poly_len)
}

fn sample_polyline_at_distance_bounded(
    samples: &[Point3<f64>],
    distance: f64,
    domain_length: f64,
) -> Option<(Point3<f64>, Vector3<f64>)> {
    if samples.len() < 2 {
        return None;
    }
    let poly_len = polyline_arc_length(samples);
    if !(poly_len.is_finite() && poly_len > 0.0) {
        return None;
    }
    let d = admit_station(distance, domain_length, poly_len).ok()?;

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
