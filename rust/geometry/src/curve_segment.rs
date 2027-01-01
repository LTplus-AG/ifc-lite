// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Dense sampling of a planar IFC4x3 `IfcCurveSegment` — the building block
//! of alignment `IfcCompositeCurve`s / `IfcGradientCurve` base curves.
//!
//! A curve segment is the stretch `SegmentStart .. SegmentStart +
//! SegmentLength` of its `ParentCurve` (arc-length parameterised; a
//! negative length walks the parent backwards), rigidly moved so that its
//! start point lands on `Placement.Location` and its start tangent (in the
//! direction of travel) on `Placement.RefDirection`.
//!
//! Supported parents: `IfcLine`, `IfcCircle`, `IfcClothoid` and the other
//! transition curves of `transition.rs`, which is every horizontal segment
//! type of IFC 4.3. Anything else returns `None`; the caller then draws one
//! chord and reports the parent's type. Without this the composite-curve
//! walker emitted one point per segment, turning every arc into a chord:
//! on a 158 m, R = 400 m arc that is 7.8 m off the true alignment at
//! mid-arc.

use crate::math::tol::CHORD_TOL_M;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Point3, Vector2};

pub(crate) mod budget;
pub(crate) mod placement;
mod transition;
use placement::SegmentPlacement;
use transition::{Polynomial, Spiral};

/// Initial chord spacing, in metres for transitions and in file units for
/// circles and clothoids, whose existing station grids must stay unchanged.
const MAX_STEP: f64 = 1.0;
/// Upper bound on samples per segment so a pathological length can't
/// explode memory.
const MAX_SAMPLES: usize = 4096;

enum Parent {
    Line,
    Circle { radius: f64 },
    /// Signed clothoid constant A: heading(s) = s² / (2·A·|A|), so a
    /// negative A turns clockwise.
    Clothoid { a: f64 },
    Spiral(Spiral),
    Polynomial(Polynomial),
}

impl Parent {
    /// Point and heading at arc length `s`, in the parent's own frame
    /// (placement ignored — only relative geometry matters here). A
    /// polynomial takes its own parameter instead, see [`Self::parameter`].
    fn eval(&self, s: f64, step: f64) -> (Vector2<f64>, f64) {
        match *self {
            Parent::Line => (Vector2::new(s, 0.0), 0.0),
            Parent::Circle { radius } => {
                let t = s / radius;
                (Vector2::new(radius * t.cos(), radius * t.sin()), t + std::f64::consts::FRAC_PI_2)
            }
            Parent::Clothoid { a } => {
                let k = 1.0 / (2.0 * a * a.abs());
                (clothoid_interval(0.0, s, k, step), k * s * s)
            }
            Parent::Spiral(ref spiral) => {
                // Only differences matter. Start at the trim, even far from zero.
                (Vector2::zeros(), spiral.heading(s))
            }
            Parent::Polynomial(ref curve) => (curve.point(s), curve.heading(s)),
        }
    }

    /// What [`Self::eval`] takes for the arc length `s`.
    fn parameter(&self, s: f64, step: f64) -> f64 {
        match self {
            Parent::Polynomial(curve) => curve.advance(0.0, s, step),
            _ => s,
        }
    }

    fn transition(&self) -> bool {
        matches!(self, Self::Spiral(_) | Self::Polynomial(_))
    }
}

// Both Simpson and Runge-Kutta steps are physical distances.
const INTEGRATION_STEP_M: f64 = 0.25;

fn interval_steps(from: f64, to: f64, step: f64) -> usize {
    let n = (((to - from).abs() / step).ceil() as usize).clamp(2, 20_000);
    n + n % 2 // Simpson needs an even count
}

fn clothoid_interval(from: f64, to: f64, k: f64, step: f64) -> Vector2<f64> {
    heading_interval(from, to, step, &|t| k * t * t)
}

