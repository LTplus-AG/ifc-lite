// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point3};

use crate::{
    math::{aabb::Aabb3, tol::SPATIAL_PROBE_FACE_OFFSET_M},
    processors::extrusion::{extrusion_local_transform, plan::ExtrusionPlan, ExtrudedAreaSolidProcessor},
    representation::{product_shape, rep_items},
    GeometryRouter,
};

impl GeometryRouter {
    /// Enclose every possible fitted door probe, including its reach past
    /// the jamb depth. The footprint can rotate relative to the world axes.
    pub fn topology_door_probe_bounds(
        &self,
        opening: &DecodedEntity,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<Aabb3> {
        let Aabb3 { mut min, mut max } = self.topology_extrusion_bounds(opening, decoder)?;
        let pad = (max[0] - min[0]).hypot(max[1] - min[1]) + SPATIAL_PROBE_FACE_OFFSET_M;
        for axis in 0..2 {
            min[axis] -= pad;
            max[axis] += pad;
        }
        Some(Aabb3 { min, max })
    }

    /// Conservative probe bounds in world metres for products whose bodies
    /// consist of extrusions and subtractive clipping. Unknown bodies return
    /// no bounds and must stay in the topology mesh pass.
    pub fn topology_extrusion_bounds(
        &self,
        product: &DecodedEntity,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<Aabb3> {
        let shape = product_shape(product, decoder).ok()??;
        let world = self.resolve_object_placement(product, decoder).ok()?.transform;
        let unit = self.unit_scale();
        let processor = ExtrudedAreaSolidProcessor::new(self.schema().clone());
        let mut bounds = Aabb3::EMPTY;
        let mut magnitude: f64 = 1.0;
        // Every possible body tier must be enclosed in case a preferred
        // representation fails meshing. Known auxiliary curves draw no body.
        for rep in shape.representations() {
            if rep.ifc_type != IfcType::IfcShapeRepresentation {
                return None;
            }
            let kind = rep.string_at(slot::IfcRepresentation::REPRESENTATION_TYPE)?;
            let id = rep.string_at(slot::IfcRepresentation::REPRESENTATION_IDENTIFIER);
            if (matches!(id, Some("Axis" | "FootPrint")) && matches!(kind, "Curve2D" | "Curve3D"))
                || (id == Some("Box") && kind == "BoundingBox")
            {
                continue;
            }
            for item in rep_items(rep, decoder).ok()? {
                let item = extrusion_source(item, decoder)?;
                let plan = processor.lower(&item, decoder, self.tessellation_quality()).ok()?;
                let ExtrusionPlan::Regions { regions, direction, depth, position, .. } = plan else {
                    return None;
                };
                let shear = extrusion_local_transform(&direction, depth).unwrap_or_else(Matrix4::identity);
                let position = position.unwrap_or_else(Matrix4::identity);
                for region in regions {
                    // The mesher emits sides for every ring, including an
                    // inner ring supplied outside the outer boundary.
                    for vertex in region.outer.into_iter().chain(region.holes.into_iter().flatten()) {
                        for z in [0.0, depth] {
                            let raw = Point3::new(vertex.x, vertex.y, z);
                            let offset = position.transform_point(&shear.transform_point(&raw));
                            let point = world.transform_point(&(offset * unit));
                            if point.coords.iter().any(|value| !value.is_finite()) {
                                return None;
                            }
                            // Bound error in intermediate f32 vertices as well
                            // as final published positions.
                            magnitude = magnitude.max(raw.coords.amax() * unit)
                                .max(offset.coords.amax() * unit).max(point.coords.amax());
                            bounds.extend(point.into());
                        }
                    }
                }
            }
        }
        if !bounds.is_well_formed() || magnitude > 1_000_000.0 {
            return None;
        }
        let pad = 16.0 * f64::from(f32::EPSILON) * magnitude;
        bounds.min.iter_mut().for_each(|value| *value -= pad);
        bounds.max.iter_mut().for_each(|value| *value += pad);
        Some(bounds)
    }
}

fn extrusion_source(mut item: DecodedEntity, decoder: &mut EntityDecoder<'_>) -> Option<DecodedEntity> {
    let mut depth = 32_u32;
    while item.ifc_type.is_subtype_of(IfcType::IfcBooleanResult) {
        depth = depth.checked_sub(1)?;
        if item.enum_at(slot::IfcBooleanResult::OPERATOR) != Some("DIFFERENCE") {
            return None;
        }
        item = decoder.decode_by_id(item.ref_at(slot::IfcBooleanResult::FIRST_OPERAND)?).ok()?;
    }
    (item.ifc_type == IfcType::IfcExtrudedAreaSolid).then_some(item)
}
