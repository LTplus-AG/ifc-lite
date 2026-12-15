// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Resolve the type and identifier before choosing representation roles.

use ifc_lite_core::{slot, DecodedEntity, IfcType};

/// The string that should drive body-representation filtering for an
/// `IfcShapeRepresentation`: `RepresentationType` (attribute 2) when present
/// and non-blank, else the `RepresentationIdentifier` (attribute 1).
///
/// CATIA exports write `IFCSHAPEREPRESENTATION(#ctx,'Body','',(items))` —
/// the TYPE is an empty string while the IDENTIFIER carries 'Body'. Filtering
/// on the raw type alone vetoes the whole representation and the element
/// meshes to zero triangles (issue #1661: both reported walls). A `$` (null)
/// type never reached the filter, so only the empty-string spelling was
/// affected.
pub(crate) fn effective_rep_type(shape_rep: &DecodedEntity) -> Option<&str> {
    // Some callers pass records straight from the file, so skip the owner check.
    let non_blank = |index: usize| shape_rep.string_at(index).filter(|value| !value.trim().is_empty());
    non_blank(slot::IfcRepresentation::REPRESENTATION_TYPE.index()).or_else(|| {
        let identifier = non_blank(slot::IfcRepresentation::REPRESENTATION_IDENTIFIER.index())?;
        let trimmed = identifier.trim();
        if trimmed.eq_ignore_ascii_case("Body") || trimmed.eq_ignore_ascii_case("Body-FallBack") {
            Some("Body")
        } else if trimmed.eq_ignore_ascii_case("Surface") {
            Some("Surface")
        } else {
            Some(identifier)
        }
    })
}

/// Opening Reference geometry describes an existing hole. Callers that
/// classify Reference-only openings need the identifier even when the
/// representation also declares a geometric type (#4433).
pub(crate) fn effective_element_rep_type<'a>(element: &DecodedEntity, shape_rep: &'a DecodedEntity) -> Option<&'a str> {
    if element.ifc_type.is_subtype_of(IfcType::IfcOpeningElement)
        && shape_rep
            .string_at(slot::IfcRepresentation::REPRESENTATION_IDENTIFIER.index())
            .is_some_and(|id| id.trim().eq_ignore_ascii_case("Reference"))
    {
        return Some("Reference");
    }
    effective_rep_type(shape_rep)
}
