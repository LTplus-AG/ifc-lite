// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::normalize_optional_string;
use crate::style::GeometryStyleInfo;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use ifc_lite_geometry::representation::{mapped_item_representation_id, pds_representation_ids};
use rustc_hash::{FxHashMap, FxHashSet};

pub(super) fn collect_presentation_layer_assignments(
    layer_by_assigned_representation: &mut FxHashMap<u32, String>,
    layer_assignment: &DecodedEntity,
) {
    let Some(layer_name) = normalize_optional_string(layer_assignment.get_string(slot::IfcPresentationLayerAssignment::NAME.index())) else {
        return;
    };

    let Some(assigned_items) = layer_assignment.get_refs(slot::IfcPresentationLayerAssignment::ASSIGNED_ITEMS.index()) else {
        return;
    };

    for assigned in assigned_items {
        layer_by_assigned_representation
            .entry(assigned)
            .or_insert_with(|| layer_name.clone());
    }
}

pub(crate) fn resolve_element_color_for_product_definition_shape(
    product_definition_shape_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    find_color_in_representation(product_definition_shape_id, geometry_styles, decoder)
}

/// [`resolve_element_color_for_product_definition_shape`] and the styled item
/// the colour comes from, from the one walk (#10698).
pub(crate) fn resolve_element_style_for_product_definition_shape(
    product_definition_shape_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    decoder: &mut EntityDecoder,
) -> Option<([f32; 4], u32)> {
    let source =
        crate::element::product_shape_style_source(product_definition_shape_id, &|id| geometry_styles.contains_key(&id), decoder)?;
    geometry_styles.get(&source).map(|style| (style.color, source))
}

pub(super) fn resolve_presentation_layer_for_product_definition_shape(
    product_definition_shape_id: u32,
    layer_by_assigned_representation: &FxHashMap<u32, String>,
    cache_by_representation: &mut FxHashMap<u32, Option<String>>,
    decoder: &mut EntityDecoder,
) -> Option<String> {
    if let Some(layer_name) = layer_by_assigned_representation.get(&product_definition_shape_id) {
        return Some(layer_name.clone());
    }

    let product_definition_shape = decoder.decode_by_id(product_definition_shape_id).ok()?;
    let representation_ids = pds_representation_ids(&product_definition_shape);

    for representation_id in representation_ids {
        if let Some(layer_name) = resolve_presentation_layer_name(
            representation_id,
            layer_by_assigned_representation,
            cache_by_representation,
            decoder,
        ) {
            return Some(layer_name);
        }
    }

    None
}

/// One unit of pending work. `IfcPresentationLayerAssignment.AssignedItems` is
/// a SELECT over both representations and representation items, so the walk
/// has to be able to test either.
enum Step {
    Representation { id: u32, parent: Option<u32> },
    Item { item_id: u32, owner: u32 },
}

/// Memoise a hit: `Some(layer)` for `start` and every representation on the
/// path that led to it, `None` for every other representation the walk
/// visited.
///
/// The chain is sound because the walk is depth-first in document order and
/// returns on the FIRST match: for each ancestor, everything earlier in its
/// own traversal order was explored and missed, so this hit is that ancestor's
/// first match too. The `None`s are sound because the stack is LIFO: a hit
/// while a representation's items were still pending could only have come
/// from inside its subtree, which puts it on the chain. So anything visited
/// and NOT on the chain was explored to exhaustion.
///
/// Both halves are what the recursive version got for free on unwind, and both
/// matter for mapped-item instancing, where every occurrence has its own root
/// and what they share is the subtree below the map.
fn memoise_hit(
    start: u32,
    layer: &str,
    parent_of: &FxHashMap<u32, u32>,
    visited: FxHashSet<u32>,
    cache_by_representation: &mut FxHashMap<u32, Option<String>>,
) {
    let mut chain: FxHashSet<u32> = FxHashSet::default();
    let mut at = Some(start);
    while let Some(id) = at {
        chain.insert(id);
        at = parent_of.get(&id).copied();
    }
    for id in visited {
        let answer = chain.contains(&id).then(|| layer.to_string());
        cache_by_representation.insert(id, answer);
    }
}