/// Integrate only the interval between adjacent samples. Reintegrating from
/// zero for every point makes a long segment quadratic in its sample count.
fn heading_interval(from: f64, to: f64, step: f64, heading: &dyn Fn(f64) -> f64) -> Vector2<f64> {
    let n = interval_steps(from, to, step);
    #[cfg(test)]
    budget::count_integrated(n);
    let h = (to - from) / n as f64;
    let f = |t: f64| {
        let angle = heading(t);
        Vector2::new(angle.cos(), angle.sin())
    };
    let mut acc = f(from) + f(to);
    for i in 1..n {
        let w = if i % 2 == 1 { 4.0 } else { 2.0 };
        acc += f(from + i as f64 * h) * w;
    }
    acc * (h / 3.0)
}

fn read_parent(parent: &DecodedEntity, segment_length: f64) -> Option<Parent> {
    match parent.ifc_type {
        IfcType::IfcLine => Some(Parent::Line),
        IfcType::IfcCircle => parent
            .real_at(slot::IfcCircle::RADIUS)
            .filter(|r| r.is_finite() && *r > 1e-12)
            .map(|radius| Parent::Circle { radius }),
        IfcType::IfcClothoid => parent
            .real_at(slot::IfcClothoid::CLOTHOID_CONSTANT)
            .filter(|a| a.is_finite() && a.abs() > 1e-12)
            .map(|a| Parent::Clothoid { a }),
        IfcType::IfcPolynomialCurve => Polynomial::read(parent).map(Parent::Polynomial),
        _ => Spiral::read(parent, segment_length).map(Parent::Spiral),
    }
}

/// Exact authored length of a length-measured `IfcCurveSegment` when
/// [`try_sample_curve_segment`] densely samples it (or it is a zero-length
/// closing marker). Returns `None` for `IfcParameterValue` / unsupported
/// typed measures, invalid/missing placements, or parents that fall back to
/// sparse sampling so callers never inflate a curve's domain past its sampled
/// geometry or turn lenient dangling-reference fallback into a hard error.
pub(crate) fn authored_segment_length(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    if segment.ifc_type != IfcType::IfcCurveSegment {
        return None;
    }
    let len_attr = segment.attr(slot::IfcCurveSegment::SEGMENT_LENGTH)?;
    if matches!(
        len_attr.as_typed(),
        Some((name, _))
            if !(name.eq_ignore_ascii_case("IFCLENGTHMEASURE")
                || name.eq_ignore_ascii_case("IFCNONNEGATIVELENGTHMEASURE"))
    ) {
        return None;
    }
    let len = len_attr.as_float().filter(|v| v.is_finite())?;
    if len == 0.0 {
        return Some(0.0);
    }
    if !segment
        .real_at(slot::IfcCurveSegment::SEGMENT_START)
        .unwrap_or(0.0)
        .is_finite()
    {
        return None;
    }
    let placement = decoder
        .decode_by_id(segment.ref_at(slot::IfcCurveSegment::PLACEMENT)?)
        .ok()?;
    let parent = decoder
        .decode_by_id(segment.ref_at(slot::IfcCurveSegment::PARENT_CURVE)?)
        .ok()?;
    if read_parent(&parent, len)?.transition() {
        if !length_measures(segment) {
            return None;
        }
        crate::placement::Axis2Placement::read(&placement, decoder).ok()?;
    } else {
        SegmentPlacement::read(&placement)?.origin_and_heading(decoder)?;
    }
    Some(len.abs())
}

