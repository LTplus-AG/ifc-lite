// SPDX-License-Identifier: MPL-2.0
//! Which product may draw a sectioned solid that reaches past its line up to the
//! end of it (#16102), and whether the finished solid is where it should be.
//!
//! Only the entries that receive the void index ask. The others do not know
//! whether an opening cuts the product, and keep refusing such a solid.
use super::processing::{finish_item_mesh, SourceHygiene};
use super::transforms::local_origin::coarse_radius;
use super::{GeometryRouter, ProcessorOrigin};
use crate::extrusion::extrude_profile;
use crate::mesh_check::{is_watertight, signed_volume};
use crate::processors::sectioned::line_end::on_line;
use crate::representation::{product_shape, Select};
use crate::{Mesh, Point3, Vector3};
use ifc_lite_core::AttributeValue::{self, List};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use rustc_hash::FxHashMap;

impl GeometryRouter {
    /// The sectioned solid of `element` up to the end of its line, placed, with the
    /// solid's id. `None` unless the element is that solid and nothing else and no
    /// opening points at it. Anything that does not read is `None` too.
    pub(crate) fn solid_to_line_end(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>,
    ) -> Option<(u32, Mesh)> {
        // A solid that cuts or joins another one would do so over the wrong length,
        // and the slices of a layered product are not this solid as a whole. Without a
        // usable length unit nothing is drawn (#7678).
        if self.length_unit_refused()
            || void_index.contains_key(&element.id)
            || element.ifc_type.is_subtype_of(IfcType::IfcFeatureElement)
            || self.is_material_layer_sliceable(element.id)
        {
            return None;
        }
        let solid = only_sectioned_solid(element, decoder)?;
        // A registered processor decides for itself what it draws.
        if self.processor_origin(&solid.ifc_type) != Some(ProcessorOrigin::Builtin) {
            return None;
        }
        let scale = self.unit_scale();
        let (section, frame, [drawn, authored]) = on_line(&solid, decoder, scale)?;
        let corners: [Point3<f64>; 8] = std::array::from_fn(|i| {
            let corner = section.outer[i % 4];
            frame.transform_point(&Point3::new(corner.x, corner.y, [0.0, drawn][i / 4])) * scale
        });
        // The extruder builds in f32 where the file puts the solid. From here on its
        // steps are as coarse as the cutting grid.
        if corners.iter().flat_map(|corner| corner.iter()).any(|v| coarse_radius(v.abs() as f32)) {
            return None;
        }
        let placement = self.resolve_object_placement(element, decoder).ok()?;
        let mut mesh = extrude_profile(&section, drawn, Some(frame)).ok()?;
        finish_item_mesh(&mut mesh, scale, None);
        SourceHygiene::Watertight.for_router(self).apply(&mut mesh);
        self.place_mesh(&mut mesh, &placement);
        let (x, y, z) = self.rtc_offset();
        let corners = corners.map(|corner| placement.transform.transform_point(&corner) - Vector3::new(x, y, z));
        // A file in millimetres keeps its numbers: 0.001 * 1000.0 is exactly 1.
        let [drawn, authored] = [drawn, authored].map(|length| length * (scale * 1000.0));
        if !(stands_on(&mesh, &corners) && is_watertight(&mesh) && signed_volume(&mesh) > 0.0 && authored > drawn) {
            return None;
        }
        // Always: as long as it was left out, every load said so.
        self.record_length_on_line(solid.id, drawn, authored, element);
        Some((solid.id, mesh))
    }
}

/// Whether every vertex of `mesh` is at one of `corners`, and every corner has one.
/// Read with the origin of the mesh: the browser stores the vertices around one,
/// and both answers have to be the same.
fn stands_on(mesh: &Mesh, corners: &[Point3<f64>; 8]) -> bool {
    let origin: Point3<f64> = mesh.origin.into();
    let vertices: Vec<_> = mesh.positions.as_chunks::<3>().0.iter().map(|v| origin + Vector3::from(v.map(f64::from))).collect();
    let near = |a: &Point3<f64>, b: &Point3<f64>| (a - b).norm() <= crate::math::tol::LINE_END_CORNER_M;
    vertices.iter().all(|vertex| corners.iter().any(|corner| near(vertex, corner)))
        && corners.iter().all(|corner| vertices.iter().any(|vertex| near(vertex, corner)))
}

/// The one item of the one body of `element`, if that is a sectioned solid.
/// Beside the body the element may have the representations that IFC keeps for a
/// line, an outline or a box, and no other: it could be another body. So every entry
/// of the list has to read.
fn only_sectioned_solid(element: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    let shape = record(element.get(slot::IfcProduct::REPRESENTATION.index())?, IfcType::IfcProductDefinitionShape, decoder)?;
    let [_, _, List(representations)] = &shape.attributes[..] else { return None };
    let mut found = None;
    for representation in representations {
        let representation = record(representation, IfcType::IfcShapeRepresentation, decoder)?;
        let [_, AttributeValue::String(name), _, List(items)] = &representation.attributes[..] else { return None };
        if ["Axis", "FootPrint", "Box"].iter().any(|beside| name.eq_ignore_ascii_case(beside)) {
            continue;
        }
        let [item] = &items[..] else { return None };
        let solid = record(item, IfcType::IfcSectionedSolidHorizontal, decoder)?;
        if name != "Body" || found.replace((representation.id, solid)).is_some() {
            return None;
        }
    }
    let (body, solid) = found?;
    // The ordinary walk has to agree that this is what the element draws.
    let shape = product_shape(element, decoder).ok()??;
    let drawn = shape.select(element, Select::Meshed).map(|representation| representation.id);
    drawn.eq([body]).then_some(solid)
}

/// The record `at` refers to, if it is exactly of the type `want`.
fn record(at: &AttributeValue, want: IfcType, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    decoder.decode_by_id(at.as_entity_ref()?).ok().filter(|record| record.ifc_type == want)
}
