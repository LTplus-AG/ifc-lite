// SPDX-License-Identifier: MPL-2.0

//! First-vertex probes shared by RTC voting and per-item rebasing. Follow
//! the first authored member even when it is malformed. Skipping ahead to
//! another valid reference could move the anchor. References beyond the
//! initial type dispatch are unchecked, so use generated indices there.
//! Both callers already dispatch on concrete types. Use the inherited slot
//! indices for those families too, since the debug subtype lookup allocates
//! on the per-item path (router_construction_allocations, #3987).

use super::GeometryRouter;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

impl GeometryRouter {
    pub(super) fn surface_model_first_vertex(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let shells = match item.ifc_type {
            IfcType::IfcFaceBasedSurfaceModel => slot::IfcFaceBasedSurfaceModel::FBSM_FACES,
            IfcType::IfcShellBasedSurfaceModel => slot::IfcShellBasedSurfaceModel::SBSM_BOUNDARY,
            _ => return None,
        };
        let shell_id = item.attr(shells)?.as_list()?.first()?.as_entity_ref()?;
        let shell = decoder.decode_by_id(shell_id).ok()?;
        self.shell_first_vertex(&shell, decoder)
    }

    /// Extract first vertex from a Brep entity (IfcFacetedBrep).
    /// Navigates: Brep → ClosedShell → Face → FaceBound → PolyLoop → CartesianPoint
    pub(super) fn brep_first_vertex(
        &self,
        brep: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let shell_id = brep.ref_at(slot::IfcManifoldSolidBrep::OUTER.index())?;
        let shell = decoder.decode_by_id(shell_id).ok()?;
        self.shell_first_vertex(&shell, decoder)
    }

    /// Extract first vertex from a shell entity (IfcClosedShell / IfcOpenShell).
    fn shell_first_vertex(
        &self,
        shell: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let faces = shell
            .attr(slot::IfcConnectedFaceSet::CFS_FACES.index())?
            .as_list()?;
        let face_id = faces.first()?.as_entity_ref()?;
        let face = decoder.decode_by_id(face_id).ok()?;
        self.face_first_vertex(&face, decoder)
    }

    pub(super) fn face_first_vertex(
        &self,
        face: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let bounds = face.attr(slot::IfcFace::BOUNDS.index())?.as_list()?;
        let bound_id = bounds.first()?.as_entity_ref()?;
        let bound = decoder.decode_by_id(bound_id).ok()?;
        let loop_id = bound.ref_at(slot::IfcFaceBound::BOUND.index())?;
        // Try fast cartesian point extraction from polyloop
        if let Some(coords) = decoder.get_polyloop_coords_cached(loop_id) {
            if let Some(&(x, y, z)) = coords.first() {
                return Some((x, y, z));
            }
        }
        // Fallback: decode the loop and get first point
        let loop_entity = decoder.decode_by_id(loop_id).ok()?;
        if loop_entity.ifc_type == IfcType::IfcPolyLoop {
            let polygon = loop_entity.attr(slot::IfcPolyLoop::POLYGON)?.as_list()?;
            let pt_id = polygon.first()?.as_entity_ref()?;
            return decoder.get_cartesian_point_fast(pt_id);
        }
        if loop_entity.ifc_type == IfcType::IfcEdgeLoop {
            let edge_id = loop_entity
                .attr(slot::IfcEdgeLoop::EDGE_LIST)?
                .as_list()?
                .first()?
                .as_entity_ref()?;
            let oriented = decoder.decode_by_id(edge_id).ok()?;
            let edge = oriented
                .attr(slot::IfcOrientedEdge::EDGE_ELEMENT.index())
                .and_then(|attr| decoder.resolve_ref(attr).ok().flatten())?;
            let vertex = edge
                .attr(slot::IfcEdge::EDGE_START.index())
                .and_then(|attr| decoder.resolve_ref(attr).ok().flatten())?;
            let point_id = vertex.ref_at(slot::IfcVertexPoint::VERTEX_GEOMETRY.index())?;
            return decoder.get_cartesian_point_fast(point_id);
        }
        None
    }

    /// Extract first vertex from a tessellated entity.
    /// Navigates: FaceSet → CartesianPointList3D → first coordinate triple
    pub(super) fn tessellated_first_vertex(
        &self,
        faceset: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let coord_id = faceset.ref_at(slot::IfcTessellatedFaceSet::COORDINATES.index())?;
        let coordinates = decoder.decode_by_id(coord_id).ok()?;
        let rows = coordinates.list_at(slot::IfcCartesianPointList3D::COORD_LIST.index())?;
        let [x, y, z, ..] = rows.first()?.as_list()? else {
            return None;
        };
        Some((x.as_float()?, y.as_float()?, z.as_float()?))
    }
}