/// World-space samples of an `IfcCurveSegment`, start and end included.
/// `None` when the segment or its parent curve type isn't supported.
#[cfg(test)]
pub(crate) fn sample_curve_segment(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<Vec<Point3<f64>>> {
    try_sample_curve_segment(segment, decoder)
        .transpose()
        .expect("test segment within integration budget")
}

// §8.9.3.28, informal proposition 1. A parameter of a polynomial
// has no uniform conversion to distance. Never guess either trim.
fn length_measures(segment: &DecodedEntity) -> bool {
    [slot::IfcCurveSegment::SEGMENT_START, slot::IfcCurveSegment::SEGMENT_LENGTH]
        .into_iter()
        .all(|at| segment.attr(at).is_some_and(|v| {
            v.as_float().is_some_and(f64::is_finite) && v.as_typed().is_none_or(|(name, _)| {
                name.eq_ignore_ascii_case("IFCLENGTHMEASURE")
                    || name.eq_ignore_ascii_case("IFCNONNEGATIVELENGTHMEASURE")
            })
        }))
}

/// Report the parent curve of a segment the walker draws as one chord, and
/// return the segment's length. A zero-length closing marker loses nothing.
#[cold]
pub(crate) fn report_unsampled(segment: &DecodedEntity, decoder: &mut EntityDecoder) -> f64 {
    let length = segment
        .attr(slot::IfcCurveSegment::SEGMENT_LENGTH)
        .and_then(|value| value.as_float())
        .filter(|v| v.is_finite());
    if length != Some(0.0) {
        let parent = segment
            .ref_at(slot::IfcCurveSegment::PARENT_CURVE)
            .and_then(|id| decoder.decode_by_id(id).ok());
        crate::processors::note_face_refused(&parent.as_ref().unwrap_or(segment).ifc_type);
    }
    if length_measures(segment) { length.unwrap_or_default().abs() } else { 0.0 }
}

/// Unsupported parents may use the existing sparse fallback. A limit error
/// must propagate instead: the projected terminal would invent a straight line.
pub(crate) fn try_sample_curve_segment(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<crate::Result<Vec<Point3<f64>>>> {
    sample_in_plane(segment, decoder, false)
}

/// The strict validator also visits the vertical segments of IfcGradientCurve.
/// The horizontal transition laws must not change vertical admission.
pub(crate) fn sample_in_plane(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
    vertical: bool,
) -> Option<crate::Result<Vec<Point3<f64>>>> {
    if segment.ifc_type != IfcType::IfcCurveSegment {
        return None;
    }
    let placement = decoder
        .decode_by_id(segment.ref_at(slot::IfcCurveSegment::PLACEMENT)?)
        .ok()?;
    let start = segment.real_at(slot::IfcCurveSegment::SEGMENT_START).unwrap_or(0.0);
    let length = segment.real_at(slot::IfcCurveSegment::SEGMENT_LENGTH)?;
    let parent_entity = decoder
        .decode_by_id(segment.ref_at(slot::IfcCurveSegment::PARENT_CURVE)?)
        .ok()?;
    let parent = read_parent(&parent_entity, length)?;

    if parent.transition() && (vertical || !length_measures(segment)) {
        return None;
    }
    // Keep the original planar arithmetic for lines, circles and clothoids.
    // The new parents used the strict Axis2 reader on the one-chord path.
    // Sample them locally, then apply both projected axes of that same frame.
    let (origin, place_heading, frame) = if parent.transition() {
        let axes = match crate::placement::Axis2Placement::read(&placement, decoder) {
            Ok(axes) => axes,
            Err(error) => return Some(Err(error.into())),
        };
        (Point3::origin(), 0.0, Some(axes.matrix()))
    } else {
        let (origin, heading) = SegmentPlacement::read(&placement)?.origin_and_heading(decoder)?;
        (origin, heading, None)
    };
    let integrated = !matches!(parent, Parent::Line | Parent::Circle { .. });
    let unit_scale = if integrated { decoder.length_unit_scale() } else { 1.0 };
    let step = INTEGRATION_STEP_M / unit_scale;
    let kind = &parent_entity.ifc_type;
    let id = segment.id;
    let mut spent = 0;
    let mut chords = match parent {
        Parent::Line => 1,
        Parent::Polynomial(ref p) if p.is_linear() => 1,
        Parent::Circle { .. } | Parent::Clothoid { .. } => chord_count(length),
        _ => chord_count(length * unit_scale),
    };
    loop {
        // Check the actual quarter points, including on an S bend whose
        // midpoint and both tangents can agree with a single straight chord.
        let stride = if parent.transition() { 4 } else { 1 };
        let n = chords * stride;
        let station = |i: usize| start + length * (i as f64 / n as f64);
        if integrated {
            let stations = (0..=n).map(station);
            if let Err(error) = budget::reserve(kind, id, start, length, step, stations, &mut spent) {
                return Some(Err(error));
            }
        }
        let mut out = sample_grid(&parent, origin, place_heading, start, length, step, n);
        let Some(matrix) = &frame else {
            return Some(Ok(out));
        };
        if out.iter().any(|p| !(p.x.is_finite() && p.y.is_finite())) {
            return Some(Err(crate::Error::geometry_fmt(format_args!(
                "{kind} segment #{id} has no finite course"
            ))));
        }
        let mut deviation = 0.0_f64;
        for w in out.windows(5).step_by(stride) {
            let chord = w[4] - w[0];
            for (j, point) in w.iter().enumerate().take(4).skip(1) {
                deviation = deviation.max(((*point - w[0]) - chord * (j as f64 / 4.0)).norm());
            }
        }
        let ratio = deviation * unit_scale / CHORD_TOL_M;
        if ratio <= 1.0 {
            for i in 1..=chords {
                out[i] = out[stride * i];
            }
            out.truncate(chords + 1);
            for point in &mut out {
                *point = matrix.transform_point(point);
            }
            return Some(Ok(out));
        }
        if chords == MAX_SAMPLES {
            return Some(Err(crate::Error::geometry_fmt(format_args!(
                "{kind} segment #{id} exceeds the {MAX_SAMPLES} chord limit"
            ))));
        }
        // Uniform stations are required by the authored-distance map.
        chords = chord_count(chords as f64 * ratio.sqrt().max(2.0));
    }
}

fn chord_count(length: f64) -> usize {
    ((length.abs() / MAX_STEP).ceil() as usize).clamp(1, MAX_SAMPLES)
}

fn sample_grid(
    parent: &Parent, origin: Point3<f64>, place_heading: f64, start: f64,
    length: f64, step: f64, n: usize,
) -> Vec<Point3<f64>> {
    let station = |i: usize| start + length * (i as f64 / n as f64);
    let mut parameter = parent.parameter(start, step);
    let (p0, h0) = parent.eval(parameter, step);
    // Direction of travel: a negative length walks the parent backwards,
    // so the segment's start tangent is the parent tangent reversed.
    let travel_heading = if length < 0.0 { h0 + std::f64::consts::PI } else { h0 };
    let rot = place_heading - travel_heading;
    let (sin_r, cos_r) = rot.sin_cos();

    let mut out = Vec::with_capacity(n + 1);
    let mut previous_s = start;
    let mut integral = p0;
    for i in 0..=n {
        let s = station(i);
        let position = match parent {
            Parent::Clothoid { a } => {
                let k = 1.0 / (2.0 * a * a.abs());
                integral += clothoid_interval(previous_s, s, k, step);
                integral
            }
            Parent::Spiral(spiral) => {
                integral += heading_interval(previous_s, s, step, &|t| spiral.heading(t));
                integral
            }
            Parent::Polynomial(curve) => {
                parameter = curve.advance(parameter, s - previous_s, step);
                curve.point(parameter)
            }
            _ => parent.eval(s, step).0,
        };
        previous_s = s;
        let d = position - p0;
        out.push(Point3::new(
            origin.x + cos_r * d.x - sin_r * d.y,
            origin.y + sin_r * d.x + cos_r * d.y,
            origin.z,
        ));
    }
    out
}

#[cfg(test)]
#[path = "curve_segment_tests.rs"]
mod tests;
