// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point2};

use crate::{
    math::aabb::Aabb3,
    processors::extrusion::{extrusion_local_transform, plan::ExtrusionPlan, ExtrudedAreaSolidProcessor},
    representation::{product_shape_id, topology_mesh_representations},
    GeometryRouter,
};

impl GeometryRouter {
    /// Conservative probe bounds in world metres for products whose bodies
    /// consist of extrusions of rectangles or short polyline rings. Bodies
    /// without certified bounds stay in the mesh pass.
    #[inline(never)]
    pub fn topology_extrusion_bounds(
        &self,
        product: &DecodedEntity,
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<Aabb3> {
        // This optional prepass has its own small budget for all list entries,
        // including repeated references. Charge each list before decoding its
        // members. A refusal leaves the product to the normal mesh walk.
        const MAX_BOUNDS_ENTRIES: usize = 64;
        const MAX_PROFILE_MEMBERS: usize = 128;
        let shape = decoder.decode_by_id(product_shape_id(product)?).ok()?;
        if shape.ifc_type != IfcType::IfcProductDefinitionShape {
            return None;
        }
        let rep_refs = shape.get_list(slot::IfcProductDefinitionShape::REPRESENTATIONS.index())?;
        let mut remaining = MAX_BOUNDS_ENTRIES.checked_sub(rep_refs.len())?;
        let mut representations = Vec::with_capacity(rep_refs.len());
        for reference in rep_refs {
            representations.push(decoder.decode_by_id(reference.as_entity_ref()?).ok()?);
        }
        // `GeometryRouter::resolve_object_placement` scales the translation
        // column to metres, matching `offset * unit` below.
        let world = self.resolve_object_placement(product, decoder).ok()?.transform;
        let unit = self.unit_scale();
        let processor = ExtrudedAreaSolidProcessor::new(self.schema().clone());
        let mut bounds = Aabb3::EMPTY;
        let mut magnitude: f64 = 1.0;
        let mut profile_members = MAX_PROFILE_MEMBERS;
        // Enclose all tiers in case the preferred representation meshes empty.
        for rep in topology_mesh_representations(product, &representations, decoder) {
            if rep.ifc_type != IfcType::IfcShapeRepresentation {
                return None;
            }
            let items = rep.get_list(slot::IfcRepresentation::ITEMS.index())?;
            remaining = remaining.checked_sub(items.len())?;
            for reference in items {
                let item = decoder.decode_by_id(reference.as_entity_ref()?).ok()?;
                if item.ifc_type != IfcType::IfcExtrudedAreaSolid {
                    return None;
                }
                admit_profile(&item, decoder, &mut profile_members)?;
                let plan = processor.lower(&item, decoder, self.tessellation_quality()).ok()?;
                let ExtrusionPlan::Regions { regions, direction, depth, position, .. } = plan else {
                    return None;
                };
                let shear = extrusion_local_transform(&direction, depth);
                for region in &regions {
                    // The mesher emits sides for every ring, including an
                    // inner ring supplied outside the outer boundary.
                    extend_ring_bounds(
                        &region.outer, depth, unit, shear.as_ref(), position.as_ref(), &world,
                        &mut bounds, &mut magnitude,
                    )?;
                    for hole in &region.holes {
                        extend_ring_bounds(
                            hole, depth, unit, shear.as_ref(), position.as_ref(), &world,
                            &mut bounds, &mut magnitude,
                        )?;
                    }
                }
            }
        }
        if !bounds.is_well_formed() || magnitude > 1_000_000.0 {
            return None;
        }
        let pad = 16.0 * f64::from(f32::EPSILON) * magnitude;
        for axis in 0..3 {
            bounds.min[axis] -= pad;
            bounds.max[axis] += pad;
        }
        Some(bounds)
    }
}

#[inline(never)]
fn mul34(m: &Matrix4<f64>, p: [f64; 3]) -> [f64; 3] {
    [
        m[(0, 0)] * p[0] + m[(0, 1)] * p[1] + m[(0, 2)] * p[2] + m[(0, 3)],
        m[(1, 0)] * p[0] + m[(1, 1)] * p[1] + m[(1, 2)] * p[2] + m[(1, 3)],
        m[(2, 0)] * p[0] + m[(2, 1)] * p[1] + m[(2, 2)] * p[2] + m[(2, 3)],
    ]
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn extend_ring_bounds(
    ring: &[Point2<f64>],
    depth: f64,
    unit: f64,
    shear: Option<&Matrix4<f64>>,
    position: Option<&Matrix4<f64>>,
    world: &Matrix4<f64>,
    bounds: &mut Aabb3,
    magnitude: &mut f64,
) -> Option<()> {
    for vertex in ring {
        for step in 0..2u8 {
            let raw = [vertex.x, vertex.y, if step == 0 { 0.0 } else { depth }];
            let mut offset = raw;
            if let Some(s) = shear {
                offset = mul34(s, offset);
            }
            if let Some(pos) = position {
                offset = mul34(pos, offset);
            }
            let scaled = [offset[0] * unit, offset[1] * unit, offset[2] * unit];
            let point = mul34(world, scaled);
            for axis in 0..3 {
                if !point[axis].is_finite() {
                    return None;
                }
                // Bound error in intermediate f32 vertices as well
                // as final published positions.
                *magnitude = (*magnitude)
                    .max(raw[axis].abs() * unit)
                    .max(scaled[axis].abs())
                    .max(point[axis].abs());
            }
            bounds.extend(point);
        }
    }
    Some(())
}

/// Certify the work before lowering. Composite profiles and curved rings
/// can expand far beyond the size of the representation's Items list.
#[inline(never)]
fn admit_profile(
    extrusion: &DecodedEntity,
    decoder: &mut EntityDecoder<'_>,
    remaining: &mut usize,
) -> Option<()> {
    let profile = decoder.decode_by_id(extrusion.ref_at(slot::IfcExtrudedAreaSolid::SWEPT_AREA)?).ok()?;
    let holes = match profile.ifc_type {
        IfcType::IfcRectangleProfileDef => {
            *remaining = remaining.checked_sub(4)?;
            return Some(());
        }
        IfcType::IfcArbitraryClosedProfileDef => &[][..],
        IfcType::IfcArbitraryProfileDefWithVoids => {
            profile.get_list(slot::IfcArbitraryProfileDefWithVoids::INNER_CURVES.index())?
        }
        _ => return None,
    };
    let outer = profile.get_ref(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE.index())?;
    *remaining = remaining.checked_sub(holes.len().saturating_add(1))?;
    admit_polyline(outer, decoder, remaining)?;
    for hole in holes {
        admit_polyline(hole.as_entity_ref()?, decoder, remaining)?;
    }
    Some(())
}

fn admit_polyline(curve_id: u32, decoder: &mut EntityDecoder<'_>, remaining: &mut usize) -> Option<()> {
    let curve = decoder.decode_by_id(curve_id).ok()?;
    if curve.ifc_type != IfcType::IfcPolyline {
        return None;
    }
    let points = curve.get_list(slot::IfcPolyline::POINTS.index())?;
    *remaining = remaining.checked_sub(points.len())?;
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_profile_is_refused_before_decoding_points_12691() {
        let router = GeometryRouter::new();
        for (tail, admitted) in [(1, true), (128, false)] {
            let mut points = vec!["#11", "#12", "#13", "#42"];
            points.extend(std::iter::repeat_n("#11", tail));
            let model = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCDIRECTION((0.,0.,1.));
#5=IFCPOLYLINE(({}));
#6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#5);
#7=IFCEXTRUDEDAREASOLID(#6,#2,#4,2.);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#9=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#7));
#10=IFCPRODUCTDEFINITIONSHAPE($,$,(#9));
#11=IFCCARTESIANPOINT((0.,0.));
#12=IFCCARTESIANPOINT((1.,0.));
#13=IFCCARTESIANPOINT((1.,1.));
#42=IFCCARTESIANPOINT((0.,1.));
#43=IFCWALL('0000000000000000000043',$,$,$,$,#3,#10,$,.PARTITIONING.);
ENDSEC;
END-ISO-10303-21;", points.join(","));
            let mut decoder = EntityDecoder::new(model.as_bytes());
            let wall = decoder.decode_by_id(43).unwrap();
            assert!(decoder.get_cached(42).is_none());
            assert_eq!(router.topology_extrusion_bounds(&wall, &mut decoder).is_some(), admitted);
            assert_eq!(decoder.get_cached(42).is_some(), admitted);
        }
    }

    #[test]
    fn millimetre_object_placement_translation_scales_to_metres_12691() {
        let router = GeometryRouter::with_scale(0.001);
        let model = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,500.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCCARTESIANPOINT((0.,0.));
#7=IFCAXIS2PLACEMENT2D(#6,$);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,#7,1000.,200.);
#10=IFCEXTRUDEDAREASOLID(#9,#5,#8,2000.);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#12=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#10));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCWALL('0000000000000000000014',$,$,$,$,#3,#13,$,.PARTITIONING.);
ENDSEC;
END-ISO-10303-21;";
        let mut decoder = EntityDecoder::new(model.as_bytes());
        let wall = decoder.decode_by_id(14).unwrap();
        let bounds = router.topology_extrusion_bounds(&wall, &mut decoder).unwrap();
        assert!((bounds.min[0] - -0.5).abs() < 1e-3, "min x = {}", bounds.min[0]);
        assert!((bounds.max[0] - 0.5).abs() < 1e-3, "max x = {}", bounds.max[0]);
        assert!((bounds.min[1] - 0.4).abs() < 1e-3, "min y = {}", bounds.min[1]);
        assert!((bounds.max[1] - 0.6).abs() < 1e-3, "max y = {}", bounds.max[1]);
        assert!(bounds.min[2].abs() < 1e-3, "min z = {}", bounds.min[2]);
        assert!((bounds.max[2] - 2.0).abs() < 1e-3, "max z = {}", bounds.max[2]);
    }
}
