// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Material association extraction (`IfcRelAssociatesMaterial`): the
//! element-keyed rows, under one size budget, for the data model and for the
//! native pass's `Features::model_structure`.

use super::refused::RefusedRecords;
use super::jobs::{SplitDecoder, CACHE_JOBS};
use super::material_units::MaterialUnitContext;
use super::material_usages::UsageTerminals;
use super::materials::{resolve_material, ResolvedLayer};
use super::types::{EntityJob, MaterialAssociation};
use crate::project_units::ProjectUnitPlan;
use ifc_lite_core::EntityDecoder;
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Bytes of material rows the table may hold per input byte (floored at
/// [`MATERIAL_TABLE_MIN_BYTES`]). One `IfcRelAssociatesMaterial` emits a row
/// per related element per resolved layer, each cloning the layer's strings,
/// so the table grows as elements x layers while the input grows as elements
/// plus layers: a set listing one layer 1 000 times, related to 1 000 elements,
/// was 1 000 000 rows from 8 KB (#7675, SERVER-26). A real element costs the
/// file far more than its rows cost the table (its own record, placement and
/// geometry), so 16 bytes per input byte binds only that product. A refusal
/// fails the whole response on the routes that carry geometry and the data
/// model together; the 121-fixture corpus peaks at 1.16% of this budget, and
/// this constant is the knob if a real file ever meets it.
const MATERIAL_TABLE_BYTES_PER_INPUT_BYTE: usize = 16;
const MATERIAL_TABLE_MIN_BYTES: usize = 16 << 20;

/// What one row built from `layer` holds: the row plus its owned strings.
fn row_bytes(layer: &ResolvedLayer) -> usize {
    let text = |s: &Option<String>| s.as_ref().map_or(0, String::len);
    std::mem::size_of::<MaterialAssociation>()
        + layer.kind.len()
        + layer.material_name.len()
        + layer.profile_position.map_or(0, str::len)
        + text(&layer.profile_name)
        + text(&layer.profile_type)
        + text(&layer.set_name)
        + text(&layer.member_name)
        + text(&layer.material_category)
        + text(&layer.category)
}

/// The rows a material table may hold for a `content_len`-byte file, and the
/// refusal naming it. Charged across every association by [`association_rows`].
struct Budget {
    bytes: usize,
    used: AtomicUsize,
    content_len: usize,
}

impl Budget {
    fn new(content_len: usize) -> Self {
        let bytes = content_len.saturating_mul(MATERIAL_TABLE_BYTES_PER_INPUT_BYTE).max(MATERIAL_TABLE_MIN_BYTES);
        Self { bytes, used: AtomicUsize::new(0), content_len }
    }

    fn refusal(&self) -> String {
        format!(
            "material associations exceed {} bytes for a {}-byte file (elements x layers)",
            self.bytes, self.content_len
        )
    }
}

/// The rows of the `IfcRelAssociatesMaterial` with express id `rel_id` at
/// `start..end`, one per related element per resolved layer. `Err` once the
/// table passes `budget`; nothing past it is built.
fn association_rows(
    decoder: &mut EntityDecoder,
    usages: &UsageTerminals,
    units: &MaterialUnitContext,
    budget: &Budget,
    (rel_id, start, end): (u32, usize, usize),
) -> Result<Vec<MaterialAssociation>, String> {
    // Read at its own bytes, never through the id cache: in a file that
    // declares `rel_id` twice (#7682) this record may be the shadowed one, and
    // caching it would hide the record the index resolves the id to.
    let Ok(rel) = decoder.decode_at_uncached(start, end) else {
        return Ok(Vec::new());
    };
    let related = super::related_object_ids(&rel);
    let Some(material_id) = rel.get_ref(ifc_lite_core::slot::IfcRelAssociatesMaterial::RELATING_MATERIAL.index()) else {
        return Ok(Vec::new());
    };
    let mut resolved_by_scale: HashMap<Option<u64>, (Vec<ResolvedLayer>, usize)> = HashMap::new();
    let mut rows = Vec::new();
    for element_id in related {
        let scale = units.scale_for(element_id);
        let (layers, bytes) = resolved_by_scale.entry(scale.map(f64::to_bits)).or_insert_with(|| {
            let layers = resolve_material(decoder, usages, material_id, scale);
            let bytes = layers.iter().map(row_bytes).sum();
            (layers, bytes)
        });
        if units.has_mixed_type_scales(element_id)
            && layers.iter().any(|layer| layer.thickness.is_some())
        {
            continue;
        }
        // Charged before the rows exist, across every association.
        if budget.used.fetch_add(*bytes, Ordering::Relaxed).saturating_add(*bytes) > budget.bytes {
            return Err(budget.refusal());
        }
        rows.extend(layers.iter().map(|layer| MaterialAssociation {
            element_id,
            association_id: rel_id,
            definition_id: material_id,
            member_count: layer.member_count,
            kind: layer.kind.to_string(),
            set_name: layer.set_name.clone(),
            layer_index: layer.layer_index,
            profile_position: layer.profile_position.map(str::to_owned),
            profile_id: layer.profile_id,
            profile_name: layer.profile_name.clone(),
            profile_type: layer.profile_type.clone(),
            material_name: layer.material_name.clone(),
            material_name_present: layer.material_name_present,
            material_id: layer.material_id,
            member_name: layer.member_name.clone(),
            material_category: layer.material_category.clone(),
            fraction: layer.fraction,
            thickness: layer.thickness,
            is_ventilated: layer.is_ventilated,
            category: layer.category.clone(),
        }));
    }
    Ok(rows)
}

/// Extract material associations (`IfcRelAssociatesMaterial`). `Err` names the
/// budget the table hit; nothing past it is built.
pub(super) fn extract_materials(
    rel_jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
    units: &MaterialUnitContext,
) -> Result<Vec<MaterialAssociation>, String> {
    tracing::debug!(count = rel_jobs.len(), "Extracting materials");

    let usages = UsageTerminals::default();
    let budget = Budget::new(content.len());
    let tables: Vec<Vec<MaterialAssociation>> = rel_jobs
        .par_iter()
        .map_init(
            || SplitDecoder::new(content, entity_index).reporting_to(refused),
            |split, job| {
                let decoder = split.next_job(job);
                association_rows(decoder, &usages, units, &budget, (job.id, job.start, job.end))
            },
        )
        .collect::<Result<_, String>>()?;
    Ok(tables.into_iter().flatten().collect())
}

/// [`extract_materials`] for the native pass (`Features::model_structure`):
/// the `IfcRelAssociatesMaterial` spans its scan already stashed, resolved on
/// `decoder` (which must hold the index of the same `content_len`-byte file),
/// each element in the length unit of its own project, as the pass draws it.
/// The rows are the data model's, except for a type whose occurrences belong to
/// projects with different length units: the data model leaves it out, and here
/// it has the thickness in the unit of the project that owns the type.
pub(crate) fn extract_materials_from_spans(
    spans: &[(u32, usize, usize)],
    content_len: usize,
    decoder: &mut EntityDecoder,
    units: &ProjectUnitPlan,
) -> Result<Vec<MaterialAssociation>, String> {
    let units = MaterialUnitContext::from_plan(units);
    let usages = UsageTerminals::default();
    let budget = Budget::new(content_len);
    let mut rows = Vec::new();
    for (i, &span) in spans.iter().enumerate() {
        // Bounded as `SplitDecoder` bounds a split: the cache holds the
        // material records `resolve_material` follows, never the relationships.
        if i > 0 && i % CACHE_JOBS as usize == 0 {
            decoder.clear_entity_cache();
        }
        rows.extend(association_rows(decoder, &usages, &units, &budget, span)?);
    }
    Ok(rows)
}
