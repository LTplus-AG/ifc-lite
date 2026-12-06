// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point3};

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
        let representations = shape.get_list(slot::IfcProductDefinitionShape::REPRESENTATIONS.index())?;
        let mut remaining = MAX_BOUNDS_ENTRIES.checked_sub(representations.len())?;
        let representations: Option<smallvec::SmallVec<[_; 2]>> = representations.iter()
            .map(|reference| decoder.decode_by_id(reference.as_entity_ref()?).ok())
            .collect();
        let representations = representations?;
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

/// Certify the work before lowering. Composite profiles and curved rings
/// can expand far beyond the size of the representation's Items list.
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
    for curve in std::iter::once(Some(outer)).chain(holes.iter().map(|hole| hole.as_entity_ref())) {
        let curve = decoder.decode_by_id(curve?).ok()?;
        if curve.ifc_type != IfcType::IfcPolyline {
            return None;
        }
        let points = curve.get_list(slot::IfcPolyline::POINTS.index())?;
        *remaining = remaining.checked_sub(points.len())?;
    }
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
