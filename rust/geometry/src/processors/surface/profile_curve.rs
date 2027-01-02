// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sample the profile curve of a linear extrusion into ordered 2D points.

use super::curve_walk::{CurveWalk, SEAM_EPS};
use super::SurfaceOfLinearExtrusionProcessor;
use crate::{Error, Point2, ProfileProcessor, Result, TessellationQuality};
use ifc_lite_core::{slot, EntityDecoder, IfcSchema, IfcType};

impl SurfaceOfLinearExtrusionProcessor {
    /// Longest nested-curve chain the profile sampler will follow. See
    /// `curve_points_guarded` for why this sits alongside the visited set.
    const MAX_CURVE_NESTING_DEPTH: u32 = 32;

    pub(super) fn get_profile_curve_points(
        profile_id: u32,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        Self::sample_profile(profile_id, decoder, TessellationQuality::Medium)
    }

    pub(super) fn sample_profile(
        profile_id: u32,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<Vec<Point2<f64>>> {
        let profile = decoder.decode_by_id(profile_id)?;

        // Only arbitrary profiles store a curve at slot 2. For parametric
        // profiles it is the local placement, applied by ProfileProcessor.
        let kind = &profile.ifc_type;
        // Subtypes add voids or a centre-line thickness that one strip cannot represent.
        let curve_slot = if matches!(kind, IfcType::IfcArbitraryOpenProfileDef) {
            slot::IfcArbitraryOpenProfileDef::CURVE
        } else if matches!(kind, IfcType::IfcArbitraryClosedProfileDef) {
            slot::IfcArbitraryClosedProfileDef::OUTER_CURVE
        } else {
            let unsupported = || Error::geometry_fmt(format_args!("Unsupported SweptCurve profile {kind}"));
            if !kind.is_subtype_of(IfcType::IfcParameterizedProfileDef)
                || profile.enum_at(slot::IfcProfileDef::PROFILE_TYPE) != Some("CURVE")
            {
                return Err(unsupported());
            }
            let outline = ProfileProcessor::new(IfcSchema::new()).process(&profile, decoder, quality)?;
            // A strip represents one boundary. Never drop an inner ring.
            if !outline.holes.is_empty() {
                return Err(unsupported());
            }
            let mut points = outline.outer;
            // The strip emitter joins consecutive pairs only.
            if let Some(first) = points.first().copied() {
                if points.last() != Some(&first) {
                    points.push(first);
                }
            }
            return Ok(points);
        };
        let curve_attr = profile
            .attr(curve_slot.index())
            .ok_or_else(|| Error::geometry("Profile missing curve".to_string()))?;

        let curve_id = curve_attr
            .as_entity_ref()
            .ok_or_else(|| Error::geometry("Expected entity reference for curve".to_string()))?;

        Self::curve_points_guarded(curve_id, decoder, 0, &mut CurveWalk::new())
    }

    /// Sample a CURVE (not a profile) into 2D points.
    ///
    /// Split out of `get_profile_curve_points` because
    /// `extract_composite_curve_points` was calling that function with a
    /// segment's `ParentCurve` id — a curve where a profile was expected. It
    /// read attribute 2 of the curve as "the profile's curve", and an
    /// `IfcPolyline` has no attribute 2, so every composite-curve profile
    /// errored on each segment, had the error swallowed by the caller's
    /// `if let Ok(..)`, and returned `Ok(vec![])`. Silently: no points, no
    /// error, indistinguishable from a legitimately empty profile.
    ///
    /// Guarded by BOTH a visited set and a depth cap, because they bound
    /// different things. The set stops cycles and fan-out --
    /// `extract_composite_curve_points` loops over segments, so `k` segments
    /// each leading back cost `O(k^depth)` and a cap alone would trade the
    /// abort for a hang. The cap stops a long ACYCLIC chain, where every
    /// insert succeeds, the set never fires, and the recursion aborts on stack
    /// depth alone (Codex, #2871/#2872 review). Neither substitutes for the
    /// other (#2866).
    fn curve_points_guarded(
        curve_id: u32,
        decoder: &mut EntityDecoder,
        depth: u32,
        walk: &mut CurveWalk,
    ) -> Result<Vec<Point2<f64>>> {
        // Refused, not `Ok(empty)`: the composite caller accumulates, so an
        // empty cycle or depth-capped branch was a silently SHORTER curve
        // (#7688). Both still terminate; they now say so.
        if depth >= Self::MAX_CURVE_NESTING_DEPTH {
            return Err(Error::geometry_fmt(format_args!(
                "Curve nesting exceeds {} at #{curve_id}",
                Self::MAX_CURVE_NESTING_DEPTH
            )));
        }
        if !walk.seen.insert(curve_id) {
            return Err(Error::geometry_fmt(format_args!("Cyclic curve reference at #{curve_id}")));
        }
        walk.spend()?;
        let out = Self::curve_points_inner(curve_id, decoder, depth, walk);
        // PATH-scoped: removed on the way out. A global set would be a memo
        // that returns the WRONG value -- it hands back an empty vec rather
        // than the points it computed the first time -- and the caller
        // ACCUMULATES, so a ParentCurve legitimately reused by two segments
        // would contribute once and silently shorten the profile.
        walk.seen.remove(&curve_id);
        out
    }

    fn curve_points_inner(
        curve_id: u32,
        decoder: &mut EntityDecoder,
        depth: u32,
        walk: &mut CurveWalk,
    ) -> Result<Vec<Point2<f64>>> {

        // Get curve entity to determine type
        let curve = decoder.decode_by_id(curve_id)?;

        match curve.ifc_type {
            IfcType::IfcPolyline => {
                // IfcPolyline: attribute 0 is Points (list of IfcCartesianPoint)
                let point_ids = decoder
                    .get_polyloop_point_ids_fast(curve_id)
                    .ok_or_else(|| Error::geometry("Failed to get polyline points".to_string()))?;

                // A point that does not resolve refuses the whole curve, never
                // the one corner: a polyline one vertex short is a different
                // outline, meshed as if it were the authored one. Same rule as
                // `helpers::extract_loop_points_by_id`.
                let mut points = Vec::with_capacity(point_ids.len());
                for point_id in point_ids {
                    let (x, y, z) = decoder.get_cartesian_point_fast(point_id).ok_or_else(|| {
                        Error::geometry_fmt(format_args!("Polyline point #{point_id} did not resolve"))
                    })?;
                    // The swept curve is a 2D profile curve. A point off its
                    // plane is refused, never flattened into a different
                    // curve (#7688 review).
                    if z != 0.0 {
                        return Err(Error::geometry_fmt(format_args!(
                            "Polyline point #{point_id} lies off the profile plane (z = {z})"
                        )));
                    }
                    points.push(Point2::new(x, y));
                }
                Ok(points)
            }
            IfcType::IfcCompositeCurve => {
                // Handle composite curves by extracting segments
                Self::extract_composite_curve_points(curve_id, decoder, depth, walk)
            }
            // Any other curve is refused, never read as raw bytes: the old
            // fallback took the first nested list as points, which is a
            // B-spline's control polygon or a trimmed curve's Trim1 (#7688,
            // PROC-S1). Refused, the item stays visibly unmeshed, as it was
            // while this processor was not registered.
            other => Err(Error::geometry_fmt(format_args!(
                "SurfaceOfLinearExtrusion SweptCurve: unsupported curve {other}"
            ))),
        }
    }

    /// Extract points from a composite curve
    fn extract_composite_curve_points(
        curve_id: u32,
        decoder: &mut EntityDecoder,
        depth: u32,
        walk: &mut CurveWalk,
    ) -> Result<Vec<Point2<f64>>> {
        let curve = decoder.decode_by_id(curve_id)?;

        let segments_attr = curve
            .attr(slot::IfcCompositeCurve::SEGMENTS)
            .ok_or_else(|| Error::geometry("CompositeCurve missing Segments".to_string()))?;

        let segment_refs = segments_attr
            .as_list()
            .ok_or_else(|| Error::geometry("Expected segment list".to_string()))?;

        let mut all_points: Vec<Point2<f64>> = Vec::new();

        for seg_ref in segment_refs {
            let seg_id = seg_ref.as_entity_ref().ok_or_else(|| {
                Error::geometry("Expected entity reference for segment".to_string())
            })?;

            let segment = decoder.decode_by_id(seg_id)?;

            // A malformed reference can resolve to a different record type.
            let parent_curve_attr = segment
                .attr(slot::IfcCompositeCurveSegment::PARENT_CURVE.index())
                .ok_or_else(|| Error::geometry("Segment missing ParentCurve".to_string()))?;

            let parent_curve_id = parent_curve_attr.as_entity_ref().ok_or_else(|| {
                Error::geometry("Expected entity reference for parent curve".to_string())
            })?;

            // IfcCompositeCurveSegment.SameSense: when false the segment
            // traverses its ParentCurve BACKWARDS. Nothing applied it before
            // because no segment ever produced points to orient -- the dispatch
            // bug below meant every one came back empty, so a reversed segment
            // and a forward one were indistinguishable.
            let same_sense = segment
                .logical_at(slot::IfcCompositeCurveSegment::SAME_SENSE.index())
                .ok_or_else(|| {
                    let _counted = decoder.refuse_malformed(segment.id);
                    Error::geometry_fmt(format_args!("Invalid SameSense on IfcCompositeCurveSegment #{seg_id}"))
                })?;

            // The ParentCurve is a CURVE, not a profile. Routing it through the
            // profile entry point read its attribute 2 as "the curve" and
            // dropped every segment (#2866). A segment that does not read
            // refuses the curve: skipping it meshed a SHORTER curve as if it
            // were the authored one (#7688, the rule of #3421).
            let mut segment_points =
                Self::curve_points_guarded(parent_curve_id, decoder, depth + 1, walk)?;
            if !same_sense {
                segment_points.reverse();
            }
            // Drop the seam point only when it ACTUALLY duplicates the
            // previous segment's end. A `.DISCONTINUOUS.` transition, or a
            // gap from a malformed file, leaves a real point that an
            // unconditional skip would eat.
            let drop_seam = match (all_points.last(), segment_points.first()) {
                (Some(prev), Some(next)) => {
                    (prev.x - next.x).abs() < SEAM_EPS && (prev.y - next.y).abs() < SEAM_EPS
                }
                _ => false,
            };
            all_points.extend(segment_points.into_iter().skip(usize::from(drop_seam)));
        }

        Ok(all_points)
    }
}
