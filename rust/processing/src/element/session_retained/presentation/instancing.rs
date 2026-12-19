// SPDX-License-Identifier: MPL-2.0
//! M11-I: optional view sharing, never a discharged presentation obligation.
use super::{ShapeOnlyProduct, Context, Requirement};
use ifc_lite_geometry::resource;
use super::super::publication::ShapePart;
#[path = "instancing_key.rs"]
mod key;

pub(super) fn apply(product: &mut ShapeOnlyProduct, context: &Context<'_>) -> Vec<Requirement> {
    if context.layer_class != 0 || product.parts.len() != 1 || product.cuts != 0 || product.parts.iter().any(|p| p.surface.is_some() || p.layer.is_some()) || context.plan.values().len() != 1 {
        return Vec::new();
    }
    let Some(value) = context.plan.values().next() else { return Vec::new() };
    let Some(map) = value.instance_representation_map() else { return Vec::new() };
    if value.bindings().next().is_none() { return Vec::new(); }
    // The colour is the one M11-A resolved and bound to the part (#14048): appearance
    // runs first and sets every part, so nothing is decoded again here.
    let part = &mut product.parts[0];
    let Some(appearance) = part.appearance.as_ref() else { return Vec::new() };
    if appearance.rgba[3] < 0.99 || !appearance.rgba[3].is_finite() || appearance.geometry_class != 0 || appearance.material_id.is_some() {
        return Vec::new();
    }
    // Hashing streams bytes without another mesh allocation. Budget exhaustion
    // latches the product stop; publication's final validate prevents emission.
    if resource::charge(resource::Cost { work: (part.positions.len() + part.indices.len()
        + part.normals.as_ref().map_or(0, Vec::len)
        + part.faces.as_ref().map_or(0, |f| f.triangles.len() + f.table.len())) as u64,
        ..Default::default() }).is_err() { return Vec::new(); }
    part.instance_key = Some(key::instance_key(map, part));
    Vec::new()
}
