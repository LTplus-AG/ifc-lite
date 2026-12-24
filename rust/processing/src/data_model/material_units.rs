// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The length unit of each owner of a material layer (#14634).

use crate::project_units::LengthScales;
use ifc_lite_core::{keyword_eq, slot, EntityDecoder, EntityScanner};
use rustc_hash::FxHashSet;

pub(super) struct MaterialUnits<'u> {
    lengths: LengthScales<'u>,
    mixed_types: FxHashSet<u32>,
}

impl<'u> MaterialUnits<'u> {
    /// Reads the file again only when its projects differ in their units.
    pub(super) fn new(content: &[u8], lengths: LengthScales<'u>, decoder: &EntityDecoder) -> Self {
        let mut mixed_types = FxHashSet::default();
        if lengths.projects.is_some() {
            mixed_types = types_in_several_units(content, lengths, decoder);
        }
        if !mixed_types.is_empty() {
            tracing::warn!(
                types = mixed_types.len(),
                "types used by projects in different length units: the thickness of their layers has no one \
                 value, so their own material rows are left out"
            );
        }
        Self { lengths, mixed_types }
    }

    /// A type used by occurrences in different length units has no single valid
    /// layer thickness. Its association stays unresolved until the wire can
    /// carry material definitions per occurrence.
    pub(super) fn is_mixed_type(&self, entity_id: u32) -> bool {
        self.mixed_types.contains(&entity_id)
    }

    pub(super) fn scale_for(&self, entity_id: u32) -> f64 {
        self.lengths.of(entity_id)
    }
}

fn types_in_several_units(content: &[u8], lengths: LengthScales, decoder: &EntityDecoder) -> FxHashSet<u32> {
    let mut mixed = FxHashSet::default();
    let mut scanner = EntityScanner::new(content);
    while let Some((_, keyword, start, end)) = scanner.next_entity() {
        if !keyword_eq(keyword, "IFCRELDEFINESBYTYPE") {
            continue;
        }
        let Ok(rel) = decoder.decode_at_uncached(start, end) else { continue };
        let Some(type_id) = rel.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE) else { continue };
        // A type is read in the units of the first object it defines, so any
        // object in another unit makes it a mixed one.
        let own = lengths.of(type_id).to_bits();
        let objects = rel.ref_list_at(slot::IfcRelDefinesByType::RELATED_OBJECTS).unwrap_or_default();
        if objects.into_iter().any(|object| lengths.of(object).to_bits() != own) {
            mixed.insert(type_id);
        }
    }
    mixed
}
