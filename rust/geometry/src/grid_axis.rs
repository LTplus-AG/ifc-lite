// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The course of an `IfcGridAxis.AxisCurve` (#14108, #14579), as the points it
//! is drawn through. This is the one reader behind the symbolic overlay and the
//! WASM grid API. The curve itself is sampled by [`ProfileProcessor`], as a
//! sweep directrix is; this module decides which curves are admitted and how
//! much of the file one grid may read.

use crate::curve_source::{circle_basis, line_basis, trim_point, CartesianTrimRead};
use crate::profiles::{indexed_segment, ProfileProcessor, MAX_CURVE_DEPTH};
use crate::tessellation::TessellationQuality;
use crate::trimmed_curve::TrimSelectors;
use crate::Point3;
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use rustc_hash::FxHashSet;

/// Most points one axis may list in the file, and most it may be drawn with.
/// Real axes have two, or a few hundred for a faceted arc. A longer one refuses
/// the axis. The snap reader in `packages/create/src/in-store/extract-grids.ts`
/// has the same cap.
const MAX_GRID_AXIS_POINTS: usize = 4096;

/// Most points one reader reads and returns over all its axes. Many axes may
/// reference one large curve, so the cap per axis alone does not bound a file.
const MAX_GRID_POINTS: usize = 1 << 22;

/// Widest gap, in metres, between two parts of a curve that still meet. The
/// file's own `Precision` counts between these bounds: many files state 1e-5
/// whatever their unit, less than the rounding of an arc given by its angles,
/// and a gap wider than the upper one can be seen.
const JOIN_GAP_M: std::ops::RangeInclusive<f64> = 1e-4..=1e-2;

/// Reads the axis curves of one file.
pub struct GridAxisReader {
    sampler: ProfileProcessor,
    points_left: usize,
    /// Curves that were refused and records that do not decode. Axes may share
    /// one, and it is not read again for each of them.
    refused: FxHashSet<u32>,
}

impl Default for GridAxisReader {
    fn default() -> Self {
        Self {
            sampler: ProfileProcessor::new(IfcSchema::new()),
            points_left: MAX_GRID_POINTS,
            refused: FxHashSet::default(),
        }
    }
}

impl GridAxisReader {
    /// The points of the curve with this id, in its own frame, in raw file units
    /// and in curve order, with z = 0 for a 2D curve. A straight two-point axis
    /// gives its two authored points; an arc gives enough points to follow it.
    ///
    /// Reads an `IfcPolyline`, an `IfcIndexedPolyCurve` with or without arcs, an
    /// `IfcTrimmedCurve` of a line, circle or ellipse, a whole `IfcCircle`, and
    /// an `IfcCompositeCurve` of these.
    ///
    /// `None` for any other curve, for one with an unreadable part (#7779), for
    /// one whose parts do not meet, and for one past the point cap. An axis is never drawn along a guessed line.
    pub fn points(&mut self, curve: u32, decoder: &mut EntityDecoder) -> Option<Vec<[f64; 3]>> {
        // Nothing is decoded for an axis past the budget, or a second time for
        // a curve that was refused.
        if self.points_left == 0 || self.refused.contains(&curve) {
            return None;
        }
        let allowed = MAX_GRID_AXIS_POINTS.min(self.points_left);
        let mut left = allowed;
        let admitted = self.admit(curve, decoder, &mut left);
        self.points_left -= (allowed - left).max(1); // A refused curve was read too.
        let points = admitted.and_then(|()| self.sample(curve, decoder));
        if points.is_none() {
            self.refused.insert(curve);
        }
        points
    }

    fn sample(&mut self, curve: u32, decoder: &mut EntityDecoder) -> Option<Vec<[f64; 3]>> {
        let curve = decoder.decode_by_id(curve).ok()?;
        let points = self.course(&curve, decoder, 0)?;
        self.points_left = self.points_left.saturating_sub(points.len());
        if points.len() < 2 || points.len() > MAX_GRID_AXIS_POINTS {
            return None;
        }
        let finite = points.iter().all(|p| p.iter().all(|c| c.is_finite()));
        finite.then(|| points.into_iter().map(Into::into).collect())
    }

