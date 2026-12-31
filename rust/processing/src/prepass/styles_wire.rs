// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Flat wire encoders and finish codecs for resolved prepass styles.

use super::ResolvedPrepass;
use crate::style::SpecularMaterial;
use ifc_lite_core::EntityDecoder;
use rustc_hash::FxHashMap;

/// Flat wire encodings of the resolved styles for the browser's
/// `styleIds`/`styleColors` arrays: the rich style index flattened to
/// `(ids, rgba8)`, with IfcIndexedColourMap dominants, flat material colours,
/// and each element's material fallback colour
/// ([`crate::style::element_material_fallback_color`], the native rule)
/// filling the gaps — the layered precedence the browser prepasses ship.
/// Inverse: [`crate::prepass::style_colors_from_flat`].
pub fn flat_styles_rgba8(resolved: &ResolvedPrepass, decoder: &mut EntityDecoder) -> (Vec<u32>, Vec<u8>) {
    let mut merged: FxHashMap<u32, [f32; 4]> = resolved
        .geometry_style_index
        .iter()
        .map(|(&id, info)| (id, info.color))
        .collect();
    for (&geometry_id, &color) in &resolved.indexed_colour_index {
        merged.entry(geometry_id).or_insert(color);
    }
    // Flat material_id → colour, then element id → its material fallback
    // colour, so `processGeometryBatch`'s per-element fallback picks up the
    // colour the native pipeline uses (PROCESSING-4, #7691).
    let material_styles = crate::style::build_material_style_index(
        &resolved.material_def_reprs,
        &resolved.orphan_styled_items,
        decoder,
    );
    for (&mat_id, &color) in crate::style::flatten_material_color_index(&material_styles).iter() {
        merged.entry(mat_id).or_insert(color);
    }
    for (&element_id, colors) in &resolved.element_material_colors {
        if let Some(color) = crate::style::element_material_fallback_color(colors) {
            merged.entry(element_id).or_insert(color);
        }
    }

    // Emit id-ascending: hashmap iteration order is an implementation detail,
    // and these arrays are wire output. Consumers rebuild a map (see the sort
    // rationale on `flat_voids`), so the order is free to pin.
    let mut entries: Vec<(u32, [f32; 4])> = merged.into_iter().collect();
    crate::prepass_wire::sort_style_entries_by_id(&mut entries);
    let mut ids: Vec<u32> = Vec::with_capacity(entries.len());
    let mut rgba: Vec<u8> = Vec::with_capacity(entries.len() * 4);
    for (id, color) in entries {
        ids.push(id);
        rgba.extend_from_slice(&crate::style::Rgba::from_array(color).to_rgba8());
    }
    (ids, rgba)
}

/// [`flat_styles_rgba8`] plus the parallel `styleFinishes` wire (#5582): two
/// `f32` per style id, `[metallic, roughness]`, in the SAME order as `ids`,
/// `f32::NAN` for an unauthored field. The id order is decided once, by the
/// rgba8 flatten; the finishes are a per-id lookup over it into
/// `geometry_finishes` ([`crate::prepass_styled::resolve_geometry_finishes`]
/// over the same styled items). A geometry style always wins its id in that
/// flatten, so only geometry-style entries can carry a finish; the
/// indexed-colour, material and element-colour fallbacks are colour-only and
/// get `[NAN, NAN]`.
pub fn flat_styles_with_finishes(
    resolved: &ResolvedPrepass,
    geometry_finishes: &FxHashMap<u32, SpecularMaterial>,
    decoder: &mut EntityDecoder,
) -> (Vec<u32>, Vec<u8>, Vec<f32>) {
    let (ids, rgba) = flat_styles_rgba8(resolved, decoder);
    let finishes = style_finishes_for_ids(&ids, |id| geometry_finishes.get(&id).copied());
    (ids, rgba, finishes)
}

/// The `styleFinishes` wire for an already-ordered id list: `finish_of(id)`'s
/// [`finish_to_wire`] pair per id, in `ids` order. Shared by the serial
/// flatten and the sharded finalize so both encode identically.
pub fn style_finishes_for_ids(
    ids: &[u32],
    mut finish_of: impl FnMut(u32) -> Option<SpecularMaterial>,
) -> Vec<f32> {
    let mut out = Vec::with_capacity(ids.len() * 2);
    for &id in ids {
        out.extend_from_slice(&finish_to_wire(finish_of(id)));
    }
    out
}

/// One style's `[metallic, roughness]` wire pair; `f32::NAN` marks a field the
/// file did not author. Inverse: [`finish_from_wire`].
pub fn finish_to_wire(finish: Option<SpecularMaterial>) -> [f32; 2] {
    let f = finish.unwrap_or_default();
    [f.metallic.unwrap_or(f32::NAN), f.roughness.unwrap_or(f32::NAN)]
}

/// Decode one `[metallic, roughness]` wire pair. A non-finite field is
/// unauthored; a pair with neither field authored is no finish at all.
pub fn finish_from_wire(pair: [f32; 2]) -> Option<SpecularMaterial> {
    let field = |v: f32| v.is_finite().then_some(v);
    let (metallic, roughness) = (field(pair[0]), field(pair[1]));
    (metallic.is_some() || roughness.is_some()).then_some(SpecularMaterial { metallic, roughness })
}
