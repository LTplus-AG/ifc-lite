// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Vertical profile of an IFC4x3 `IfcGradientCurve`: elevation and grade
//! as a function of horizontal station.
//!
//! `IfcGradientCurve.Segments` are `IfcCurveSegment`s laid out in the
//! (distance-along, height) plane. Each segment's `Placement`
//! (`IfcAxis2Placement2D`) already carries everything needed to evaluate
//! the profile without walking the parent curve's own parameterisation:
//!
//! - `Location` = (start station, start height)
//! - `RefDirection` = start grade direction (dx, dz) → grade = dz / dx
//!
//! Where a following segment exists, its start station and grade close the
//! current segment. Some exports include a final zero-length marker; a final
//! circular segment can instead use its own radius and length. The
//! `ParentCurve` picks the shape between the two ends:
//!
//! - `IfcLine` → constant grade
//! - `IfcCircle` → circular arc tangent to both grades (exact)
//! - `IfcPolynomialCurve` → a parabola tangent to both authored grades;
//!   unsupported parent types leave the profile unparsed rather than
//!   fabricating a curve
//!
//! Before a first segment the profile is flat-extrapolated from its start;
//! past the last segment it continues on its end grade. A final circular
//! segment is evaluated through its authored radius and arc length.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

#[derive(Debug, Clone, Copy, PartialEq)]
enum Shape {
    Line,
    Circular,
    Parabolic,
}

#[derive(Debug, Clone, Copy)]
struct Segment {
    start: f64,
    height: f64,
    grade: f64,
    shape: Shape,
    length: f64,
    radius: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct GradientProfile {
    segments: Vec<Segment>,
}

impl GradientProfile {
    /// Authored station of the first vertical segment. Horizontal curve
    /// evaluation starts at local station zero, while this profile may use
    /// an absolute chainage such as 1000 m.
    pub(crate) fn first_station(&self) -> f64 {
        self.segments[0].start
    }

