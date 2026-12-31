// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Conic edge samplers: axis placement reading plus circle and ellipse arc
//! discretization for advanced-face edge loops.

use crate::curve_source::TrimBound;
use crate::math::tol;
use crate::{scale_segments, Point3, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

use super::curves::{finite_point, resolve_present, Refused};
use crate::placement::{note_substitution, Axis2Placement};

/// Read a conic's `IfcAxis2Placement3D` or `IfcAxis2Placement2D` and return
/// (location, axis_z, axis_x) through [`Axis2Placement`], the frame the
/// profile conic samplers use too.
///
/// A placement that does not read refuses the edge ([`Refused`]), where it
/// used to fall back to the identity frame at the origin and sample the arc
/// there (PROC-S7, D3). The reader has already counted the refusal.
pub(super) fn read_axis2_placement_frame(
    placement: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<(Point3<f64>, nalgebra::Vector3<f64>, nalgebra::Vector3<f64>), Refused> {
    use nalgebra::Vector3;

    let m = Axis2Placement::read(placement, decoder).map_err(|_| Refused)?.matrix();
    Ok((
        Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)]),
        Vector3::new(m[(0, 2)], m[(1, 2)], m[(2, 2)]),
        Vector3::new(m[(0, 0)], m[(1, 0)], m[(2, 0)]),
    ))
}

#[derive(Clone, Copy)]
pub(super) enum Conic {
    Circle,
    Ellipse,
}

#[derive(Clone, Copy)]
pub(super) enum Span<'a> {
    Full,
    Edge(&'a Point3<f64>, &'a Point3<f64>, bool),
    /// `Trim1`, `Trim2` and `SenseAgreement` of an `IfcTrimmedCurve`.
    Trimmed(TrimBound, TrimBound, bool),
}

