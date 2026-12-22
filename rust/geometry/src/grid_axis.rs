// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The course of an `IfcGridAxis.AxisCurve` (#14108, #14579), as the points it
//! is drawn through. This is the one reader behind the symbolic overlay and the
//! WASM grid API. The curve itself is sampled by [`ProfileProcessor`], as a
//! sweep directrix is; this module decides which curves are admitted and how
//! much of the file one grid may read.

use crate::curve_source::{circle_basis, line_basis, trim_bound, CartesianTrimRead};
use crate::profiles::{indexed_segment, ProfileProcessor};
use crate::tessellation::TessellationQuality;
use crate::trimmed_curve::TrimSelectors;
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType};

/// Most points one axis may list in the file, and most it may be drawn with.
/// Real axes have two, or a few hundred for a faceted arc. A longer one refuses
/// the axis. The snap reader in `packages/create/src/in-store/extract-grids.ts`
/// has the same cap.
const MAX_GRID_AXIS_POINTS: usize = 4096;

/// Most points one reader reads and returns over all its axes. Many axes may
/// reference one large curve, so the cap per axis alone does not bound a file.
const MAX_GRID_POINTS: usize = 1 << 22;

/// Reads the axis curves of one file.
pub struct GridAxisReader {
    sampler: ProfileProcessor,
    points_left: usize,
}

impl Default for GridAxisReader {
    fn default() -> Self {
        Self {
            sampler: ProfileProcessor::new(IfcSchema::new()),
            points_left: MAX_GRID_POINTS,
        }
    }
}

