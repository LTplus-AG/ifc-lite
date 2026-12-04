// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The per-product representation walk behind `extract_symbolic_data`.

use super::fill_provenance;
use super::item_walk::extract_symbolic_item;
use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use super::transform::{self, compose_transforms, resolve_object_placement};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// Emit the symbols of one plan-symbol `IfcShapeRepresentation`
/// (see [`is_symbolic_representation`]) whose items sit in the frame `base`.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_shape_representation(
    shape_rep: &ifc_lite_core::DecodedEntity,
    rep_identifier: &str,
    base: &transform::Transform2D,
    single_representation: bool,
    express_id: u32,
    ifc_type_name: &str,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    rebase: RenderFrameRebase,
    styled_items: &std::collections::HashMap<u32, Vec<u32>>,
    out: &mut SymbolicAccumulator,
) {
    let Some(items_attr) = shape_rep.attr(slot::IfcShapeRepresentation::ITEMS) else {
        return;
    };
    let Ok(items) = decoder.resolve_ref_list(items_attr) else {
        return;
    };
    let direct_fill_ids = fill_provenance::direct_fill_ids(&items, single_representation);
    for item in items {
        if out.is_exhausted() {
            break;
        }
        extract_symbolic_item(
            &item,
            decoder,
            express_id,
            ifc_type_name,
            rep_identifier,
            unit_scale,
            base,
            rebase,
            styled_items,
            out,
            direct_fill_ids.contains(&item.id).then_some(item.id),
        );
    }
}

/// Walk the product's own `Representation`. Returns whether it carries a
/// symbolic representation ([`is_symbolic_representation`]), whether or
/// not any item yielded output: that decides if the type is consulted.
#[allow(clippy::too_many_arguments)]
pub(super) fn walk_own_representations(
    entity: &ifc_lite_core::DecodedEntity,
    id: u32,
    ifc_type_name: &str,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    rebase: RenderFrameRebase,
    styled_items: &std::collections::HashMap<u32, Vec<u32>>,
    out: &mut SymbolicAccumulator,
) -> bool {
    let Some(representation_attr) = entity.attr(slot::IfcProduct::REPRESENTATION) else {
        return false;
    };
    if representation_attr.is_null() {
        return false;
    }
    let Ok(Some(representation)) = decoder.resolve_ref(representation_attr) else {
        return false;
    };
    let Some(reps_attr) = representation.attr(slot::IfcProductDefinitionShape::REPRESENTATIONS) else {
        return false;
    };
    let Ok(representations) = decoder.resolve_ref_list(reps_attr) else {
        return false;
    };

    let mut has_symbolic = false;
    let single_representation = representations.len() == 1;
    for shape_rep in representations {
        if out.is_exhausted() { break; }
        if shape_rep.ifc_type != IfcType::IfcShapeRepresentation {
            continue;
        }
        if !is_symbolic_representation(&shape_rep, decoder) {
            continue;
        }
        let rep_identifier = shape_rep
            .string_at(slot::IfcShapeRepresentation::REPRESENTATION_IDENTIFIER)
            .unwrap_or("");
        has_symbolic = true;

        // Retain the shared 3D ObjectPlacement frame until plan projection.
        let placement_transform = resolve_object_placement(entity, decoder, unit_scale);

        let context_transform = transform::resolve_context_transform(&shape_rep, decoder, unit_scale);
        // A small 3D WCS rotation can couple a large local Z into plan
        // XY. Compose before projection without an approximate identity
        // shortcut, even when its XY block appears unchanged (#7779).
        let combined_transform = compose_transforms(&context_transform, &placement_transform);
        emit_shape_representation(
            &shape_rep,
            rep_identifier,
            &combined_transform,
            single_representation,
            id,
            ifc_type_name,
            decoder,
            unit_scale,
            rebase,
            styled_items,
            out,
        );
    }
    has_symbolic
}

/// Whether `shape_rep` is a plan symbol: identified Plan / Annotation /
/// FootPrint / Axis, of type `Annotation2D`, or in a `Plan` context. Bonsai
/// writes a window's plan symbol as `'Body'` / `Annotation2D` in a Plan
/// subcontext, which the identifier alone does not reveal (#12675).
pub(super) fn is_symbolic_representation(shape_rep: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    let identifier = shape_rep.string_at(slot::IfcShapeRepresentation::REPRESENTATION_IDENTIFIER);
    let rep_type = shape_rep.string_at(slot::IfcShapeRepresentation::REPRESENTATION_TYPE);
    matches!(identifier, Some("Plan" | "Annotation" | "FootPrint" | "Axis"))
        || rep_type.is_some_and(|t| t.eq_ignore_ascii_case("Annotation2D"))
        || in_plan_context(shape_rep, decoder)
}

/// `ContextOfItems` has `ContextType` `Plan`; a subcontext that leaves it
/// unset takes its `ParentContext`'s.
fn in_plan_context(shape_rep: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    let is_plan = |t: Option<&str>| t.is_some_and(|t| t.eq_ignore_ascii_case("Plan"));
    let Some(context_id) = shape_rep.ref_at(slot::IfcShapeRepresentation::CONTEXT_OF_ITEMS) else {
        return false;
    };
    let Ok(context) = decoder.decode_by_id(context_id) else {
        return false;
    };
    match context.ifc_type {
        IfcType::IfcGeometricRepresentationContext => {
            is_plan(context.string_at(slot::IfcGeometricRepresentationContext::CONTEXT_TYPE))
        }
        IfcType::IfcGeometricRepresentationSubContext => {
            match context.string_at(slot::IfcGeometricRepresentationSubContext::CONTEXT_TYPE) {
                Some(own) => is_plan(Some(own)),
                None => context
                    .ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT)
                    .and_then(|parent| decoder.decode_by_id(parent).ok())
                    .is_some_and(|parent| {
                        parent.ifc_type == IfcType::IfcGeometricRepresentationContext
                            && is_plan(parent.string_at(slot::IfcGeometricRepresentationContext::CONTEXT_TYPE))
                    }),
            }
        }
        _ => false,
    }
}
