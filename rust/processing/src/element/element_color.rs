// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Colour and material-name resolution for one element's sub-meshes.
//!
//! Split out of `element.rs` under the ~400-line module rule. This half is
//! a pure function of (geometry id, style map) with its own bounded walk;
//! the mesh production it serves stays in `element.rs`.
//!
//! Each colour walk here first answers WHICH styled item the colour comes from
//! (its "style source"); the colour is that item's entry in the style map. The
//! finish join (`crate::style::finish_join`, #5984) asks these same walks the
//! same question, so a mesh's finish can only come from the style its colour
//! came from: one traversal, one bound, no second copy to drift.

use super::BooleanOperandStyles;
use crate::style::{FullIndexedColourMap, GeometryStyleInfo};
use ifc_lite_core::{parser::StepRecord, slot, DecodedEntity, EntityDecoder, IfcType};
// Re-exported, not merely imported: the depth-cap test reads it back through
// THIS module so that swapping to a private copy here fails the test. Importing
// it straight from core in the test compares the constant with itself.
pub(crate) use ifc_lite_core::MAX_MAPPED_ITEM_DEPTH;
use ifc_lite_geometry::representation::{
    mapped_item_representation_id, pds_representation_ids, product_shape, product_shape_id, rep_items, Select,
};
use rustc_hash::FxHashMap;

/// Resolve a geometry item's authored colour: direct style on the item, else
/// for a boolean result the nearest styled item down its `FirstOperand` chain
/// ([`BooleanOperandStyles`]), else chase `IfcMappedItem →
/// IfcRepresentationMap → MappedRepresentation.Items` recursively (#913 §2.7 —
/// mapped sub-geometry inherits its underlying item's style), to at most
/// `MAX_MAPPED_ITEM_DEPTH` hops.
#[cfg(test)]
pub(crate) fn find_geometry_item_color(
    geometry_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let source = find_geometry_item_style_source(
        geometry_id, &|id| geometry_styles.contains_key(&id), Some(&BooleanOperandStyles::default()), decoder,
    )?;
    geometry_styles.get(&source).map(|style| style.color)
}

/// The styled item [`find_geometry_item_color`] takes its colour from:
/// `geometry_id` itself when it carries a style, else the nearest styled
/// `FirstOperand` of a boolean result, else the first styled item the bounded
/// `IfcMappedItem` chase reaches. `has_style` is the style map's
/// membership test, so a caller holding the colour map in another shape (the
/// wasm batch's `id -> rgba`) walks exactly the same path. The operand
/// cache is supplied only for item-level resolution. Product and type-map
/// fallbacks can cover several items, so they only consider authored styles
/// on representation items.
pub(crate) fn find_geometry_item_style_source(
    geometry_id: u32,
    has_style: &dyn Fn(u32) -> bool,
    operand_styles: Option<&BooleanOperandStyles>,
    decoder: &mut EntityDecoder,
) -> Option<u32> {
    let mut visited = FxHashMap::default();
    find_geometry_item_style_source_at(geometry_id, has_style, operand_styles, decoder, 0, &mut visited)
}

/// The visited map is GLOBAL to one resolution, not path-scoped: the geometry
/// router removes each id on the way out because it accumulates geometry per
/// path, whereas a colour is a pure function of the item id and the style map.
///
/// It records the DEPTH each item was explored at and permits a revisit from
/// strictly nearer the root. A plain SET is wrong in combination with the cap:
/// an item first reached near the limit is cut before its subtree is searched
/// yet stays marked, so a later shorter branch that WOULD have resolved is
/// skipped and the colour is silently lost — a wrong value rather than a
/// crash, so nothing reports it (Codex, #2868 review). Work stays bounded: an
/// item is re-explored only from closer to the root, at most
/// `MAX_MAPPED_ITEM_DEPTH` times.
///
/// That matters for more than tidiness. A depth cap alone bounds the chain but
/// not the fan-out: a malformed representation holding `k` items that each
/// lead back into the cycle costs `O(k^depth)` decodes, so four self-references
/// at depth 32 is ~2^64 calls — no stack overflow, just a worker pinned
/// forever. Trading an abort for a hang would not have been a fix (#2863).
fn find_geometry_item_style_source_at(
    geometry_id: u32,
    has_style: &dyn Fn(u32) -> bool,
    operand_styles: Option<&BooleanOperandStyles>,
    decoder: &mut EntityDecoder,
    depth: u32,
    visited: &mut FxHashMap<u32, u32>,
) -> Option<u32> {
    // Direct style on this exact geometry item wins.
    if has_style(geometry_id) {
        return Some(geometry_id);
    }
    // An unstyled face set has nothing to inherit. A mapped one can come from the
    // mesh cache, its record never read here: do not read its index lists to learn
    // its type. Only for item-level resolution, whose item was meshed: the
    // product and type-map walks count a record the decoder refuses.
    if operand_styles.is_some() && is_unread_face_set(geometry_id, decoder) {
        return None;
    }
    let geom = decoder.decode_by_id(geometry_id).ok()?;
    if geom.ifc_type != IfcType::IfcMappedItem {
        // Leaves at exactly the mapped depth limit still render.
        return operand_styles?.source(&geom, has_style, decoder);
    }

    // A mapped item: chase the mapping to the underlying geometry and resolve
    // there (recursing handles nested mapped items). Refuse to go deeper than
    // the cap: a cyclic mapping would otherwise recurse until the stack
    // overflows and the process aborts (#2863).
    if depth >= MAX_MAPPED_ITEM_DEPTH {
        return None;
    }
    match visited.get(&geometry_id) {
        // Explored from here or from CLOSER to the root already: that attempt
        // had at least as much room under the cap, so it cannot find anything
        // new. Skipping is safe, and it is what breaks cycles.
        Some(&seen_at) if seen_at <= depth => return None,
        _ => visited.insert(geometry_id, depth),
    };
    let mapped_representation_id = mapped_item_representation_id(&geom, decoder)?;
    let mapped_representation = decoder.decode_by_id(mapped_representation_id).ok()?;
    // IfcShapeRepresentation.Items (attr 3).
    let items = mapped_representation.get_refs(slot::IfcShapeRepresentation::ITEMS.index())?;
    for underlying in items {
        if let Some(source) =
            find_geometry_item_style_source_at(underlying, has_style, operand_styles, decoder, depth + 1, visited)
        {
            return Some(source);
        }
    }
    None
}

