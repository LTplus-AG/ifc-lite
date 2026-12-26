// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Classification association extraction.

use super::refused::RefusedRecords;
use super::jobs::SplitDecoder;
use super::types::{ClassificationAssociation, EntityJob};
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// `(identification, name, location, system_name)` of one association target.
type Resolved = (Option<String>, Option<String>, Option<String>, Option<String>);

/// `IfcClassification.Location` (IFC4) / `Specification` (IFC4X3): slot 5 in
/// both. IFC2X3's `IfcClassification` has four attributes, so it reads `None`.
const CLASSIFICATION_LOCATION: usize = slot::IfcClassification::SPECIFICATION.index();

/// The system name each `ReferencedSource` id walks up to, shared by every
/// association one rayon split resolves: a chain is decoded once per split,
/// however many associations (or chain members) point into it. Each path
/// entry shares the terminal allocation, even for very long system names.
type SystemMemo = HashMap<u32, Option<Arc<str>>>;

/// Resolve an `IfcClassificationReference` / `IfcClassification`, mirroring
/// `decodeClassificationInfo` (`packages/parser/src/classification-resolver.ts`).
/// Any other target type is a broken association: it resolves to nothing,
/// rather than reading an unrelated entity's slots as reference fields.
fn resolve_classification(decoder: &mut EntityDecoder, memo: &mut SystemMemo, id: u32) -> Resolved {
    let Ok(entity) = decoder.decode_by_id(id) else {
        return (None, None, None, None);
    };
    let text = |index: usize| entity.get_string(index).map(str::to_string);

    match entity.ifc_type {
        // [Source, Edition, EditionDate, Name, Description, Location, ...]:
        // the system and its name are both `Name`.
        IfcType::IfcClassification => {
            let name = text(slot::IfcClassification::NAME.index());
            (None, name.clone(), text(CLASSIFICATION_LOCATION), name)
        }
        // [Location, Identification, Name, ReferencedSource, ...]
        IfcType::IfcClassificationReference => {
            let source = entity.get_ref(slot::IfcClassificationReference::REFERENCED_SOURCE.index());
            (
                text(slot::IfcClassificationReference::IDENTIFICATION.index()),
                text(slot::IfcClassificationReference::NAME.index()),
                text(slot::IfcClassificationReference::LOCATION.index()),
                source.and_then(|src| system_name(decoder, memo, src)),
            )
        }
        _ => (None, None, None, None),
    }
}

/// Walk `ReferencedSource` from `start` up to the owning `IfcClassification`
/// and return its `Name`, as `walkClassificationChain` does: no fixed hop
/// limit, a cycle or a non-reference link ends the walk with no system. Every
/// id on the path is memoised, so the walk is bounded by the distinct entities
/// a split visits, not by chain length times associations. The path is a set:
/// a linear membership scan would make one long first walk quadratic.
fn system_name(decoder: &mut EntityDecoder, memo: &mut SystemMemo, start: u32) -> Option<String> {
    let mut path = HashSet::new();
    let mut current = Some(start);
    let result = loop {
        let Some(id) = current else { break None };
        if let Some(known) = memo.get(&id) {
            break known.clone();
        }
        if !path.insert(id) {
            break None;
        }
        let Ok(src) = decoder.decode_by_id(id) else { break None };
        match src.ifc_type {
            IfcType::IfcClassification => {
                break src.get_string(slot::IfcClassification::NAME.index()).map(Arc::<str>::from)
            }
            IfcType::IfcClassificationReference => {
                current = src.get_ref(slot::IfcClassificationReference::REFERENCED_SOURCE.index());
            }
            _ => break None,
        }
    };
    for id in path {
        memo.insert(id, result.clone());
    }
    result.map(|name| name.to_string())
}

/// Extract classification associations (`IfcRelAssociatesClassification`).
pub(super) fn extract_classifications(
    rel_jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) -> Vec<ClassificationAssociation> {
    tracing::debug!(count = rel_jobs.len(), "Extracting classifications");

    rel_jobs
        .par_iter()
        .map_init(
            || (SplitDecoder::new(content, entity_index).reporting_to(refused), SystemMemo::new()),
            |(split, memo), job| {
                let decoder = split.next_job(job);
                let Ok(rel) = decoder.decode_at(job.start, job.end) else {
                    return Vec::new();
                };
                let related = super::related_object_ids(&rel);
                // RelatingClassification is attribute 5.
                let Some(class_id) = rel.get_ref(slot::IfcRelAssociatesClassification::RELATING_CLASSIFICATION.index()) else {
                    return Vec::new();
                };
                // The memo is keyed by `decode_by_id` results, which resolve
                // every id to its canonical (last) record on any decoder
                // (#13980), so a job at a shadowed span shares it safely.
                let (identification, name, location, system_name) =
                    resolve_classification(decoder, memo, class_id);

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

#[cfg(test)]
#[path = "classifications_tests.rs"]
mod tests;
