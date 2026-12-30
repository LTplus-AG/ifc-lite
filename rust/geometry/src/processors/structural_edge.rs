// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Topological edge processor (#4206 layer 4) — renders a structural curve
//! member's `IfcEdge`, `IfcEdgeCurve`, or `IfcOrientedEdge` as a thin square
//! tube whose sides face the member's local y and z. Curved edges reuse the
//! advanced-face sampler so circle, ellipse, B-spline, trimmed, composite, and
//! polyline sense handling cannot drift.

use crate::router::GeometryProcessor;
use crate::{Mesh, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashSet;

use super::advanced_face::edge_loop::sample_edge_curve_points;
#[path = "structural_edge_plan.rs"]
mod plan;
pub(crate) use plan::EdgePlan;
#[path = "structural_edge_tube.rs"]
mod tube;
use tube::{stable_unit_direction, tube_mesh};

/// Half-width of the tube, in metres: a 10 cm square at any file unit. A
/// structural curve member is an analysis axis; its section lives elsewhere
/// (`IfcRelAssociatesProfileProperties`), so the tube only has to be visible
/// and show the member's local axes. A bare [`IfcEdgeProcessor`] call has no
/// unit scale and reads it in file units.
pub(crate) const TUBE_HALF_WIDTH_M: f64 = 0.05;

/// The item types an edge plan meshes.
pub(crate) const EDGE_TYPES: [IfcType; 3] = [IfcType::IfcEdge, IfcType::IfcEdgeCurve, IfcType::IfcOrientedEdge];

/// Invalid IFC can chain `IfcOrientedEdge.EdgeElement` cyclically. Bound and
/// cycle-check that file-authored reference walk rather than recursing forever.
const MAX_EDGE_REFERENCE_DEPTH: usize = 64;

pub struct IfcEdgeProcessor;

impl IfcEdgeProcessor {
    pub fn new() -> Self {
        Self
    }

    /// Own sampled f64 edge points with the default frame and half-width.
    /// The plan retains no decoder or file-supplied references.
    pub(crate) fn lower(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality,
    ) -> Result<EdgePlan> {
        lower_member_edge(entity, decoder, quality, None, None, TUBE_HALF_WIDTH_M, None)
    }
}

/// An edge of a structural curve member: framed by the member's `Axis`
/// (`axis`, an `IfcDirection` id; IFC2X3 has none) and `half_width` file
/// units wide. An `Axis` that does not read as a 3D direction falls back to
/// the default frame, as IFC2X3 does. `to_source` takes `Axis` from the
/// member's frame into a mapped source's (`StructuralMemberItem::through_mapping`).
/// `rtc_file_units` is subtracted from the sampled points in f64, so the tube
/// is built near the origin and keeps its width at national-grid coordinates
/// (#12087 review).
pub(crate) fn lower_member_edge(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: crate::TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    axis: Option<u32>,
    half_width: f64,
    to_source: Option<nalgebra::Matrix3<f64>>,
) -> Result<EdgePlan> {
    let mut points = resolve_edge_points(entity, decoder, quality, 0, &mut FxHashSet::default())?;
    if let Some((x, y, z)) = rtc_file_units {
        let offset = Vector3::new(x, y, z);
        points.iter_mut().for_each(|point| *point -= offset);
    }
    let axis = axis
        .and_then(|id| decoder.direction3(id).ok())
        .map(|ratios| to_source.map_or(Vector3::from(ratios), |to_source| to_source * Vector3::from(ratios)))
        .and_then(stable_unit_direction);
    Ok(EdgePlan { points, axis, half_width, rtc_applied: rtc_file_units.is_some() })
}

/// The first vertex of an edge item (raw file units, its own frame): the
/// `EdgeStart` point, through `IfcOrientedEdge.EdgeElement`. The RTC vote and
/// the rebase probe read it; orientation does not matter to either.
pub(crate) fn first_vertex(edge: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
    let mut underlying;
    let mut edge = edge;
    for _ in 0..MAX_EDGE_REFERENCE_DEPTH {
        if edge.ifc_type != IfcType::IfcOrientedEdge {
            if !edge.ifc_type.is_subtype_of(IfcType::IfcEdge) {
                return None;
            }
            let vertex = decoder.decode_by_id(edge.get_ref(slot::IfcEdge::EDGE_START.index())?).ok()?;
            return decoder.get_cartesian_point_fast(vertex.get_ref(slot::IfcVertexPoint::VERTEX_GEOMETRY.index())?);
        }
        underlying = decoder.decode_by_id(edge.get_ref(slot::IfcOrientedEdge::EDGE_ELEMENT.index())?).ok()?;
        edge = &underlying;
    }
    None
}

impl Default for IfcEdgeProcessor {
    fn default() -> Self {
        Self::new()
    }
}

impl GeometryProcessor for IfcEdgeProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        let plan = lower_member_edge(entity, decoder, quality, rtc_file_units, None, TUBE_HALF_WIDTH_M, None);
        Some(plan.map(|plan| crate::program::OwnedConstructor::new(Constructor::Edge(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: crate::TessellationQuality,
    ) -> Result<Mesh> {
        Ok(self.lower(entity, decoder, quality)?.evaluate())
    }

    fn supported_types(&self) -> Vec<IfcType> {
        EDGE_TYPES.to_vec()
    }
}

fn resolve_edge_points(
    edge: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: crate::TessellationQuality,
    depth: usize,
    visited: &mut FxHashSet<u32>,
) -> Result<Vec<Point3<f64>>> {
    if depth >= MAX_EDGE_REFERENCE_DEPTH {
        return Err(crate::Error::geometry_fmt(format_args!(
            "Ifc edge reference walk exceeded {MAX_EDGE_REFERENCE_DEPTH} levels at #{}",
            edge.id
        )));
    }
    if !visited.insert(edge.id) {
        return Err(crate::Error::geometry_fmt(format_args!(
            "Ifc edge reference cycle at #{}",
            edge.id
        )));
    }
    match edge.ifc_type {
        IfcType::IfcEdgeCurve => {
            sample_edge_curve_points(edge, true, decoder, quality)?.ok_or_else(|| {
                crate::Error::geometry_fmt(format_args!(
                    "IfcEdgeCurve #{} has no resolvable endpoints",
                    edge.id
                ))
            })
        }
        IfcType::IfcOrientedEdge => {
            let edge_id = edge.get_ref(slot::IfcOrientedEdge::EDGE_ELEMENT.index()).ok_or_else(|| {
                crate::Error::geometry_fmt(format_args!("IfcOrientedEdge #{} missing EdgeElement", edge.id))
            })?;
            let underlying = decoder.decode_by_id(edge_id)?;
            if !underlying.ifc_type.is_subtype_of(IfcType::IfcEdge) {
                return Err(crate::Error::geometry_fmt(format_args!(
                    "IfcOrientedEdge #{} EdgeElement #{} is {}, expected IfcEdge",
                    edge.id, edge_id, underlying.ifc_type
                )));
            }
            let mut points =
                resolve_edge_points(&underlying, decoder, quality, depth + 1, visited)?;
            let orientation = edge.get_bool(slot::IfcOrientedEdge::ORIENTATION.index()).unwrap_or(true);
            if !orientation {
                points.reverse();
            }
            Ok(points)
        }
        _ if edge.ifc_type.is_subtype_of(IfcType::IfcEdge) => Ok(vec![
            resolve_vertex_point(edge, slot::IfcEdge::EDGE_START.index(), decoder)?,
            resolve_vertex_point(edge, slot::IfcEdge::EDGE_END.index(), decoder)?,
        ]),
        _ => Err(crate::Error::geometry_fmt(format_args!(
            "Expected IfcEdge, got {} #{}",
            edge.ifc_type, edge.id
        ))),
    }
}

/// Resolve `IfcEdge`'s `EdgeStart` (attribute 0) or `EdgeEnd` (attribute 1)
/// through `IfcVertexPoint.VertexGeometry` (attribute 0) down to its
/// `IfcCartesianPoint` coordinates.
fn resolve_vertex_point(
    edge: &DecodedEntity,
    attr_index: usize,
    decoder: &mut EntityDecoder,
) -> Result<Point3<f64>> {
    let vertex_id = edge.get_ref(attr_index).ok_or_else(|| {
        crate::Error::geometry_fmt(format_args!(
            "IfcEdge #{} missing vertex reference at attribute {}",
            edge.id, attr_index
        ))
    })?;
    let vertex = decoder.decode_by_id(vertex_id)?;
    if vertex.ifc_type != IfcType::IfcVertexPoint {
        return Err(crate::Error::geometry_fmt(format_args!(
            "IfcEdge #{} vertex #{} is {}, expected IfcVertexPoint",
            edge.id, vertex_id, vertex.ifc_type
        )));
    }
    let point_id = vertex.get_ref(slot::IfcVertexPoint::VERTEX_GEOMETRY.index()).ok_or_else(|| {
        crate::Error::geometry_fmt(format_args!(
            "IfcVertexPoint #{} missing VertexGeometry",
            vertex.id
        ))
    })?;
    let point = decoder.decode_by_id(point_id)?;
    if point.ifc_type != IfcType::IfcCartesianPoint {
        return Err(crate::Error::geometry_fmt(format_args!(
            "IfcVertexPoint #{} VertexGeometry #{} is {}, expected IfcCartesianPoint",
            vertex.id, point_id, point.ifc_type
        )));
    }
    let coords = point.get_list(slot::IfcCartesianPoint::COORDINATES.index()).ok_or_else(|| {
        crate::Error::geometry_fmt(format_args!(
            "IfcCartesianPoint #{} missing coordinates",
            point.id
        ))
    })?;
    if !(2..=3).contains(&coords.len()) {
        return Err(crate::Error::geometry_fmt(format_args!(
            "IfcCartesianPoint #{} must be 2D or 3D",
            point.id
        )));
    }
    let mut xyz = [0.0; 3];
    for (i, attr) in coords.iter().enumerate() {
        xyz[i] = attr.as_float().filter(|v| v.is_finite()).ok_or_else(|| {
            crate::Error::geometry_fmt(format_args!(
                "IfcCartesianPoint #{} has a non-finite coordinate",
                point.id
            ))
        })?;
    }
    Ok(Point3::from(xyz))
}

#[cfg(test)]
#[path = "structural_edge_tests.rs"]
mod tests;
