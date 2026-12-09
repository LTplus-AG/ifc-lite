// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared style payload for serial, sharded and sparse pre-passes.

/// Serialize a [`ifc_lite_processing::prepass::ResolvedPrepass`] into the flat `styles` wire payload
/// (styleIds/styleColors/styleFinishes/voidKeys/voidCounts/voidValues/materialElementIds/
/// materialColorCounts/materialColors). Shared by the serial pre-pass's
/// styles event and the sharded finalize so the two cannot drift.
#[inline(never)]
pub(super) fn styles_payload(
    resolved: &ifc_lite_processing::prepass::ResolvedPrepass,
    geometry_finishes: &rustc_hash::FxHashMap<u32, ifc_lite_processing::style::SpecularMaterial>,
    decoder: &mut ifc_lite_core::EntityDecoder,
) -> js_sys::Object {
    let flat =
        ifc_lite_processing::prepass::flat_styles_with_finishes(resolved, geometry_finishes, decoder);
    styles_payload_with_flat(flat, resolved)
}

/// [`styles_payload`] with the style columns precomputed (the sharded
/// finalize computes them via the column-based flatten).
#[inline(never)]
pub(super) fn styles_payload_with_flat(
    (style_ids_vec, style_colors_vec, style_finishes_vec): (Vec<u32>, Vec<u8>, Vec<f32>),
    resolved: &ifc_lite_processing::prepass::ResolvedPrepass,
) -> js_sys::Object {
    let (void_keys_vec, void_counts_vec, void_values_vec) =
        ifc_lite_processing::prepass::flat_voids(&resolved.void_index);
    let (mat_ids_vec, mat_counts_vec, mat_colors_vec) =
        ifc_lite_processing::prepass::flat_material_colors(&resolved.element_material_colors);
    let result = js_sys::Object::new();
    crate::api::set_js_prop(&result, "styleIds", &js_sys::Uint32Array::from(style_ids_vec.as_slice()));
    crate::api::set_js_prop(&result, "styleColors", &js_sys::Uint8Array::from(style_colors_vec.as_slice()));
    crate::api::set_js_prop(&result, "styleFinishes", &js_sys::Float32Array::from(style_finishes_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidKeys", &js_sys::Uint32Array::from(void_keys_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidCounts", &js_sys::Uint32Array::from(void_counts_vec.as_slice()));
    crate::api::set_js_prop(&result, "voidValues", &js_sys::Uint32Array::from(void_values_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialElementIds", &js_sys::Uint32Array::from(mat_ids_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialColorCounts", &js_sys::Uint32Array::from(mat_counts_vec.as_slice()));
    crate::api::set_js_prop(&result, "materialColors", &js_sys::Uint8Array::from(mat_colors_vec.as_slice()));
    result
}
