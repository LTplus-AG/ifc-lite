// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcCenterLineProfileDef`: a band of constant thickness along a curve.
//!
//! Each segment of the sampled curve becomes one piece as wide as the
//! thickness, and the profile is the union of the pieces. The union gives a
//! bend its mitred corner, and gives a defined, simple outline where the band
//! crosses itself or bends tighter than its own width.

use super::steel_shapes::require_positive;
use super::{ProfileProcessor, MAX_CURVE_DEPTH};
use crate::bool2d::union_contours_to_shapes;
use crate::math::v2::{self, P2};
use crate::math::tol;
use crate::profile::Profile2D;
use crate::{Error, Point2, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// Segments one centre line may have. A curve that keeps crossing itself has
/// about the square of this many crossings, so the union is refused before it
/// starts. Real cold-formed sections have tens of segments.
const MAX_SEGMENTS: usize = 4096;

/// A corner is mitred while its tip stays within this many half thicknesses of
/// the centre line, and cut off straight beyond that. Four keeps every bend up
/// to about 150 degrees sharp.
const MITRE_LIMIT: f64 = 4.0;

impl ProfileProcessor {
    /// Process a centre-line profile
    /// IfcCenterLineProfileDef: ProfileType, ProfileName, Curve, Thickness
    ///
    /// The band reaches half of `Thickness` to each side of `Curve`, with
    /// square ends. A closed curve gives a ring.
    pub(super) fn process_center_line(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        let thickness = profile
            .real_at(slot::IfcCenterLineProfileDef::THICKNESS)
            .ok_or_else(|| Error::geometry("CenterLine missing Thickness".to_string()))?;
        require_positive(f64::from(thickness as f32), "CenterLine Thickness")?;

        let curve_attr = profile
            .attr(slot::IfcCenterLineProfileDef::CURVE)
            .ok_or_else(|| Error::geometry("CenterLine missing Curve".to_string()))?;
        let curve = decoder
            .resolve_ref(curve_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve CenterLine Curve".to_string()))?;
        self.check_conics(&curve, decoder, 0)?;
        let sampled = self.process_curve(&curve, decoder)?;

        // A whole conic is sampled without repeating its first point.
        let whole_conic = matches!(curve.ifc_type, IfcType::IfcCircle | IfcType::IfcEllipse);
        band(&sampled, whole_conic, thickness / 2.0)
    }

    /// Refuse a circle or ellipse in `curve` whose radii are missing or not
    /// positive. The samplers, which other profiles share, draw one with a
    /// radius of 1 or turned round, and the band would follow that. This visits
    /// the curves `process_curve` does, within the same limits; what else is
    /// wrong with them is left for it to report.
    fn check_conics(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<()> {
        if depth > MAX_CURVE_DEPTH {
            return Err(Error::geometry(format!(
                "Curve nesting depth {depth} exceeds limit {MAX_CURVE_DEPTH}"
            )));
        }
        self.spend_curve_nodes(1)?;
        match curve.ifc_type {
            IfcType::IfcCircle => radius(curve.real_at(slot::IfcCircle::RADIUS), "Radius"),
            IfcType::IfcEllipse => {
                radius(curve.real_at(slot::IfcEllipse::SEMI_AXIS1), "SemiAxis1")?;
                radius(curve.real_at(slot::IfcEllipse::SEMI_AXIS2), "SemiAxis2")
            }
            IfcType::IfcTrimmedCurve => {
                let Some(basis) = curve.attr(slot::IfcTrimmedCurve::BASIS_CURVE) else {
                    return Ok(());
                };
                match decoder.resolve_ref(basis)? {
                    Some(basis) => self.check_conics(&basis, decoder, depth + 1),
                    None => Ok(()),
                }
            }
            IfcType::IfcCompositeCurve => {
                let Some(segments) = curve.attr(slot::IfcCompositeCurve::SEGMENTS) else {
                    return Ok(());
                };
                for segment in decoder.resolve_ref_list(segments)? {
                    if segment.ifc_type != IfcType::IfcCompositeCurveSegment {
                        continue;
                    }
                    let Some(parent) = segment.attr(slot::IfcCompositeCurveSegment::PARENT_CURVE) else {
                        continue;
                    };
                    if let Some(parent) = decoder.resolve_ref(parent)? {
                        self.check_conics(&parent, decoder, depth + 1)?;
                    }
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

/// A radius or semi axis of the centre line: present, finite and positive.
fn radius(value: Option<f64>, name: &str) -> Result<()> {
    let value =
        value.ok_or_else(|| Error::geometry(format!("CenterLine Curve missing {name}")))?;
    require_positive(value, &format!("CenterLine Curve {name}"))
}

/// The area within `half` of the polyline `sampled`, with square ends.
fn band(sampled: &[Point2<f64>], closed: bool, half: f64) -> Result<Profile2D> {
    let (points, closed) = distinct_points(sampled, closed)?;
    let n = points.len();
    let segments = if closed { n } else { n - 1 };
    if segments > MAX_SEGMENTS {
        return Err(Error::geometry(format!(
            "CenterLine Curve has {segments} segments, over {MAX_SEGMENTS}"
        )));
    }

    let directions: Vec<P2> = (0..segments)
        .map(|i| {
            let along = v2::sub(points[(i + 1) % n], points[i]);
            v2::scale(along, 1.0 / v2::norm(along))
        })
        .collect();

    if segments == 1 {
        let side = v2::scale(left_of(directions[0]), half);
        let [a, b] = [points[0], points[1]];
        return Ok(Profile2D::new(
            [v2::sub(a, side), v2::sub(b, side), v2::add(b, side), v2::add(a, side)]
                .map(to_point)
                .to_vec(),
        ));
    }

    let mut pieces = Vec::with_capacity(segments);
    for i in 0..segments {
        let direction = directions[i];
        let bend_before = (closed || i > 0)
            .then(|| (directions[(i + segments - 1) % segments], direction));
        let bend_after = (closed || i + 1 < segments)
            .then(|| (direction, directions[(i + 1) % segments]));
        let (start, end) = (points[i], points[(i + 1) % n]);

        let (start_right, start_left) = corners(start, direction, bend_before, half);
        let (end_right, end_left) = corners(end, direction, bend_after, half);
        // The curve's own points are corners of the piece, so that neighbours
        // share whole edges and the union leaves no crack between them.
        pieces.push(
            [start, start_right, end_right, end, end_left, start_left]
                .map(to_point)
                .to_vec(),
        );
        if let Some((_, next)) = bend_after {
            pieces.extend(cut_off_corner(end, direction, next, half));
        }
    }

    let mut shapes = union_contours_to_shapes(&pieces);
    match (shapes.pop(), shapes.is_empty()) {
        (Some(shape), true) => Ok(shape),
        _ => Err(Error::geometry(
            "CenterLine outline is not one connected area".to_string(),
        )),
    }
}

/// `sampled` without repeated neighbours, and whether it closes on itself: it
/// is known to (`closed`), or its last point repeats its first.
fn distinct_points(sampled: &[Point2<f64>], closed: bool) -> Result<(Vec<P2>, bool)> {
    let mut points: Vec<P2> = Vec::with_capacity(sampled.len());
    for point in sampled {
        let point = [point.x, point.y];
        // Meshes store f32, and a value beyond its range has no place in one.
        if !point.iter().all(|c| (*c as f32).is_finite()) {
            return Err(Error::geometry(
                "CenterLine Curve has a point that is not finite in f32".to_string(),
            ));
        }
        if points.last().is_none_or(|last| !coincident(*last, point)) {
            points.push(point);
        }
    }
    let repeats_first = points.len() > 3 && coincident(points[0], points[points.len() - 1]);
    if repeats_first {
        points.pop();
    }
    if points.len() < 2 {
        return Err(Error::geometry(
            "CenterLine Curve needs two distinct points".to_string(),
        ));
    }
    let closed = (closed || repeats_first) && points.len() > 2;
    Ok((points, closed))
}

fn coincident(a: P2, b: P2) -> bool {
    v2::dist(a, b) <= tol::CURVE_JUNCTION_EPS
}

/// The corners of a piece to the right and left of its end at `point`. `bend`
/// is the direction of the curve before and after that point. The corner on
/// the outside of the bend moves to the mitre tip. The inside one stays square:
/// it lies in the neighbour's piece, and moving it could fold a short piece
/// over itself.
fn corners(point: P2, direction: P2, bend: Option<(P2, P2)>, half: f64) -> (P2, P2) {
    let side = v2::scale(left_of(direction), half);
    let (mut right, mut left) = (v2::sub(point, side), v2::add(point, side));
    if let Some((before, after)) = bend {
        if let Some(tip) = mitre(before, after, half) {
            if v2::cross(before, after) > 0.0 {
                right = v2::sub(point, tip);
            } else {
                left = v2::add(point, tip);
            }
        }
    }
    (right, left)
}

/// Offset from a joint to where the left sides of its two segments meet, or
/// `None` when the bend is too sharp for a mitre. The right sides meet at the
/// opposite offset.
fn mitre(a: P2, b: P2, half: f64) -> Option<P2> {
    // Twice the squared cosine of half the bend; the tip is `half / cosine` away.
    let opening = 1.0 + v2::dot(a, b);
    if opening * MITRE_LIMIT * MITRE_LIMIT < 2.0 {
        return None;
    }
    Some(v2::scale(v2::add(left_of(a), left_of(b)), half / opening))
}

/// The triangle that fills the outside of a bend too sharp for a mitre.
fn cut_off_corner(joint: P2, a: P2, b: P2, half: f64) -> Option<Vec<Point2<f64>>> {
    if mitre(a, b, half).is_some() {
        return None;
    }
    let outside = if v2::cross(a, b) > 0.0 { -half } else { half };
    let corner = |direction| v2::add(joint, v2::scale(left_of(direction), outside));
    Some([joint, corner(a), corner(b)].map(to_point).to_vec())
}

/// The unit normal to the left of a unit direction.
fn left_of(direction: P2) -> P2 {
    [-direction[1], direction[0]]
}

fn to_point(p: P2) -> Point2<f64> {
    Point2::new(p[0], p[1])
}
