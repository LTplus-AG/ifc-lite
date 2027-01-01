// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The entities [`GeoRefExtractor`] reads, found by keyword, and its read
//! without the IFC2X3 property sets.

use super::{GeoRefExtractor, GeoReference, GeoReferenceDetails};
use crate::decoder::EntityDecoder;
use crate::error::Result;
use crate::generated::IfcType;
use crate::parser::{keyword_eq, EntityScanner};

impl GeoRefExtractor {
    /// The candidate type of an entity with STEP keyword `keyword`, or `None`
    /// when the extractor does not read it. Case-insensitive, as STEP keywords
    /// are (ISO 10303-21, #4497). `IFCMAPCONVERSIONSCALED` is classified as
    /// `IfcMapConversion`: its first eight attributes have the base layout.
    #[inline]
    pub fn candidate_type(keyword: &str) -> Option<IfcType> {
        // Dispatch on length first: the geometry scan calls this for every
        // entity, and a non-candidate then costs one length match and at most
        // three case-folded comparisons.
        let candidates: &[(&str, IfcType)] = match keyword.len() {
            7 => &[("IFCSITE", IfcType::IfcSite)],
            10 => &[("IFCPROJECT", IfcType::IfcProject)],
            14 => &[("IFCPROPERTYSET", IfcType::IfcPropertySet)],
            15 => &[("IFCPROJECTEDCRS", IfcType::IfcProjectedCRS)],
            16 => &[
                ("IFCMAPCONVERSION", IfcType::IfcMapConversion),
                ("IFCGEOGRAPHICCRS", IfcType::IfcGeographicCRS),
                ("IFCWELLKNOWNTEXT", IfcType::IfcWellKnownText),
            ],
            17 => &[("IFCRIGIDOPERATION", IfcType::IfcRigidOperation)],
            22 => &[("IFCMAPCONVERSIONSCALED", IfcType::IfcMapConversion)],
            _ => return None,
        };
        candidates
            .iter()
            .find(|(candidate, _)| keyword_eq(keyword, candidate))
            .map(|(_, ifc_type)| ifc_type.clone())
    }

    /// Every entity of `content` that [`Self::candidate_type`] classifies, in
    /// file order: the `entity_types` the extract functions take.
    pub fn scan_candidates(content: &[u8]) -> Vec<(u32, IfcType)> {
        let mut out = Vec::new();
        let mut scanner = EntityScanner::new(content);
        while let Some((id, keyword, _, _)) = scanner.next_entity() {
            if let Some(ifc_type) = Self::candidate_type(keyword) {
                out.push((id, ifc_type));
            }
        }
        out
    }

    /// [`Self::extract_with_details`] without the georeference property sets
    /// (`ePSet_MapConversion`, `ePSet_ProjectedCRS` and the IFC4X3 operation
    /// sets): the answer the file's entities give, else the `IfcSite`
    /// latitude and longitude, else `None`.
    ///
    /// It never reads the `IfcPropertySet` entries of `entity_types`, so a
    /// caller may drop them first.
    pub fn extract_with_details_skipping_property_sets(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
    ) -> Result<Option<(GeoReference, GeoReferenceDetails)>> {
        Self::extract_details(decoder, entity_types, false, &|_| None)
    }
}