    /// Parse the vertical profile of an `IfcGradientCurve`. `None` when the
    /// entity is not a gradient curve or carries no usable segment.
    pub fn from_curve(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<Self> {
        if curve.ifc_type != IfcType::IfcGradientCurve {
            return None;
        }
        let mut segments = Vec::new();
        for seg_id in curve.ref_list_at(slot::IfcGradientCurve::SEGMENTS)? {
            let Ok(seg) = decoder.decode_by_id(seg_id) else { continue };
            segments.push(parse_segment(&seg, decoder)?);
        }
        if segments.is_empty() {
            return None;
        }
        crate::stable_sort_by(&mut segments, |a, b| a.start.total_cmp(&b.start));
        if segments.last().is_some_and(|s| s.shape == Shape::Parabolic && s.length.abs() > 1e-9) {
            return None; // No end grade from which to determine its curvature.
        }
        Some(Self { segments })
    }

    /// (elevation, grade dz/dx) at horizontal `station`.
    pub fn evaluate(&self, station: f64) -> (f64, f64) {
        let first = self.segments[0];
        if station <= first.start {
            return (first.height + first.grade * (station - first.start), first.grade);
        }
        // Segments are sorted at parse time. A long alignment may evaluate
        // this profile at every metre while building its 3D arc-length map.
        let i = self.segments.partition_point(|s| s.start <= station).saturating_sub(1);
        let seg = self.segments[i];
        let u = station - seg.start;
        let Some(next) = self.segments.get(i + 1) else {
            return match (seg.shape, seg.radius) {
                (Shape::Circular, Some(radius)) if seg.length.abs() > 1e-9 => {
                    let signed_radius = radius.copysign(seg.length);
                    let start_angle = seg.grade.atan();
                    let end_angle = start_angle + seg.length.abs() / signed_radius;
                    let end_station = signed_radius * (end_angle.sin() - start_angle.sin());
                    let (height, grade) = circular_from_radius(
                        seg.height, seg.grade, signed_radius, u.min(end_station),
                    );
                    if u > end_station {
                        (height + grade * (u - end_station), grade)
                    } else {
                        (height, grade)
                    }
                }
                // A final parabola has no end grade here. We cannot infer its
                // curvature from the placement alone, so parsing rejects it.
                _ => (seg.height + seg.grade * u, seg.grade),
            };
        };
        let length = next.start - seg.start;
        if length <= 1e-9 {
            return (seg.height, seg.grade);
        }
        match seg.shape {
            Shape::Line => (seg.height + seg.grade * u, seg.grade),
            Shape::Parabolic => parabolic(seg.height, seg.grade, next.grade, length, u),
            Shape::Circular => circular(seg.height, seg.grade, next.grade, length, u),
        }
    }

    pub(crate) fn station_breaks(&self) -> impl Iterator<Item = f64> + '_ {
        self.segments.iter().map(|s| s.start)
    }
}

fn parse_segment(seg: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<Segment> {
    if seg.ifc_type != IfcType::IfcCurveSegment {
        return None;
    }
    let placement = decoder
        .decode_by_id(seg.ref_at(slot::IfcCurveSegment::PLACEMENT)?)
        .ok()?;
    // This profile lives in the station/elevation plane. Slot 1 is RefDirection
    // only for Axis2Placement2D; on Axis2Placement3D it is Axis.
    if placement.ifc_type != IfcType::IfcAxis2Placement2D {
        return None;
    }
    let [start, height, _] = decoder
        .point3_at(&placement, slot::IfcAxis2Placement2D::LOCATION.index())
        .ok()??;

    // Only an absent RefDirection defaults to +X; malformed authored data refuses.
    let grade = match decoder
        .direction3_at(&placement, slot::IfcAxis2Placement2D::REF_DIRECTION.index())
        .ok()?
    {
        Some([dx, dz, _]) => {
            if dx.abs() < 1e-12 {
                return None; // vertical tangent: not a valid grade
            }
            dz / dx
        }
        None => 0.0,
    };

    let parent = decoder.decode_by_id(seg.ref_at(slot::IfcCurveSegment::PARENT_CURVE)?).ok()?;
    let (shape, radius) = match parent.ifc_type {
        IfcType::IfcLine => (Shape::Line, None),
        IfcType::IfcCircle => (Shape::Circular, Some(parent.real_at(slot::IfcCircle::RADIUS)?)),
        IfcType::IfcPolynomialCurve if is_vertical_parabola(&parent) => (Shape::Parabolic, None),
        _ => return None,
    };
    let length = seg.real_at(slot::IfcCurveSegment::SEGMENT_LENGTH)?;
    Some(Segment { start, height, grade, shape, length, radius })
}

/// The grade-interpolation formula is exact only when X is affine in the
/// curve parameter and Y is at most quadratic. Higher-order polynomial
/// parents need their own evaluator.
fn is_vertical_parabola(parent: &DecodedEntity) -> bool {
    let Some(x) = parent.list_at(slot::IfcPolynomialCurve::COEFFICIENTS_X) else { return false };
    let Some(y) = parent.list_at(slot::IfcPolynomialCurve::COEFFICIENTS_Y) else { return false };
    x.len() == 2 && x.iter().all(|v| v.as_float().is_some())
        && x[1].as_float().is_some_and(|v| v.abs() > 1e-12)
        && (2..=3).contains(&y.len()) && y.iter().all(|v| v.as_float().is_some())
}

fn circular_from_radius(h0: f64, g0: f64, signed_radius: f64, u: f64) -> (f64, f64) {
    let angle0 = g0.atan();
    let sine = (angle0.sin() + u / signed_radius).clamp(-1.0, 1.0);
    let cosine = (1.0 - sine * sine).sqrt();
    (h0 + signed_radius * (angle0.cos() - cosine), sine / cosine)
}

fn parabolic(h0: f64, g0: f64, g1: f64, length: f64, u: f64) -> (f64, f64) {
    let k = (g1 - g0) / length;
    (h0 + g0 * u + 0.5 * k * u * u, g0 + k * u)
}

/// Arc tangent to grade `g0` at the start and `g1` after `length`
/// horizontal metres. With θ the tangent angle, x(θ) = R(sin θ − sin θ0)
/// and z(θ) = −R(cos θ − cos θ0), R = length / (sin θ1 − sin θ0) (signed:
/// positive = sag / concave up).
fn circular(h0: f64, g0: f64, g1: f64, length: f64, u: f64) -> (f64, f64) {
    let (s0, c0) = g0.atan().sin_cos();
    let s1 = g1.atan().sin();
    if (s1 - s0).abs() < 1e-12 {
        return (h0 + g0 * u, g0);
    }
    let r = length / (s1 - s0);
    let s = (s0 + u / r).clamp(-1.0, 1.0);
    let c = (1.0 - s * s).sqrt();
    (h0 - r * (c - c0), s / c)
}

#[cfg(test)]
#[path = "gradient_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "gradient_leaf_tests.rs"]
mod leaf_tests;
