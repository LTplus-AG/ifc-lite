// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Precision guard for early f64 RTC rebasing of representation items.

use super::GeometryRouter;
use crate::processors::{swept_frame::is_survey_coordinate, swept_vertex};
use crate::{coord_is_large, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// Whether rebasing a raw item whose first vertex is `point` (metres, item
/// frame) to `shifted` by the model RTC preserves precision.
///
/// #5684: vertices several km from their object origin can still be local to
/// a site millions of metres away. Subtracting the site's RTC there would
/// INCREASE their f32 magnitude and collapse thin geometry, so such meshes
/// stay in their object frame until final world placement.
pub(in crate::router) fn rtc_rebase_benefits(point: (f64, f64, f64), shifted: (f64, f64, f64)) -> bool {
    let magnitude = |p: (f64, f64, f64)| p.0.abs().max(p.1.abs()).max(p.2.abs());
    coord_is_large(point) && magnitude(shifted) < magnitude(point)
}

pub(in crate::router) fn is_raw_face_set(kind: &IfcType) -> bool {
    matches!(
        kind,
        IfcType::IfcTriangulatedFaceSet
            | IfcType::IfcTriangulatedIrregularNetwork
            | IfcType::IfcPolygonalFaceSet
    )
}

impl GeometryRouter {
    pub(in crate::router) fn representation_item_first_vertex_meters(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        // A boolean is meshed in the frame of the solid it starts from.
        let base = swept_vertex::boolean_base(item, decoder)?;
        let listed = match base.ifc_type {
            // Probed for every IfcFace; whether one meshes (a structural
            // member's, #9668) is decided by the callers.
            IfcType::IfcFace => self.face_first_vertex(&base, decoder),
            // First control point: a B-spline surface lies in its net's hull,
            // so the net's magnitude is the surface's (#5698). Rebase probe
            // only; RTC detection deliberately abstains on these (#1526).
            IfcType::IfcBSplineSurfaceWithKnots
            | IfcType::IfcRationalBSplineSurfaceWithKnots => {
                let rows = base.list_at(slot::IfcBSplineSurface::CONTROL_POINTS_LIST.index())?;
                let point_id = rows.first()?.as_list()?.first()?.as_entity_ref()?;
                decoder.get_cartesian_point_fast(point_id)
            }
            // Position applied to the first curve point (#7688): the processor
            // rebases in f64 through `process_in_rtc_frame`.
            IfcType::IfcSurfaceOfLinearExtrusion => {
                crate::processors::SurfaceOfLinearExtrusionProcessor::first_vertex(&base, decoder)
            }
            IfcType::IfcCurveBoundedPlane | IfcType::IfcCurveBoundedSurface | IfcType::IfcRectangularTrimmedSurface => {
                crate::processors::BoundedSurfaceProcessor::precision_probe(&base, decoder)
            }
            // A point item is not meshed.
            IfcType::IfcCartesianPoint => None,
            // The kinds the RTC vote reads too, a structural member's edges
            // (#12087) among them.
            _ => self.item_first_vertex(&base, decoder),
        };
        let computed = listed.is_none() || base.id != item.id;
        // Swept solids and CSG primitives fold the offset into Position, or
        // into the directrix, in f64.
        let point = listed.or_else(|| swept_vertex::first_vertex(&base, decoder))?;
        let point = (
            point.0 * self.unit_scale(),
            point.1 * self.unit_scale(),
            point.2 * self.unit_scale(),
        );
        // Computed vertices rebase from farther out than listed ones.
        (!computed || is_survey_coordinate(point)).then_some(point)
    }

    /// Where a raw item is anchored when the per-mesh local frame rebases it
    /// by its own position (#10835), in metres: the centre of a face set's
    /// referenced vertices' box, read in f64: per axis it is the point every used vertex is
    /// nearest to in the worst case, so no other anchor (the model RTC, the
    /// first vertex) narrows a long face set more finely. Other raw items use
    /// their first vertex.
    pub(in crate::router) fn representation_item_anchor_meters(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let coordinates = match item.ifc_type {
            IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork => {
                item.attr(slot::IfcTriangulatedFaceSet::COORDINATES)
            }
            IfcType::IfcPolygonalFaceSet => item.attr(slot::IfcPolygonalFaceSet::COORDINATES),
            _ => None,
        };
        let point_list = coordinates
            .and_then(|value| value.as_entity_ref())
            .and_then(|id| decoder.get_raw_bytes(id))
        .and_then(ifc_lite_core::extract_coordinate_list_from_entity_f64);
        let Some(values) = point_list.filter(|values| values.len() >= 3) else {
            return self.representation_item_first_vertex_meters(item, decoder);
        };
        let centre = crate::processors::referenced_point_centre(item, decoder, &values)?;
        let scale = self.unit_scale();
        Some((centre[0] * scale, centre[1] * scale, centre[2] * scale))
    }

    /// The element-frame RTC offset a raw-coordinate `item` is meshed in, or
    /// `None` when it is not a raw item beyond the RTC threshold (source only:
    /// the item itself is not meshed here).
    pub(crate) fn raw_item_element_offset(
        &self,
        item: &DecodedEntity,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<(f64, f64, f64)>> {
        // A structural member's bare IfcFace has no registered processor but
        // still meshes (#9668), so it rebases like any other face. The cheap
        // checks come before the vertex probe.
        if !self.has_rtc_offset()
            || (self.processor_for(&item.ifc_type).is_none() && !self.member_face_selected(item, element))
            || !(self.local_frame_enabled() && is_raw_face_set(&item.ifc_type)
                || self
                    .representation_item_first_vertex_meters(item, decoder)
                    .is_some_and(coord_is_large))
        {
            return Ok(None);
        }
        self.element_frame_rtc(element, decoder)
    }

    /// The model RTC offset expressed in `element`'s object frame (metres):
    /// pulled through the placement's inverse linear transform, so placing
    /// a mesh rebased by it yields `M(p) - rtc`. `None` for a singular
    /// placement, where no object-frame offset exists.
    pub(crate) fn element_frame_rtc(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<(f64, f64, f64)>> {
        let placement = self.element_world_placement(element, decoder)?;
        let linear = placement.fixed_view::<3, 3>(0, 0).into_owned();
        Ok(linear.try_inverse().map(|inverse| {
            let (x, y, z) = self.rtc_offset();
            let rtc = inverse * nalgebra::Vector3::new(x, y, z);
            (rtc.x, rtc.y, rtc.z)
        }))
    }
}
