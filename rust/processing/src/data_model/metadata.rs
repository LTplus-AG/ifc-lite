// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Entity metadata extraction.

use super::refused::RefusedRecords;
use super::slots::RootSlots;
use super::jobs::SplitDecoder;
use super::spatial::is_spatial_type;
use super::types::{EntityJob, EntityMetadata};
use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};
use ifc_lite_core::{slot, DecodedEntity, StepListItems};
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Non-empty string attribute at a registry index (`None` = not declared).
fn string_at(entity: &DecodedEntity, idx: Option<usize>) -> Option<String> {
    entity
        .get_string(idx?)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// PredefinedType enum token at a registry index. STEP enums decode to
/// `AttributeValue::Enum` with the dots already stripped (`.SOLIDWALL.` →
/// `SOLIDWALL`), matching the WASM `extractAllEntityAttributes` display value —
/// read via `as_enum()`, never `get_string()`.
fn enum_at(entity: &DecodedEntity, idx: Option<usize>) -> Option<String> {
    entity
        .get(idx?)
        .and_then(|v| v.as_enum())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// How much of a refused container's record is read. An `IfcLabel` holds 255
/// characters, about 2 KiB when every one is written as an escape.
pub(super) const CONTAINER_HEAD_BYTES: usize = 4096;

/// The row of a spatial container whose record is refused as too large (#14718).
/// Without a row, the valid storeys and elements under it would drop out of the
/// hierarchy; `packages/parser` keeps it for the same reason. It holds the
/// GlobalId and Name (attributes 0 and 2 of every `IfcRoot`) and nothing else.
/// An item cut off by the read limit is not one [`StepListItems`] yields, so a
/// value is either whole or left out.
fn refused_container_row(job: &EntityJob, record: &[u8]) -> EntityMetadata {
    let head = &record[..record.len().min(CONTAINER_HEAD_BYTES)];
    let attributes: Vec<&[u8]> = StepListItems::of_record(head).into_iter().flatten().take(3).collect();
    let text = |slot: usize| {
        let literal = *attributes.get(slot)?;
        // One literal and nothing after it.
        (literal.first() == Some(&b'\'') && step_string_literal_end(literal, 0)? == literal.len()).then_some(())?;
        decode_step_literal(literal).filter(|text| !text.is_empty()).map(|text| text.into_owned())
    };
    EntityMetadata {
        entity_id: job.id,
        type_name: job.type_name.to_string(),
        global_id: text(0),
        name: text(2),
        description: None,
        object_type: None,
        tag: None,
        predefined_type: None,
        // Not read, and a refused record is never meshed.
        has_geometry: false,
    }
}

/// Extract entity metadata for all entities.
pub(super) fn extract_entity_metadata(
    jobs: &[EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) -> Vec<EntityMetadata> {
    // Types are few (hundreds) and rows are many (millions): the registry
    // lookup runs once per type per rayon split.
    jobs.par_iter()
        .map_init(
            || (SplitDecoder::new(content, entity_index).reporting_to(refused), FxHashMap::<&str, (RootSlots, bool, bool)>::default()),
            |(decoders, memo), job| {
                let entity = match decoders.next_job(job).decode_at(job.start, job.end) {
                    Ok(entity) => entity,
                    Err(error) if error.refused_record().is_some() && is_spatial_type(job.type_name) => {
                        refused.keeps_row(job.start);
                        return Some(refused_container_row(job, &content[job.start..job.end]));
                    }
                    Err(_) => return None,
                };

                // Root attributes at the SAME schema-registry positions the WASM
                // path resolves them (issue #1765) — see slots.rs (IFC4 positions
                // for every file, D43).
                // GlobalId/Name are NOT fixed at 0/2 for every entity: that only
                // holds for `IfcRoot` subtypes. `IfcClassification`, for example,
                // has no GlobalId at all and its Name sits at index 3, not 2
                // (issue #3949).
                let (idx, container, class_has_geometry) = *memo.entry(job.type_name).or_insert_with(|| {
                    let slots = RootSlots::for_type(job.type_name).unwrap_or(RootSlots::UNKNOWN_TYPE_FALLBACK);
                    // The project is a context, not a product: it has no Representation.
                    let container = is_spatial_type(job.type_name) && !job.type_name.eq_ignore_ascii_case("IFCPROJECT");
                    (slots, container, ifc_lite_core::has_geometry_by_name(job.type_name))
                });
                // A container has geometry only with a Representation of its own,
                // as in packages/parser: its class alone says nothing (#14614).
                let has_geometry = match entity.attr(slot::IfcProduct::REPRESENTATION) {
                    representation if container => representation.is_some_and(|value| !value.is_null()),
                    _ => class_has_geometry,
                };
                let global_id = string_at(&entity, idx.global_id);
                let name = string_at(&entity, idx.name);
                let description = string_at(&entity, idx.description);
                let object_type = string_at(&entity, idx.object_type);
                let tag = string_at(&entity, idx.tag);
                let predefined_type = enum_at(&entity, idx.predefined_type);

                Some(EntityMetadata {
                    entity_id: job.id,
                    type_name: job.type_name.to_string(),
                    global_id,
                    name,
                    description,
                    object_type,
                    tag,
                    predefined_type,
                    has_geometry,
                })
            },
        )
        .flatten()
        .collect()
}