/// Whether `id` is a tessellated face set the decoder has not decoded.
fn is_unread_face_set(id: u32, decoder: &mut EntityDecoder) -> bool {
    decoder.get_cached(id).is_none()
        && decoder
            .get_raw_bytes(id)
            .and_then(|record| StepRecord::parse(record)?.keyword_bytes())
            .is_some_and(|keyword| {
                [b"IFCTRIANGULATEDFACESET".as_slice(), b"IFCPOLYGONALFACESET"]
                    .iter()
                    .any(|name| keyword.eq_ignore_ascii_case(name))
            })
}

/// Resolve the authored colour for a type's `IfcRepresentationMap` (#957) by
/// looking up its mapped geometry items in the styled-item index — the same
/// index that colours ordinary products. `None` ⇒ caller falls back to the
/// type's default colour.
pub(crate) fn resolve_color_for_representation_map(
    rep_map_id: u32,
    geometry_style_index: &FxHashMap<u32, GeometryStyleInfo>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let source =
        representation_map_style_source(rep_map_id, &|id| geometry_style_index.contains_key(&id), decoder)?;
    geometry_style_index.get(&source).map(|style| style.color)
}

/// The styled item [`resolve_color_for_representation_map`] takes its colour
/// from: the first of the map's `MappedRepresentation.Items` that resolves,
/// each through [`find_geometry_item_style_source`].
pub(crate) fn representation_map_style_source(
    rep_map_id: u32,
    has_style: &dyn Fn(u32) -> bool,
    decoder: &mut EntityDecoder,
) -> Option<u32> {
    let rep_map = decoder.decode_by_id(rep_map_id).ok()?;
    // IfcRepresentationMap.MappedRepresentation = attr 1.
    let mapped_rep_id = rep_map.get_ref(ifc_lite_core::slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index())?;
    let mapped_rep = decoder.decode_by_id(mapped_rep_id).ok()?;
    // IfcShapeRepresentation.Items = attr 3.
    let item_ids = mapped_rep.get_refs(slot::IfcShapeRepresentation::ITEMS.index())?;
    item_ids
        .into_iter()
        .find_map(|item_id| find_geometry_item_style_source(item_id, has_style, None, decoder))
}

/// The styled item an element's representation-level colour comes from
/// (`processor::color_layer`'s element colour): each `IfcShapeRepresentation`
/// of the `IfcProductDefinitionShape` in order, each of its items through
/// [`find_geometry_item_style_source`], first hit wins.
///
/// `color_layer` used to walk this inline, one hop deep, so a styled leaf two
/// or more mapped-item hops down resolved through the canonical chase but not
/// through that fallback; widening the local walk instead of delegating would
/// have reintroduced the unbounded recursion #2863/#2864 bounded. Delegating
/// to the one guarded chase is what keeps them from diverging.
pub(crate) fn product_shape_style_source(
    product_definition_shape_id: u32,
    has_style: &dyn Fn(u32) -> bool,
    decoder: &mut EntityDecoder,
) -> Option<u32> {
    let shape = decoder.decode_by_id(product_definition_shape_id).ok()?;
    // IfcProductDefinitionShape.Representations = attr 2.
    for shape_repr_id in pds_representation_ids(&shape) {
        let Ok(shape_repr) = decoder.decode_by_id(shape_repr_id) else {
            continue;
        };
        // IfcShapeRepresentation.Items = attr 3.
        let Some(items) = shape_repr.get_refs(slot::IfcShapeRepresentation::ITEMS.index()) else {
            continue;
        };
        for item_id in items {
            if let Some(source) = find_geometry_item_style_source(item_id, has_style, None, decoder) {
                return Some(source);
            }
        }
    }
    None
}

