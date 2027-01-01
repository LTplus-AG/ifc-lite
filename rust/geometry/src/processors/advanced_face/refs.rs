// SPDX-License-Identifier: MPL-2.0
//! Single attributes of records that are only walked through. Lists at the start of
//! a record have `EntityDecoder::get_entity_ref_list_fast`.
use ifc_lite_core::EntityDecoder;

/// The entity that an attribute names.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn follow(id: u32, attribute: usize, decoder: &mut EntityDecoder) -> Option<u32> {
    decoder.decode_by_id(id).ok()?.get(attribute)?.as_entity_ref()
}

/// A flag that is written out.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn flag(id: u32, attribute: usize, decoder: &mut EntityDecoder) -> Option<bool> {
    decoder.decode_by_id(id).ok()?.get_bool(attribute)
}
