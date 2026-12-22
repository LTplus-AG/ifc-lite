// SPDX-License-Identifier: MPL-2.0

//! Read the same source records for cached, styled and shared occurrences.
//! These paths can receive unchecked references. Use generated indices so a
//! wrong owner keeps the decoder's normal missing-field and resolution errors.

use crate::{Error, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder};

pub(super) fn mapping_source(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<DecodedEntity> {
    let source = item
        .attr(slot::IfcMappedItem::MAPPING_SOURCE.index())
        .ok_or_else(|| Error::geometry("MappedItem missing MappingSource".to_string()))?;
    decoder
        .resolve_ref(source)?
        .ok_or_else(|| Error::geometry("Failed to resolve MappingSource".to_string()))
}

pub(super) fn mapped_representation(
    source: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<DecodedEntity> {
    let representation = source
        .attr(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index())
        .ok_or_else(|| {
            Error::geometry("RepresentationMap missing MappedRepresentation".to_string())
        })?;
    decoder
        .resolve_ref(representation)?
        .ok_or_else(|| Error::geometry("Failed to resolve MappedRepresentation".to_string()))
}

/// Keep the raw list intact for single-item eligibility and work accounting.
/// Each walk decides how to handle missing Items and resolution failures.
pub(in crate::router) fn items(representation: &DecodedEntity) -> Option<&AttributeValue> {
    representation.attr(slot::IfcRepresentation::ITEMS.index())
}
