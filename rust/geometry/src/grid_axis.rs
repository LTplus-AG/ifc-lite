// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The two ends of an `IfcGridAxis.AxisCurve` (#14108), read without sampling
//! the curve. A grid is drawn as one line per axis, so only its ends matter,
//! and many axes may reference one large curve. This is the one reader behind
//! the symbolic overlay and the WASM grid API.

use crate::curve_source::point_values;
use crate::profiles::indexed_segment;
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

/// Most points, or segments, an axis curve may list. Real axes have two, or a
/// few hundred for a faceted arc. A longer list refuses the axis. The snap
/// reader in `packages/create/src/in-store/extract-grids.ts` has the same cap.
pub const MAX_GRID_AXIS_POINTS: usize = 4096;

/// First and last point of `curve` in its own frame and raw file units, with
/// z = 0 for a 2D curve. Reads an `IfcPolyline`, and an `IfcIndexedPolyCurve`
/// (what Revit's IFC4 export writes) in the order its `Segments` run. Looks at
/// two points whatever the length of the list.
///
/// `None` for any other curve, fewer than two points, more than
/// [`MAX_GRID_AXIS_POINTS`], or an unreadable end (#7779).
pub fn grid_axis_endpoints(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<([f64; 3], [f64; 3])> {
    match curve.ifc_type {
        IfcType::IfcPolyline => {
            let (first, last) = ends(curve.attr(slot::IfcPolyline::POINTS)?.as_list()?)?;
            // Canonical admission keeps a 2D point at z = 0 but refuses a
            // malformed authored third coordinate (#7779 W1).
            let first = decoder.point3(first.as_entity_ref()?).ok()?;
            Some((first, decoder.point3(last.as_entity_ref()?).ok()?))
        }
        IfcType::IfcIndexedPolyCurve => indexed_endpoints(curve, decoder),
        _ => None,
    }
}

fn indexed_endpoints(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<([f64; 3], [f64; 3])> {
    let list = decoder.decode_by_id(curve.ref_at(slot::IfcIndexedPolyCurve::POINTS)?).ok()?;
    let (dimension, coord_slot) = match list.ifc_type {
        IfcType::IfcCartesianPointList2D => (2, slot::IfcCartesianPointList2D::COORD_LIST),
        IfcType::IfcCartesianPointList3D => (3, slot::IfcCartesianPointList3D::COORD_LIST),
        _ => return None,
    };
    let rows = list.attr(coord_slot)?.as_list()?;
    let (mut first, mut last) = ends(rows)?;
    if let Some(segments) = curve.attr(slot::IfcIndexedPolyCurve::SEGMENTS).filter(|a| !a.is_null()) {
        let segments = segments.as_list()?;
        if segments.len() > MAX_GRID_AXIS_POINTS {
            return None;
        }
        let row = |index: &AttributeValue| {
            let index = index.as_float().filter(|f| *f >= 1.0 && f.fract() == 0.0)?;
            rows.get(index as usize - 1)
        };
        first = row(indexed_segment(segments.first()?).1?.first()?)?;
        last = row(indexed_segment(segments.last()?).1?.last()?)?;
    }
    let point = |row: &AttributeValue| {
        let row = row.as_list().filter(|row| row.len() == dimension)?;
        point_values(row).ok()
    };
    Some((point(first)?, point(last)?))
}

/// The first and last entry of a list within the cap, or `None`.
fn ends(list: &[AttributeValue]) -> Option<(&AttributeValue, &AttributeValue)> {
    match list {
        [first, .., last] if list.len() <= MAX_GRID_AXIS_POINTS => Some((first, last)),
        _ => None,
    }
}
