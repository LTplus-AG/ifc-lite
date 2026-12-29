// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared depth and work limits for planar and spatial curve traversal.
//! Keep both recursive paths together so the reference walk check sees them.

use super::{axis2_placement_location_and_x_axis_3d, ProfileProcessor, MAX_CURVE_DEPTH};
use crate::extrusion_generic::MIN_SIDE_EDGE_SQ;
use crate::{math::tol, Error, Point2, Point3, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// Both samplers read an IfcCompositeCurveSegment the same way. The spatial
/// sampler also reaches this path for unexpected records in the segment list.
fn segment_parent(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<(DecodedEntity, bool)> {
    let attr = segment
        .attr(slot::IfcCompositeCurveSegment::PARENT_CURVE.index())
        .ok_or_else(|| Error::geometry("CompositeCurveSegment missing ParentCurve".to_string()))?;
    let parent = decoder
        .resolve_ref(attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve ParentCurve".to_string()))?;
    let same_sense = segment
        .logical_at(slot::IfcCompositeCurveSegment::SAME_SENSE.index())
        .unwrap_or(true);
    Ok((parent, same_sense))
}

impl ProfileProcessor {
    /// Process curve with depth tracking to prevent stack overflow
    pub(super) fn process_curve_with_depth(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Vec<Point2<f64>>> {
        if depth > MAX_CURVE_DEPTH {
            return Err(Error::geometry(format!(
                "Curve nesting depth {} exceeds limit {}",
                depth, MAX_CURVE_DEPTH
            )));
        }
        self.spend_curve_node()?;
        match curve.ifc_type {
            IfcType::IfcPolyline => self.process_polyline(curve, decoder),
            IfcType::IfcIndexedPolyCurve => self.process_indexed_polycurve(curve, decoder),
            IfcType::IfcCompositeCurve => {
                self.process_composite_curve_with_depth(curve, decoder, depth)
            }
            IfcType::IfcTrimmedCurve => {
                self.process_trimmed_curve_with_depth(curve, decoder, depth)
            }
            IfcType::IfcCircle => self.process_circle_curve(curve, decoder),
            IfcType::IfcEllipse => self.process_ellipse_curve(curve, decoder),
            // A bare IfcLine projected onto the 2D plane. Rare as a profile curve,
            // but handling it keeps trimmed-line bases (below) from erroring.
            IfcType::IfcLine => Ok(self
                .get_line_points_3d(curve, decoder, 0.0, 1.0)?
                .into_iter()
                .map(|p| Point2::new(p.x, p.y))
                .collect()),
            _ => Err(Error::geometry(format!(
                "Unsupported curve type: {}",
                curve.ifc_type
            ))),
        }
    }

    /// Get 3D curve points with depth tracking to prevent stack overflow
    pub(super) fn get_curve_points_with_depth(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Vec<Point3<f64>>> {
        if depth > MAX_CURVE_DEPTH {
            return Err(Error::geometry(format!(
                "Curve nesting depth {} exceeds limit {}",
                depth, MAX_CURVE_DEPTH
            )));
        }
        self.spend_curve_node()?;
        match curve.ifc_type {
            IfcType::IfcPolyline => self.process_polyline_3d(curve, decoder),
            IfcType::IfcCompositeCurve => {
                self.process_composite_curve_3d_with_depth(curve, decoder, depth)
            }
            // IFC4x3 IfcGradientCurve = IfcCompositeCurve subtype that adds a
            // 2D BaseCurve (attr 2) supplying the horizontal layout + own
            // segments supplying the vertical (z) profile. Points here are the
            // horizontal track (BaseCurve, z = 0); consumers that need the
            // elevation evaluate the profile themselves (`gradient.rs`:
            // IfcLinearPlacement, `AlignmentCurve::from_gradient_curve`).
            IfcType::IfcGradientCurve => {
                if let Some(base_attr) = curve.attr(slot::IfcGradientCurve::BASE_CURVE) {
                    if !base_attr.is_null() {
                        if let Some(base) = decoder.resolve_ref(base_attr)? {
                            return self.get_curve_points_with_depth(&base, decoder, depth + 1);
                        }
                    }
                }
                // No BaseCurve → fall through to the segments-as-composite path
                // so we at least produce something rather than erroring.
                self.process_composite_curve_3d_with_depth(curve, decoder, depth)
            }
            IfcType::IfcCircle => self.process_circle_3d(curve, decoder),
            // On its own 3D placement and closed, like a circle: the 2D fallback
            // below puts it at z = 0 and leaves out the last interval (#15567).
            IfcType::IfcEllipse => self.get_conic_points_trimmed(curve, decoder, None, None),
            IfcType::IfcIndexedPolyCurve => {
                // Native 3D path: handles both IfcCartesianPointList2D (z=0) and
                // IfcCartesianPointList3D, and fits arc segments in the plane of
                // their three control points. Falling through to the 2D fallback
                // would drop the Z coordinate of every 3D point list (issue #631
                // stirrup case).
                self.process_indexed_polycurve_3d(curve, decoder)
            }
            // A bare IfcLine directrix: P(u) = Pnt + u·V over the unit parameter
            // range [0, 1]. Swept-disk solids that reference an untrimmed line
            // rely on the solid's own StartParam/EndParam (applied by the swept
            // processor) for the real extent.
            IfcType::IfcLine => self.get_line_points_3d(curve, decoder, 0.0, 1.0),
            IfcType::IfcTrimmedCurve => {
                // A trimmed IfcLine has a well-defined 3D parametric form that
                // must NOT be flattened through the 2D path (z would be dropped,
                // and the basis IfcLine isn't handled there at all — issue #1164,
                // where a SweptDiskSolid rebar directrix is an IfcTrimmedCurve
                // over an IfcLine and produced an empty mesh).
                if let Some(basis_attr) = curve.attr(slot::IfcTrimmedCurve::BASIS_CURVE) {
                    if let Some(basis) = decoder.resolve_ref(basis_attr)? {
                        match basis.ifc_type {
                            IfcType::IfcLine => {
                                return self.process_trimmed_line_3d(curve, &basis, decoder);
                            }
                            // A trimmed circle/ellipse must be sampled against its
                            // own 3D placement. The 2D fallback below lifts with
                            // z=0 and drops any out-of-plane component — rebar
                            // bend arcs live in the XZ plane, so flattening them
                            // twisted the swept tube (issue #1348).
                            IfcType::IfcCircle | IfcType::IfcEllipse => {
                                return self.process_trimmed_conic_3d(curve, &basis, decoder);
                            }
                            _ => {}
                        }
                    }
                }
                // Other basis curves (splines): get 2D points and lift to 3D.
                let points_2d = self.process_trimmed_curve_with_depth(curve, decoder, depth)?;
                Ok(points_2d
                    .into_iter()
                    .map(|p| Point3::new(p.x, p.y, 0.0))
                    .collect())
            }
            _ => {
                // Fallback: try 2D curve and convert to 3D
                let points_2d = self.process_curve_with_depth(curve, decoder, depth)?;
                Ok(points_2d
                    .into_iter()
                    .map(|p| Point3::new(p.x, p.y, 0.0))
                    .collect())
            }
        }
    }

    /// Process composite curve into 3D points
    fn process_composite_curve_3d_with_depth(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Vec<Point3<f64>>> {
        let segments_attr = curve
            .attr(slot::IfcCompositeCurve::SEGMENTS)
            .ok_or_else(|| Error::geometry("CompositeCurve missing Segments".to_string()))?;

        let segments = decoder.resolve_ref_list(segments_attr)?;
        let mut result = Vec::new();
        // Terminal of the last sparsely sampled IfcCurveSegment (fallback path
        // below), appended after the loop so a `DistanceAlong` inside the
        // final segment doesn't clamp to that segment's start (#859).
        let mut last_curve_segment_terminal: Option<Point3<f64>> = None;

        for segment in segments {
            // IFC4x3 IfcCurveSegment (0 Transition, 1 Placement, 2 SegmentStart,
            // 3 SegmentLength, 4 ParentCurve) differs from IFC2x3/IFC4
            // IfcCompositeCurveSegment. Line / circle / clothoid parents are
            // sampled densely (`curve_segment.rs`, #5327) so arcs stay arcs;
            // other parents fall back to one point per segment (its
            // Placement.Location), which the linear-placement sampler
            // interpolates between (#859).
            if segment.ifc_type == IfcType::IfcCurveSegment {
                if let Some(points) =
                    crate::curve_segment::try_sample_curve_segment(&segment, decoder).transpose()?
                {
                    for p in points {
                        if result.last().is_none_or(|last: &Point3<f64>| {
                            (last - p).norm() > tol::POINT_COINCIDENT_EPS
                        }) {
                            result.push(p);
                        }
                    }
                    last_curve_segment_terminal = None;
                    continue;
                }
                if let Some(placement_attr) = segment.attr(slot::IfcCurveSegment::PLACEMENT) {
                    if !placement_attr.is_null() {
                        if let Some(placement) = decoder.resolve_ref(placement_attr)? {
                            let (origin, x_axis) =
                                axis2_placement_location_and_x_axis_3d(&placement, decoder)?;
                            if result.last().is_none_or(|last: &Point3<f64>| {
                                (last - origin).norm() > tol::POINT_COINCIDENT_EPS
                            }) {
                                result.push(origin);
                            }
                            // Stash the segment's projected terminal in
                            // case this turns out to be the last segment.
                            // SegmentLength may be wrapped in an
                            // IfcLengthMeasure typed record or be a bare REAL.
                            let segment_length = segment
                                .attr(slot::IfcCurveSegment::SEGMENT_LENGTH)
                                .and_then(|value| value.as_float())
                                .unwrap_or(0.0);
                            last_curve_segment_terminal = (segment_length > tol::LENGTH_ZERO_EPS)
                                .then(|| origin + x_axis * segment_length);
                            continue;
                        }
                    }
                }
                // No placement resolved; present unsupported/unreadable frames error above.
                last_curve_segment_terminal = None;
                continue;
            }
            // Non-IfcCurveSegment branch (IfcCompositeCurveSegment): the
            // explicit ParentCurve samples below already give us the segment
            // end, so clear the stashed terminal.
            last_curve_segment_terminal = None;

            let (parent_curve, same_sense) = segment_parent(&segment, decoder)?;
            let mut segment_points =
                self.get_curve_points_with_depth(&parent_curve, decoder, depth + 1)?;

            if !same_sense {
                segment_points.reverse();
            }

            // Skip first point if we already have points (avoid duplicates)
            if !result.is_empty() && !segment_points.is_empty() {
                result.extend(segment_points.into_iter().skip(1));
            } else {
                result.extend(segment_points);
            }
        }

        // Terminal of a sparsely sampled last segment (exact for straight
        // segments, tangent approximation for curves) — see above.
        if let Some(terminal) = last_curve_segment_terminal {
            if result.last().is_none_or(|last: &Point3<f64>| {
                (last - terminal).norm() > tol::POINT_COINCIDENT_EPS
            }) {
                result.push(terminal);
            }
        }

        Ok(result)
    }

    /// Process trimmed curve
    /// IfcTrimmedCurve: BasisCurve, Trim1, Trim2, SenseAgreement, MasterRepresentation
    fn process_trimmed_curve_with_depth(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Vec<Point2<f64>>> {
        let basis_attr = curve
            .attr(slot::IfcTrimmedCurve::BASIS_CURVE)
            .ok_or_else(|| Error::geometry("TrimmedCurve missing BasisCurve".to_string()))?;

        let basis_curve = decoder
            .resolve_ref(basis_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve BasisCurve".to_string()))?;

        // MasterRepresentation (attribute 4) selects which trim flavour wins when
        // both an IfcParameterValue and an IfcCartesianPoint are supplied for the
        // same Trim*. `.CARTESIAN.` means resolve the bounds from the points;
        // anything else (`.PARAMETER.`, `.UNSPECIFIED.`, or missing) keeps the
        // parameter-first behaviour. Either way `extract_trim_select` falls back
        // to whichever flavour is actually present.
        let prefer_cartesian =
            curve.enum_at(slot::IfcTrimmedCurve::MASTER_REPRESENTATION) == Some("CARTESIAN");

        let trim1 = curve
            .attr(slot::IfcTrimmedCurve::TRIM1)
            .map(|v| self.extract_trim_select(v, prefer_cartesian, decoder))
            .transpose()?
            .flatten();
        let trim2 = curve
            .attr(slot::IfcTrimmedCurve::TRIM2)
            .map(|v| self.extract_trim_select(v, prefer_cartesian, decoder))
            .transpose()?
            .flatten();

        let sense = curve
            .logical_at(slot::IfcTrimmedCurve::SENSE_AGREEMENT)
            .unwrap_or(true);

        // Process basis curve based on type
        match basis_curve.ifc_type {
            IfcType::IfcCircle | IfcType::IfcEllipse => {
                self.process_trimmed_conic(&basis_curve, trim1, trim2, sense, decoder)
            }
            IfcType::IfcLine => {
                // Apply the trim parametrically in 3D, then project to 2D. The
                // generic fallback would call process_curve_with_depth on the raw
                // line and silently drop Trim1/Trim2 (the unit-length segment).
                Ok(self
                    .process_trimmed_line_3d(curve, &basis_curve, decoder)?
                    .into_iter()
                    .map(|p| Point2::new(p.x, p.y))
                    .collect())
            }
            _ => {
                // Fallback: try to process as a regular curve (with depth tracking)
                self.process_curve_with_depth(&basis_curve, decoder, depth + 1)
            }
        }
    }

    /// Process composite curve into 2D points
    /// IfcCompositeCurve: Segments (list of IfcCompositeCurveSegment), SelfIntersect
    fn process_composite_curve_with_depth(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Vec<Point2<f64>>> {
        let segments_attr = curve
            .attr(slot::IfcCompositeCurve::SEGMENTS)
            .ok_or_else(|| Error::geometry("CompositeCurve missing Segments".to_string()))?;

        let segments = decoder.resolve_ref_list(segments_attr)?;
        let mut all_points: Vec<Point2<f64>> = Vec::new();
        let mut joins = Vec::new();

        for segment in segments {
            if segment.ifc_type != IfcType::IfcCompositeCurveSegment {
                continue;
            }

            let (parent_curve, same_sense) = segment_parent(&segment, decoder)?;
            let mut segment_points =
                self.process_curve_with_depth(&parent_curve, decoder, depth + 1)?;

            if !same_sense {
                segment_points.reverse();
            }

            // Record only segment joins without a side wall. Preserve the
            // f64 samples until we know the rim actually splits in f32.
            if let (Some(a), Some(b)) = (all_points.last(), segment_points.first()) {
                if a != b && (a - b).norm_squared() < MIN_SIDE_EDGE_SQ {
                    joins.push(all_points.len());
                }
            }
            for pt in segment_points {
                if all_points.last() != Some(&pt) {
                    all_points.push(pt);
                }
            }
        }

        reconcile_composite_joins(&mut all_points, &joins, depth);
        Ok(all_points)
    }
}

/// Preserve f32-shared joins (#12381) unless a split needs repair (#57084).
#[cold] #[inline(never)]
fn reconcile_composite_joins(all_points: &mut Vec<Point2<f64>>, joins: &[usize], depth: u32) {
    let distinct = |a: &Point2<f64>, b: &Point2<f64>| a.x as f32 != b.x as f32 || a.y as f32 != b.y as f32;
    let mut split = joins.iter().any(|&i| distinct(&all_points[i - 1], &all_points[i]));
    if let [first, _, .., last] = all_points.as_mut_slice() {
        if depth == 0 && (*last - *first).norm_squared() < MIN_SIDE_EDGE_SQ && distinct(first, last) {
            *last = *first; split = true;
        }
    }
    if !split { return; }
    let (mut next_join, mut kept) = (0usize, 1usize);
    for i in 1..all_points.len() {
        let is_join = next_join < joins.len() && joins[next_join] == i;
        if is_join { next_join += 1; }
        if is_join && (all_points[i] - all_points[kept - 1]).norm_squared() < MIN_SIDE_EDGE_SQ { continue; }
        all_points[kept] = all_points[i];
        kept += 1;
    }
    all_points.truncate(kept);
}