/// The colour every drawn item of `element` resolves to at item level, operand
/// styles included, when they all agree on one. This is what the per-item
/// presentation draws when the element-level walk
/// ([`product_shape_style_source`]) finds nothing, folded to the one colour an
/// element-wide update can carry. `None` when any drawn item resolves to no
/// style or to another colour: an update would then paint an item the item
/// path leaves alone. `None` too for an `IfcMappedItem`: its source can hold
/// leaves of several colours, and the style chase answers with the first.
pub(crate) fn drawn_items_color(
    element: &DecodedEntity,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    operand_styles: &BooleanOperandStyles,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let shape = product_shape(element, decoder).ok().flatten()?;
    let has_style = |id| geometry_styles.contains_key(&id);
    let mut agreed = None;
    for rep in shape.select(element, Select::Meshed) {
        for item in rep_items(rep, decoder).ok()? {
            if item.ifc_type == IfcType::IfcMappedItem {
                return None;
            }
            let source = find_geometry_item_style_source(item.id, &has_style, Some(operand_styles), decoder)?;
            let color = geometry_styles.get(&source)?.color;
            if agreed.is_some_and(|seen| seen != color) {
                return None;
            }
            agreed = Some(color);
        }
    }
    agreed
}

/// Find the first representation item of `entity` that carries a full
/// `IfcIndexedColourMap` (#858). Drives the element-level palette split on
/// the single-mesh fallback path. Keep the selected index key separately from
/// the map's embedded geometry id; malformed inputs may disagree, and assembly
/// historically stamps the embedded id without changing the selected palette.
pub(crate) fn find_indexed_colour_for_element<'a>(
    entity: &DecodedEntity,
    indexed_colour_full: &'a FxHashMap<u32, FullIndexedColourMap>,
    decoder: &mut EntityDecoder,
) -> Option<(u32, &'a FullIndexedColourMap)> {
    let pds_id = product_shape_id(entity)?;
    let pds = decoder.decode_by_id(pds_id).ok()?;
    let repr_ids = pds_representation_ids(&pds);
    for repr_id in repr_ids {
        if let Ok(repr) = decoder.decode_by_id(repr_id) {
            if let Some(items) = repr.get_refs(slot::IfcShapeRepresentation::ITEMS.index()) {
                for item_id in items {
                    if let Some(full) = indexed_colour_full.get(&item_id) {
                        return Some((item_id, full));
                    }
                }
            }
        }
    }
    None
}

/// Whether any body item of `entity`, directly or through `IfcMappedItem`s,
/// is a face set carrying a multi-colour `IfcIndexedColourMap` (a single-colour
/// map is never split, #1807). Such an element's
/// triangles are later mapped back to source faces by index (#858), so the
/// router must keep their order (#5313).
///
/// Walks items iteratively with a visited set (mapped representations are
/// file-supplied and may be cyclic or shared).
pub(crate) fn element_reaches_indexed_colour(
    entity: &DecodedEntity,
    indexed_colour_full: &FxHashMap<u32, FullIndexedColourMap>,
    decoder: &mut EntityDecoder,
) -> bool {
    let Some(pds_id) = product_shape_id(entity) else { return false };
    let Ok(pds) = decoder.decode_by_id(pds_id) else { return false };
    let mut reps: Vec<u32> = pds_representation_ids(&pds).collect();
    let mut visited = rustc_hash::FxHashSet::default();
    while let Some(rep_id) = reps.pop() {
        if !visited.insert(rep_id) {
            continue;
        }
        let Ok(rep) = decoder.decode_by_id(rep_id) else { continue };
        for item_id in rep.get_refs(slot::IfcShapeRepresentation::ITEMS.index()).unwrap_or_default() {
            if indexed_colour_full.get(&item_id).is_some_and(FullIndexedColourMap::has_multiple_colours) {
                return true;
            }
            let Ok(item) = decoder.decode_by_id(item_id) else { continue };
            if item.ifc_type != IfcType::IfcMappedItem {
                continue;
            }
            // IfcMappedItem.MappingSource -> IfcRepresentationMap.MappedRepresentation.
            reps.extend(mapped_item_representation_id(&item, decoder));
        }
    }
    false
}

fn is_opening_with_subparts(ifc_type: &IfcType) -> bool {
    matches!(ifc_type, IfcType::IfcWindow | IfcType::IfcDoor)
}

/// Synthesize a material name for window/door sub-parts that carry no
/// authored style: transparency is a practical proxy for glazing in many BIM
/// exports.
pub(crate) fn infer_opening_subpart_material_name(
    ifc_type: &IfcType,
    color: [f32; 4],
    geometry_id: u32,
) -> Option<String> {
    if !is_opening_with_subparts(ifc_type) {
        return None;
    }

    let prefix = match ifc_type {
        IfcType::IfcDoor => "Door",
        _ => "Window",
    };

    if color[3] <= 0.65 {
        return Some(format!("{}_Glass", prefix));
    }

    Some(format!("{}_Frame_{}", prefix, geometry_id))
}

#[cfg(test)]
#[path = "boolean_operand_style_tests.rs"]
mod boolean_operand_style_tests;