    /// The sampled curve. The sampler joins the parts of a composite curve
    /// wherever they lie, so they are joined here, and only where they meet.
    fn course(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Option<Vec<Point3<f64>>> {
        if curve.ifc_type != IfcType::IfcCompositeCurve {
            // The finest level: a radial grid runs over tens of metres, where the
            // default arcs of a profile stand visibly off the curve.
            let quality = TessellationQuality::Highest;
            return self.sampler.get_curve_points(curve, decoder, quality).ok();
        }
        if depth >= MAX_CURVE_DEPTH {
            return None;
        }
        let gap = join_gap(decoder);
        let mut course: Vec<Point3<f64>> = Vec::new();
        for segment in curve.attr(slot::IfcCompositeCurve::SEGMENTS)?.as_list()? {
            let segment = decoder.decode_by_id(segment.as_entity_ref()?).ok()?;
            let parent = segment.ref_at(slot::IfcCompositeCurveSegment::PARENT_CURVE)?;
            let parent = decoder.decode_by_id(parent).ok()?;
            let mut part = self.course(&parent, decoder, depth + 1)?;
            if segment.logical_at(slot::IfcCompositeCurveSegment::SAME_SENSE) == Some(false) {
                part.reverse();
            }
            let first = part.first()?;
            let joined = course.last().map(|last| (first - last).norm() <= gap);
            if joined == Some(false) || course.len() + part.len() > MAX_GRID_AXIS_POINTS + 1 {
                return None;
            }
            course.extend(part.into_iter().skip(usize::from(joined.is_some())));
        }
        Some(course)
    }

    /// A record of the curve, unless it is known not to decode.
    fn decode(&mut self, id: u32, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
        if self.refused.contains(&id) {
            return None;
        }
        let entity = decoder.decode_by_id(id).ok();
        if entity.is_none() {
            self.refused.insert(id);
        }
        entity
    }

    /// Walk what `curve` lists, taking one of `left` per point, index and nested
    /// curve, before any of it is sampled. Each step costs at least one, so a
    /// curve that contains itself runs out like a long one. `None` when `left`
    /// runs out, or at a part the sampler would skip, default or not follow.
    /// What was read until then stays taken.
    fn admit(&mut self, curve: u32, decoder: &mut EntityDecoder, left: &mut usize) -> Option<()> {
        let mut pending = vec![curve];
        while let Some(id) = pending.pop() {
            if *left == 0 {
                return None;
            }
            let curve = self.decode(id, decoder)?;
            match curve.ifc_type {
                IfcType::IfcPolyline => {
                    let points = curve.attr(slot::IfcPolyline::POINTS)?.as_list()?;
                    spend(left, points.len().max(1))?;
                    points
                        .iter()
                        .try_for_each(|p| p.as_entity_ref().map(|_| ()))?;
                }
                IfcType::IfcIndexedPolyCurve => self.admit_indexed(&curve, decoder, left)?,
                IfcType::IfcCircle => {
                    spend(left, 1)?;
                    circle_basis(&curve, decoder).ok()?;
                }
                IfcType::IfcTrimmedCurve => {
                    spend(left, 1)?;
                    trimmed(&curve, decoder)?;
                }
                IfcType::IfcCompositeCurve => {
                    let segments = curve.attr(slot::IfcCompositeCurve::SEGMENTS)?.as_list()?;
                    spend(left, segments.len().max(1))?;
                    for segment in segments {
                        let segment = self.decode(segment.as_entity_ref()?, decoder)?;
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

    /// Takes the points an indexed curve lists or runs through, whichever is
    /// more. `None` also when a segment names a point that is not there, or does
    /// not start where the one before it ends.
    fn admit_indexed(
        &mut self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        left: &mut usize,
    ) -> Option<()> {
        let list = self.decode(curve.ref_at(slot::IfcIndexedPolyCurve::POINTS)?, decoder)?;
        let coord_slot = match list.ifc_type {
            IfcType::IfcCartesianPointList2D => slot::IfcCartesianPointList2D::COORD_LIST,
            IfcType::IfcCartesianPointList3D => slot::IfcCartesianPointList3D::COORD_LIST,
            _ => return None,
        };
        let table = list.attr(coord_slot)?.as_list()?;
        let rows = table.len();
        spend(left, rows.max(1))?;
        let Some(segments) = curve
            .attr(slot::IfcIndexedPolyCurve::SEGMENTS)
            .filter(|a| !a.is_null())
        else {
            return Some(());
        };
        let known = |index: &AttributeValue| {
            index
                .as_float()
                .is_some_and(|f| f >= 1.0 && f.fract() == 0.0 && f <= rows as f64)
        };
        // Adjoining segments share a point, so each one adds its indices less one.
        let mut run = 1;
        let mut end: Option<&AttributeValue> = None;
        for segment in segments.as_list()? {
            let (is_arc, indices) = indexed_segment(segment);
            let indices = indices?;
            if indices.len() < 2 || (is_arc && indices.len() != 3) {
                return None;
            }
            let paid = rows.max(run);
            run += indices.len() - 1;
            spend(left, run.saturating_sub(paid))?;
            if !indices.iter().all(known) {
                return None;
            }
            let start = indices.first()?;
            if let Some(end) = end.filter(|end| end.as_float() != start.as_float()) {
                let (from, to) = (row(table, end)?, row(table, start)?);
                if (to - from).norm() > join_gap(decoder) {
                    return None;
                }
            }
            end = indices.last();
        }
        Some(())
    }
}

/// How far apart, in file units, two parts of a curve may lie and still meet.
fn join_gap(decoder: &mut EntityDecoder) -> f64 {
    let scale = decoder.length_unit_scale();
    let stated = decoder.geometric_context_precision_range().ok().flatten();
    let stated = stated.map_or(0.0, |(smallest, _)| smallest * scale);
    stated.clamp(*JOIN_GAP_M.start(), *JOIN_GAP_M.end()) / scale
}

/// The point a 1-based `index` names in a point list.
fn row(table: &[AttributeValue], index: &AttributeValue) -> Option<Point3<f64>> {
    let row = table.get((index.as_float()? as usize).checked_sub(1)?)?;
    crate::curve_source::point_values(row.as_list()?)
        .ok()
        .map(Point3::from)
}

/// Take `cost` of `left`, or all of it and `None` when that is not enough.
fn spend(left: &mut usize, cost: usize) -> Option<()> {
    let rest = left.checked_sub(cost);
    *left = rest.unwrap_or(0);
    rest.map(|_| ())
}

/// First and last point of a grid axis curve, in its own frame and raw file
/// units. The line between them is a chord on a curved axis.
#[deprecated(note = "use `GridAxisReader::points`, which follows the curve")]
pub fn grid_axis_endpoints(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<([f64; 3], [f64; 3])> {
    let points = GridAxisReader::default().points(curve.id, decoder)?;
    Some((*points.first()?, *points.last()?))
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
        // Only whether it reads matters here; the sampler places it.
        trim_point(
            trim,
            [0.0; 3],
            [0.0; 3],
            trims.cartesian,
            CartesianTrimRead::CanonicalLeaf,
            decoder,
        )
        .ok()??;
    }
    Some(())
}

#[cfg(test)]
#[path = "grid_axis_tests.rs"]
mod tests;
