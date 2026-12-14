// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Classification association extraction.

use super::jobs::SplitDecoder;
use super::types::{ClassificationAssociation, EntityJob};
use ifc_lite_core::{slot, EntityDecoder};
use rayon::prelude::*;
use std::sync::Arc;

/// Resolve an `IfcClassificationReference` / `IfcClassification` into
/// `(identification, name, location, system_name)`. Walks `ReferencedSource`
/// up to the owning `IfcClassification` (bounded to avoid cycles).
fn resolve_classification(
    decoder: &mut EntityDecoder,
    id: u32,
) -> (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let Ok(entity) = decoder.decode_by_id(id) else {
        return (None, None, None, None);
    };

    if entity
        .ifc_type
        .as_str()
        .eq_ignore_ascii_case("IFCCLASSIFICATION")
    {
        // Directly an IfcClassification: Name is attribute 3.
        return (
            None,
            None,
            None,
            entity.get_string(slot::IfcClassification::NAME.index()).map(|s| s.to_string()),
        );
    }

    // IfcClassificationReference: Location(0), Identification(1), Name(2),
    // ReferencedSource(3).
    let location = entity.get_string(slot::IfcClassificationReference::LOCATION.index()).map(|s| s.to_string());
    let identification = entity.get_string(slot::IfcClassificationReference::IDENTIFICATION.index()).map(|s| s.to_string());
    let name = entity.get_string(slot::IfcClassificationReference::NAME.index()).map(|s| s.to_string());

    // Walk ReferencedSource up to the IfcClassification for the system name.
    let mut system_name = None;
    let mut source = entity.get_ref(slot::IfcClassificationReference::REFERENCED_SOURCE.index());
    let mut depth = 0;
    while let Some(src_id) = source {
        if depth >= 8 {
            break;
        }
        depth += 1;
        let Ok(src) = decoder.decode_by_id(src_id) else {
            break;
        };
        if src
            .ifc_type
            .as_str()
            .eq_ignore_ascii_case("IFCCLASSIFICATION")
        {
            system_name = src.get_string(slot::IfcClassification::NAME.index()).map(|s| s.to_string());
            break;
        }
        // Another IfcClassificationReference — keep walking its ReferencedSource.
        source = src.get_ref(slot::IfcClassificationReference::REFERENCED_SOURCE.index());
    }

    (identification, name, location, system_name)
}

/// Extract classification associations (`IfcRelAssociatesClassification`).
pub(super) fn extract_classifications(
    rel_jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
) -> Vec<ClassificationAssociation> {
    tracing::debug!(count = rel_jobs.len(), "Extracting classifications");

    rel_jobs
        .par_iter()
        .map_init(
            || SplitDecoder::new(content, entity_index),
            |split, job| {
                let decoder = split.next_job(job);
                let Ok(rel) = decoder.decode_at(job.start, job.end) else {
                    return Vec::new();
                };
                let related = super::related_object_ids(&rel);
                // RelatingClassification is attribute 5.
                let Some(class_id) = rel.get_ref(slot::IfcRelAssociatesClassification::RELATING_CLASSIFICATION.index()) else {
                    return Vec::new();
                };
                let (identification, name, location, system_name) =
                    resolve_classification(decoder, class_id);

                related
                    .into_iter()
                    .map(|element_id| ClassificationAssociation {
                        element_id,
                        system_name: system_name.clone(),
                        identification: identification.clone(),
                        name: name.clone(),
                        location: location.clone(),
                    })
                    .collect::<Vec<_>>()
            },
        )
        .flatten()
        .collect()
}