/// Resolve the presentation layer for one `IfcRepresentation`, chasing
/// `IfcMappedItem` -> `IfcRepresentationMap` -> `MappedRepresentation`.
///
/// ITERATIVE, deliberately. The reference graph comes from the file, so it is
/// exporter- and attacker-controlled, and this walk used to recurse with only
/// a path-scoped cycle guard. A visited set bounds cycles and revisits but not
/// a long ACYCLIC chain: every insert succeeds, the guard never fires, and the
/// stack still overflows. A Rust stack overflow is SIGABRT, not a catchable
/// panic, so nothing upstream turns it into a load error and in the wasm
/// geometry worker it takes the instance down. Reproduced on 6.9 MB of
/// well-formed IFC: 60 000 nested mapped items, every id distinct.
///
/// AGENTS.md asks for this shape over a depth cap, and the reason applies
/// exactly here: with no call stack to consume there is nothing left for a cap
/// to protect, and the visited set becomes sufficient on its own. A cap would
/// also have to answer "what is a legitimate nesting depth", and answering it
/// wrong loses a layer silently on a file no exporter would call malformed.
/// `appearance::evaluated_source::validate_style_tree` walks a comparable
/// graph the same way.
///
/// Work is bounded without a budget: each representation is expanded at most
/// once, and items are pushed only from a representation being expanded for
/// the first time, so the total is at most the number of item references in
/// the file.
///
/// Traversal order is the document order the recursive version had, and it is
/// load-bearing because the first match wins: a file may assign layers at more
/// than one depth. Items are pushed in reverse so the first pops first, and
/// pushing a mapped item's target representation on top descends into it
/// before the next sibling item is examined.
fn resolve_presentation_layer_name(
    root_representation_id: u32,
    layer_by_assigned_representation: &FxHashMap<u32, String>,
    cache_by_representation: &mut FxHashMap<u32, Option<String>>,
    decoder: &mut EntityDecoder,
) -> Option<String> {
    if let Some(cached) = cache_by_representation.get(&root_representation_id) {
        return cached.clone();
    }

    let mut visited: FxHashSet<u32> = FxHashSet::default();
    // Recorded at pop time, not push time: the same representation can be
    // pushed by two different items before either is popped, and the parent
    // that counts is the one whose step was actually taken.
    let mut parent_of: FxHashMap<u32, u32> = FxHashMap::default();
    let mut stack = vec![Step::Representation { id: root_representation_id, parent: None }];

    while let Some(step) = stack.pop() {
        match step {
            Step::Representation { id: representation_id, parent } => {
                if !visited.insert(representation_id) {
                    continue;
                }
                if let Some(parent) = parent {
                    parent_of.insert(representation_id, parent);
                }

                match cache_by_representation.get(&representation_id) {
                    // Explored to exhaustion by an earlier element, so this is
                    // the whole subtree's answer, not a partial one.
                    Some(Some(layer_name)) => {
                        let hit = layer_name.clone();
                        memoise_hit(representation_id, &hit, &parent_of, visited, cache_by_representation);
                        return Some(hit);
                    }
                    Some(None) => continue,
                    None => {}
                }

                if let Some(layer_name) = layer_by_assigned_representation.get(&representation_id) {
                    let hit = layer_name.clone();
                    memoise_hit(representation_id, &hit, &parent_of, visited, cache_by_representation);
                    return Some(hit);
                }

                let Ok(representation) = decoder.decode_by_id(representation_id) else {
                    continue;
                };
                let Some(items) = representation.get_refs(slot::IfcShapeRepresentation::ITEMS.index()) else {
                    continue;
                };
                for item_id in items.into_iter().rev() {
                    stack.push(Step::Item { item_id, owner: representation_id });
                }
            }
            Step::Item { item_id, owner } => {
                if let Some(layer_name) = layer_by_assigned_representation.get(&item_id) {
                    let hit = layer_name.clone();
                    memoise_hit(owner, &hit, &parent_of, visited, cache_by_representation);
                    return Some(hit);
                }

                let Ok(item) = decoder.decode_by_id(item_id) else {
                    continue;
                };
                if item.ifc_type != IfcType::IfcMappedItem {
                    continue;
                }
                let Some(mapped_representation_id) = mapped_item_representation_id(&item, decoder) else {
                    continue;
                };
                stack.push(Step::Representation { id: mapped_representation_id, parent: Some(owner) });
            }
        }
    }

    // The walk ran to exhaustion, so every representation it reached had its
    // whole closure searched. `None` is the true answer for all of them, not
    // an artefact of where the walk started, and memoising the lot is what
    // keeps a shared library representation from being re-walked per element.
    for representation_id in visited {
        cache_by_representation.insert(representation_id, None);
    }

    None
}