impl Conic {
    // Edges exclude the end vertex, which belongs to the next edge.
    // A standalone trimmed profile includes both authored endpoints (#605).
    // An edge has no points then, and the caller draws its chord, but never
    // invent one for a trimmed ellipse without axes or placement (#14118).
    fn missing(self, span: Span<'_>) -> Vec<Point3<f64>> {
        match (self, span) {
            (Self::Circle, Span::Trimmed(TrimBound::Point(start), TrimBound::Point(end), _)) => {
                vec![start.into(), end.into()]
            }
            _ => Vec::new(),
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn sample(
        self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        span: Span<'_>,
    ) -> Result<Vec<Point3<f64>>, Refused> {
        use std::f64::consts::TAU;

        let (r1, r2, position) = match self {
            Self::Circle => {
                let r = curve.real_at(slot::IfcCircle::RADIUS).unwrap_or_else(|| {
                    note_substitution();
                    0.0
                });
                (r, r, curve.attr(slot::IfcCircle::POSITION))
            }
            Self::Ellipse => (
                curve
                    .real_at(slot::IfcEllipse::SEMI_AXIS1)
                    .unwrap_or_else(|| {
                        note_substitution();
                        0.0
                    }),
                curve
                    .real_at(slot::IfcEllipse::SEMI_AXIS2)
                    .unwrap_or_else(|| {
                        note_substitution();
                        0.0
                    }),
                curve.attr(slot::IfcEllipse::POSITION),
            ),
        };
        let invalid = match span {
            Span::Full => r1 <= 0.0 || r2 <= 0.0,
            _ => !(r1 > 0.0 && r2 > 0.0),
        };
        if invalid {
            return Ok(self.missing(span));
        }
        let Some(placement) = resolve_present(position, decoder)? else {
            return Ok(self.missing(span));
        };
        let (center, axis_z, axis_x) = read_axis2_placement_frame(&placement, decoder)?;
        let axis_y = axis_z.cross(&axis_x);
        let at = |a: f64| center + axis_x * (r1 * a.cos()) + axis_y * (r2 * a.sin());

        // `swept`: the angle between two bounds that are both parameters.
        let (start, end, forward, swept) = match span {
            Span::Full => {
                let n = scale_segments(24, 8, 96, quality);
                return Ok((0..=n).map(|i| at(TAU * i as f64 / n as f64)).collect());
            }
            Span::Edge(a, b, forward) => (*a, *b, forward, None),
            // A parameter becomes the point it stands for, so it draws what
            // the matching point draws (#14574).
            Span::Trimmed(a, b, forward) => {
                let to_radians = decoder.plane_angle_to_radians();
                let point = |bound| match bound {
                    TrimBound::Point(p) => Point3::from(p),
                    TrimBound::Parameter(t) => at(t * to_radians),
                };
                let swept = match (a, b) {
                    (TrimBound::Parameter(a), TrimBound::Parameter(b)) => {
                        Some(swept_angle(b - a, to_radians, forward))
                    }
                    _ => None,
                };
                let (start, end) = (point(a), point(b));
                // Two finite parameters can lie further apart than an f64 holds.
                if !finite_point(&start) || !finite_point(&end) || swept.is_some_and(|s| !s.is_finite()) {
                    return Err(Refused);
                }
                (start, end, forward, swept)
            }
        };
        // Scale ellipse projections even for equal semi-axes. Circles use
        // the unscaled angle to preserve rounding.
        let angle = |p: &Point3<f64>| {
            let v = p - center;
            let (x, y) = (v.dot(&axis_x), v.dot(&axis_y));
            match self {
                Self::Circle => y.atan2(x),
                Self::Ellipse => (y / r2).atan2(x / r1),
            }
        };
        let a = angle(&start);
        let delta = swept.unwrap_or_else(|| {
            let b = angle(&end);
            let ccw = (b - a).rem_euclid(TAU);
            let coincident = (start - end).norm() < tol::ARC_COINCIDENT_REL * r1.max(r2).max(1.0);
            if coincident || ccw < tol::ARC_SWEEP_MIN {
                TAU
            } else if forward {
                ccw
            } else {
                (a - b).rem_euclid(TAU)
            }
        });
        let sign = if forward { 1.0 } else { -1.0 };
        let n = scale_segments((delta / tol::EDGE_SEGMENT_ANGLE).ceil() as usize, 2, 32, quality);
        let mut points = Vec::with_capacity(n + usize::from(matches!(span, Span::Trimmed(..))));
        points.push(start);
        for i in 1..n {
            let t = delta * i as f64 / n as f64;
            points.push(at(a + sign * t));
        }
        if matches!(span, Span::Trimmed(..)) {
            points.push(end);
        }
        Ok(points)
    }
}

/// The angle a conic sweeps between two parameters `stated` file units apart,
/// walked up when `forward`, else down. Two points that nearly meet may be a
/// whole turn or a sliver; parameters say which, so a short arc of a large
/// circle stays short, also across the zero angle (#14574). A whole turn is one
/// the parameters state, or the same parameter twice. It is counted in the
/// file's unit where a turn is a whole number of them (360 degrees), so a
/// rounded degree factor does not matter.
fn swept_angle(stated: f64, to_radians: f64, forward: bool) -> f64 {
    use std::f64::consts::TAU;
    let stated = if forward { stated } else { -stated };
    let turn = stated * to_radians;
    if !turn.is_finite() {
        return turn;
    }
    let units = TAU / to_radians;
    // Count whole turns in the file unit when it names an integral number
    // of them per revolution. A rounded degree conversion must still make
    // 360 -> 0 a circle in either direction.
    let period = if units.round() > 0.0 && (units - units.round()).abs() < 0.01 {
        units.round()
    } else {
        units
    };
    // Only round a sweep stated WITH the walk. Against it, even a tiny
    // positive remainder is an explicit interval across zero (#14574).
    let turns = stated / period;
    let rounded_turn = turns.round() >= 1.0
        && (turns - turns.round()).abs() * TAU <= tol::SURFACE_ANGLE_LIMIT_EPS;
    if stated % period == 0.0 || rounded_turn {
        TAU
    } else if stated < 0.0 {
        stated.rem_euclid(period) * to_radians
    } else {
        turn.rem_euclid(TAU)
    }
}

/// Sample an `IfcCircle` edge from `start` to `end`, walking the arc in the
/// curve's native (CCW around axis_z) direction when `curve_forward` is true,
/// otherwise CW. Returns `start` plus intermediate samples; the end vertex is
/// omitted because the next edge in the loop starts there. `None` is a circle
/// without a usable radius or placement.
pub(super) fn sample_circle_edge_curve(
    curve: &DecodedEntity,
    start: &Point3<f64>,
    end: &Point3<f64>,
    curve_forward: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Option<Vec<Point3<f64>>>, Refused> {
    let points = Conic::Circle.sample(curve, decoder, quality, Span::Edge(start, end, curve_forward))?;
    Ok((!points.is_empty()).then_some(points))
}

/// Sample an `IfcEllipse` edge from `start` to `end`, walking the arc in the
/// curve's native (CCW around axis_z) direction when `curve_forward` is true,
/// otherwise CW. Mirrors `sample_circle_edge_curve`; the parametric angle is
/// recovered with the semi-axis scaling folded out so trigonometric parameter
/// t (not geometric angle) drives the walk, matching the IFC parameterization
/// P(t) = C + r1·cos(t)·x + r2·sin(t)·y.
pub(super) fn sample_ellipse_edge_curve(
    curve: &DecodedEntity,
    start: &Point3<f64>,
    end: &Point3<f64>,
    curve_forward: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Option<Vec<Point3<f64>>>, Refused> {
    let points = Conic::Ellipse.sample(curve, decoder, quality, Span::Edge(start, end, curve_forward))?;
    Ok((!points.is_empty()).then_some(points))
}
