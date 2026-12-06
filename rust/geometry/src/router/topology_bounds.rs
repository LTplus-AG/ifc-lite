// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point3};

use crate::{
    math::aabb::Aabb3,
    processors::extrusion::{extrusion_local_transform, plan::ExtrusionPlan, ExtrudedAreaSolidProcessor},
    representation::product_shape_id,
    GeometryRouter,
};

impl GeometryRouter {
    /// Conservative probe bounds in world metres for products whose bodies
    /// consist of plain extrusions. Boolean results can move operand vertices
    /// during snapping. Bodies without certified bounds stay in the mesh pass.
    pub fn topology_extrusion_bounds(
        &self,
        product: &DecodedEntity,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<Aabb3> {
        // This optional prepass has its own small budget for all list entries,
        // including repeated references. Charge each list before decoding its
        // members. A refusal leaves the product to the normal mesh walk.
        const MAX_BOUNDS_ENTRIES: usize = 64;
        let shape = decoder.decode_by_id(product_shape_id(product)?).ok()?;
        if shape.ifc_type != IfcType::IfcProductDefinitionShape {
            return None;
        }
        let representations = shape.get_list(slot::IfcProductDefinitionShape::REPRESENTATIONS.index())?;
        let mut remaining = MAX_BOUNDS_ENTRIES.checked_sub(representations.len())?;
        let world = self.resolve_object_placement(product, decoder).ok()?.transform;
        let unit = self.unit_scale();
        let processor = ExtrudedAreaSolidProcessor::new(self.schema().clone());
        let mut bounds = Aabb3::EMPTY;
        let mut magnitude: f64 = 1.0;
        // Every possible body tier must be enclosed in case a preferred
        // representation fails meshing. Known auxiliary curves draw no body.
        for reference in representations {
            let rep = decoder.decode_by_id(reference.as_entity_ref()?).ok()?;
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
            let items = rep.get_list(slot::IfcRepresentation::ITEMS.index())?;
            remaining = remaining.checked_sub(items.len())?;
            for reference in items {
                let item = decoder.decode_by_id(reference.as_entity_ref()?).ok()?;
                if item.ifc_type != IfcType::IfcExtrudedAreaSolid {
                    return None;
                }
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