impl GridAxisReader {
    /// The points of `curve`, in its own frame, in raw file units and in curve
    /// order, with z = 0 for a 2D curve. A straight two-point axis gives its two
    /// authored points; an arc gives enough points to follow it.
    ///
    /// Reads an `IfcPolyline`, an `IfcIndexedPolyCurve` with or without arcs, an
    /// `IfcTrimmedCurve` of a line, circle or ellipse, a whole `IfcCircle`, and
    /// an `IfcCompositeCurve` of these.
    ///
    /// `None` for any other curve, for one with an unreadable part (#7779), and
    /// for one past the point cap. An axis is never drawn along a guessed line.
    pub fn points(
        &mut self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<Vec<[f64; 3]>> {
        let allowed = MAX_GRID_AXIS_POINTS.min(self.points_left);
        let mut left = allowed;
        let admitted = admit(curve, decoder, &mut left);
        self.points_left -= allowed - left; // A refused curve was read too.
        admitted?;

        // The finest level: a radial grid runs over tens of metres, where the
        // default arcs of a profile stand visibly off the curve.
        let points = self
            .sampler
            .get_curve_points(curve, decoder, TessellationQuality::Highest)
            .ok()?;
        self.points_left = self.points_left.saturating_sub(points.len());
        if points.len() < 2 || points.len() > MAX_GRID_AXIS_POINTS {
            return None;
        }
        let finite = points.iter().all(|p| p.iter().all(|c| c.is_finite()));
        finite.then(|| points.into_iter().map(Into::into).collect())
    }
}

/// First and last point of a grid axis curve, in its own frame and raw file
/// units. The line between them is a chord on a curved axis.
#[deprecated(note = "use `GridAxisReader::points`, which follows the curve")]
pub fn grid_axis_endpoints(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<([f64; 3], [f64; 3])> {
    let points = GridAxisReader::default().points(curve, decoder)?;
    Some((*points.first()?, *points.last()?))
}

/// Walk what `curve` lists, taking one of `left` per point, index and nested
/// curve, before any of it is sampled. Each step costs at least one, so a curve
/// that contains itself runs out like a long one. `None` when `left` runs out,
/// or at a part the sampler would skip, default or not follow.
fn admit(curve: &DecodedEntity, decoder: &mut EntityDecoder, left: &mut usize) -> Option<()> {
    let mut spend = |cost: usize| {
        let rest = left.checked_sub(cost.max(1));
        *left = rest.unwrap_or(0);
        rest.map(|_| ())
    };
    let mut pending = vec![curve.id];
    while let Some(id) = pending.pop() {
        let curve = decoder.decode_by_id(id).ok()?;
        match curve.ifc_type {
            IfcType::IfcPolyline => {
                let points = curve.attr(slot::IfcPolyline::POINTS)?.as_list()?;
                spend(points.len())?;
                points
                    .iter()
                    .try_for_each(|p| p.as_entity_ref().map(|_| ()))?;
            }
            IfcType::IfcIndexedPolyCurve => spend(indexed_points(&curve, decoder)?)?,
            IfcType::IfcCircle => {
                spend(1)?;
                circle_basis(&curve, decoder).ok()?;
            }
            IfcType::IfcTrimmedCurve => {
                spend(1)?;
                trimmed(&curve, decoder)?;
            }
            IfcType::IfcCompositeCurve => {
                let segments = curve.attr(slot::IfcCompositeCurve::SEGMENTS)?.as_list()?;
                spend(segments.len())?;
                for segment in segments {
                    let segment = decoder.decode_by_id(segment.as_entity_ref()?).ok()?;
                    if segment.ifc_type != IfcType::IfcCompositeCurveSegment {
                        return None;
                    }
                    pending.push(segment.ref_at(slot::IfcCompositeCurveSegment::PARENT_CURVE)?);
                }
            }
            _ => return None,
        }
    }
    Some(())
}

/// How many points an indexed curve lists or runs through, whichever is more,
/// or `None` when a segment names a point that is not there.
fn indexed_points(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<usize> {
    let list = decoder
        .decode_by_id(curve.ref_at(slot::IfcIndexedPolyCurve::POINTS)?)
        .ok()?;
    let coord_slot = match list.ifc_type {
        IfcType::IfcCartesianPointList2D => slot::IfcCartesianPointList2D::COORD_LIST,
        IfcType::IfcCartesianPointList3D => slot::IfcCartesianPointList3D::COORD_LIST,
        _ => return None,
    };
    let rows = list.attr(coord_slot)?.as_list()?.len();
    let Some(segments) = curve
        .attr(slot::IfcIndexedPolyCurve::SEGMENTS)
        .filter(|a| !a.is_null())
    else {
        return Some(rows);
    };
    let known = |index: &AttributeValue| {
        index
            .as_float()
            .is_some_and(|f| f >= 1.0 && f.fract() == 0.0 && f <= rows as f64)
    };
    // Adjoining segments share a point, so each one adds its indices less one.
    let mut run = 1;
    for segment in segments.as_list()? {
        let (is_arc, indices) = indexed_segment(segment);
        let indices = indices?;
        if indices.len() < 2 || (is_arc && indices.len() != 3) {
            return None;
        }
        run += indices.len() - 1;
        if run > MAX_GRID_AXIS_POINTS {
            break; // Refused by its length: read no further.
        }
        if !indices.iter().all(known) {
            return None;
        }
    }
    Some(rows.max(run))
}

/// A trimmed line or conic whose basis and two trims can all be read. The
/// sampler has defaults for a direction, a radius or a trim that is missing,
/// which would draw an axis the file never states.
fn trimmed(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<()> {
    let basis = decoder
        .decode_by_id(curve.ref_at(slot::IfcTrimmedCurve::BASIS_CURVE)?)
        .ok()?;
    match basis.ifc_type {
        IfcType::IfcLine => {
            line_basis(&basis, decoder).ok()?;
        }
        IfcType::IfcCircle => {
            circle_basis(&basis, decoder).ok()?;
        }
        // The sampler itself refuses a Position that does not read.
        IfcType::IfcEllipse => {
            for semi_axis in [slot::IfcEllipse::SEMI_AXIS1, slot::IfcEllipse::SEMI_AXIS2] {
                basis
                    .real_at(semi_axis)
                    .filter(|r| r.is_finite() && *r > 0.0)?;
            }
        }
        _ => return None,
    }
    let trims = TrimSelectors::read(curve);
    for trim in [trims.first, trims.second] {
        trim_bound(
            trim,
            trims.cartesian,
            CartesianTrimRead::CanonicalLeaf,
            decoder,
        )
        .ok()??;
    }
    Some(())
}
