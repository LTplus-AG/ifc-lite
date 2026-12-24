// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Document association extraction.

use super::refused::RefusedRecords;
use super::jobs::SplitDecoder;
use super::types::{DocumentAssociation, EntityJob};
use ifc_lite_core::{slot, EntityDecoder, IfcType, SchemaVersion};
use rayon::prelude::*;
use std::sync::Arc;

/// `IfcDocumentInformation.Location` (IFC4+ attr 3; in IFC2X3 attr 3 is
/// `DocumentReferences`, a ref list, so `get_string` returns `None`).
const DOCUMENT_INFO_LOCATION: usize = match slot::IfcDocumentInformation::LOCATION.at(SchemaVersion::Ifc4) {
    Some(s) => s.index(),
    None => panic!("IfcDocumentInformation.Location exists in IFC4"),
};

/// `(identification, name, location, description)` of one association target.
type Resolved = (Option<String>, Option<String>, Option<String>, Option<String>);

/// Resolve an `IfcDocumentReference` / `IfcDocumentInformation`, mirroring
/// `documentRecord` (`packages/parser/src/document-resolver.ts`). Any other
/// target type is a broken association and resolves to nothing, rather than
/// reading an unrelated entity's slots as reference fields.
fn resolve_document(decoder: &mut EntityDecoder, id: u32, ifc2x3: bool) -> Resolved {
    let Ok(entity) = decoder.decode_by_id(id) else {
        return (None, None, None, None);
    };
    let text = |index: usize| entity.get_string(index).map(str::to_string);

    match entity.ifc_type {
        // Identification(0), Name(1), Description(2), Location(3).
        IfcType::IfcDocumentInformation => {
            return (
                text(slot::IfcDocumentInformation::IDENTIFICATION.index()),
                text(slot::IfcDocumentInformation::NAME.index()),
                text(DOCUMENT_INFO_LOCATION),
                text(slot::IfcDocumentInformation::DESCRIPTION.index()),
            );
        }
        IfcType::IfcDocumentReference => {}
        _ => return (None, None, None, None),
    }

    // IfcDocumentReference: Location(0), Identification(1), Name(2), then in
    // IFC4+ only Description(3), ReferencedDocument(4). IFC2X3 declares the
    // first three alone, so slots 3-4 are not read there.
    let mut location = text(slot::IfcDocumentReference::LOCATION.index());
    let mut identification = text(slot::IfcDocumentReference::IDENTIFICATION.index());
    let mut name = text(slot::IfcDocumentReference::NAME.index());
    if ifc2x3 {
        return (identification, name, location, None);
    }
    let mut description = text(slot::IfcDocumentReference::DESCRIPTION.index());

    // Backfill missing fields from the referenced IfcDocumentInformation.
    if let Some(info_id) = entity.get_ref(slot::IfcDocumentReference::REFERENCED_DOCUMENT.index()) {
        if let Ok(info) = decoder.decode_by_id(info_id) {
            if info.ifc_type == IfcType::IfcDocumentInformation {
                let info_text = |index: usize| info.get_string(index).map(str::to_string);
                identification = identification.or_else(|| info_text(slot::IfcDocumentInformation::IDENTIFICATION.index()));
                name = name.or_else(|| info_text(slot::IfcDocumentInformation::NAME.index()));
                description = description.or_else(|| info_text(slot::IfcDocumentInformation::DESCRIPTION.index()));
                location = location.or_else(|| info_text(DOCUMENT_INFO_LOCATION));
            }
        }
    }

    (identification, name, location, description)
}

/// Extract document associations (`IfcRelAssociatesDocument`).
pub(super) fn extract_documents(
    rel_jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) -> Vec<DocumentAssociation> {
    tracing::debug!(count = rel_jobs.len(), "Extracting documents");
    let ifc2x3 = ifc_lite_core::parser::header::first_declared_schema(content, SchemaVersion::from_file_schema)
        == Some(SchemaVersion::Ifc2x3);

    rel_jobs
        .par_iter()
        .map_init(
            || SplitDecoder::new(content, entity_index).reporting_to(refused),
            |split, job| {
                let decoder = split.next_job(job);
                let Ok(rel) = decoder.decode_at(job.start, job.end) else {
                    return Vec::new();
                };
                let related = super::related_object_ids(&rel);
                // RelatingDocument is attribute 5.
                let Some(doc_id) = rel.get_ref(slot::IfcRelAssociatesDocument::RELATING_DOCUMENT.index()) else {
                    return Vec::new();
                };
                let (identification, name, location, description) =
                    resolve_document(decoder, doc_id, ifc2x3);

                related
                    .into_iter()
                    .map(|element_id| DocumentAssociation {
                        element_id,
                        identification: identification.clone(),
                        name: name.clone(),
                        location: location.clone(),
                        description: description.clone(),
                    })
                    .collect::<Vec<_>>()
            },
        )
        .flatten()
        .collect()
}