/// Find a color in a representation (`IfcProductDefinitionShape`): the colour
/// of [`crate::element::product_shape_style_source`], which walks each
/// `IfcShapeRepresentation`'s items through the canonical bounded
/// `IfcMappedItem` chase (#913 §2.7) instead of a local copy of it. A second,
/// separately bounded copy here is how a one-hop-deep fallback once diverged
/// from the canonical path, and how widening it reintroduced the unbounded
/// recursion #2863/#2864 had bounded. The finish join (#5984) reads the same
/// source, so the element colour and the element finish cannot come from
/// different styles.
fn find_color_in_representation(
    repr_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let source = crate::element::product_shape_style_source(
        repr_id,
        &|id| geometry_styles.contains_key(&id),
        decoder,
    )?;
    geometry_styles.get(&source).map(|style| style.color)
}

/// The element-colour precedence: a style found under the product's representation wins, otherwise the material
/// chain's fallback. `None` leaves the caller's own default in force, so each caller keeps its default and its
/// optional-colour contract. Used through [`resolve_product_element_color`] by the authoring pipeline
/// (`appearance::canonical`) and the retained appearance. `AppearanceResolver::resolve` (`job.rs`) applies the same
/// rule in place on its per-shape cache and keeps its own `if`/`else`: routing it through this helper changes the
/// default wasm by 29 bytes (measured against the merge base), which the default-wasm identity gate forbids for a
/// behaviour-neutral edit. The two are pinned together by the retained-vs-exact per-key appearance gate.
#[inline(always)]
pub(crate) fn element_color_precedence(
    direct: Option<[f32; 4]>,
    material: impl FnOnce() -> Option<[f32; 4]>,
) -> Option<[f32; 4]> {
    direct.or_else(material)
}

/// [`element_color_precedence`] for a product whose representation is `shape` and whose materials come from the
/// model's per-element material colours.
#[inline(always)]
pub(crate) fn resolve_product_element_color(
    shape: Option<u32>,
    product_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    element_material_colors: &FxHashMap<u32, Vec<[f32; 4]>>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    element_color_precedence(
        shape.and_then(|shape| resolve_element_color_for_product_definition_shape(shape, geometry_styles, decoder)),
        || element_material_colors.get(&product_id).and_then(|colors| crate::style::element_material_fallback_color(colors)),
    )
}

/// [`resolve_product_element_color`] and the source of the colour it picks,
/// from the same decision (#10698): the product shape's styled item, else
/// `Unstyled` for the material fallback.
#[cfg(feature = "retained-runtime")]
pub(crate) fn resolve_product_element_style(
    shape: Option<u32>,
    product_id: u32,
    geometry_styles: &FxHashMap<u32, GeometryStyleInfo>,
    element_material_colors: &FxHashMap<u32, Vec<[f32; 4]>>,
    decoder: &mut EntityDecoder,
) -> Option<([f32; 4], crate::element::StyleSource)> {
    use crate::element::StyleSource;
    shape
        .and_then(|shape| resolve_element_style_for_product_definition_shape(shape, geometry_styles, decoder))
        .map(|(color, source)| (color, StyleSource::Style(source)))
        .or_else(|| {
            element_material_colors
                .get(&product_id)
                .and_then(|colors| crate::style::element_material_fallback_color(colors))
                .map(|color| (color, StyleSource::Unstyled))
        })
}

#[cfg(test)]
#[path = "color_layer_tests.rs"]
mod tests;
