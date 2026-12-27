// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The diagnostics a finished merge reports in [`MergedStats::warnings`],
//! split out of `mod.rs` so the emit loop stays within its size budget.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::{guid::GuidRecord, MergedStats};
#[cfg(test)]
use crate::step_ids::IdAllocator;

/// The prefix a merge warning gives `model`: `Model "<id>"`, or `Model <index>`
/// when `model.id` is empty (so an unnamed model stays distinct from `id: "0"`
/// and uses the same prefix as warnings from the mutation-log bake).
pub(crate) fn model_warning_label(model: &super::MergedModel<'_>, index: usize) -> String {
    if model.id.is_empty() {
        format!("Model {index}")
    } else {
        format!("Model \"{}\"", model.id)
    }
}

impl MergedStats {
    pub(super) fn new(models: usize) -> Self {
        Self {
            models,
            written: 0,
            federated_model_count: 0,
            unmerged_model_count: 0,
            unit_rescale_required: false,
            dropped_container_count: 0,
            warnings: Vec::new(),
        }
    }

    pub(super) fn refused(self, error: impl std::fmt::Display) -> (String, Self) {
        let mut stats = Self::new(self.models);
        stats.warnings.push(error.to_string());
        (String::new(), stats)
    }
}

/// A later model can no longer unify onto a record the schema pass will prune. A relationship is never unified, and a
/// later model's fold can still keep one omitted here, so its GlobalId stays reserved.
#[allow(clippy::too_many_arguments)]
pub(super) fn forget_omitted_guids(
    body: impl Iterator<Item = impl AsRef<str>>, schema: &str, seeds: &HashSet<u32>, omitted: &mut HashSet<u32>,
    guids: &mut HashMap<String, GuidRecord<'_>>, emitted: &mut HashSet<String>,
    parents: &mut super::single_parents::ParentClaims, kept_apart: &mut super::guid::KeptApart,
) {
    if seeds.is_empty() {
        return;
    }
    let previous_count = omitted.len();
    omitted.extend(seeds.iter().copied());
    // Model offsets are disjoint. Only remaps to earlier models can carry an
    // omission across models, so scan this model against the known ids.
    let Some(dropped) = crate::schema_unrooted_upgrade::omitted_in_body(body, omitted, schema) else { return };
    if dropped.len() > previous_count {
        parents.release_omitted(&dropped);
        kept_apart.release_omitted(&dropped);
        guids.retain(|guid, record| {
            if record.can_unify && dropped.contains(&record.final_id) {
                emitted.remove(guid);
                return false;
            }
            true
        });
    }
    *omitted = dropped;
}

pub(super) fn unmerged_tail(stats: &mut MergedStats, merged: usize, total: usize) {
    stats.unmerged_model_count = total - merged;
    stats.warnings.push(format!(
        "merged EXPRESS id space would exceed u32::MAX; stopped after {merged} model(s), {} model(s) not merged.",
        stats.unmerged_model_count
    ));
}

/// Push the merge-level warnings: federated models, unconverted units, oversized references
/// refused while resolving closures, and types kept unconverted.
pub(super) fn push_merge_warnings(
    stats: &mut MergedStats,
    units: &super::units::UnitNotes,
    refused_refs_total: usize,
    unrepresented_types_kept: BTreeSet<String>,
    schema: &str,
) {
    if stats.federated_model_count > 0 {
        stats.warnings.push(format!(
            "{} model(s) had incompatible {} units and were federated as separate IfcProject instances (relaxing IfcSingleProjectInstance).",
            stats.federated_model_count,
            units.federated.iter().map(|unit| unit.name()).collect::<Vec<_>>().join(", ")
        ));
    }

    if units.dropped_count > 0 {
        stats.warnings.push(format!(
            "{} model(s) were merged into the first model's project although these units differ: {}. The merge does not convert them, so the values are now read in the first model's units.",
            units.dropped_count,
            units.dropped.iter().map(String::as_str).collect::<Vec<_>>().join(", ")
        ));
    }

    if refused_refs_total > 0 {
        // Issue #3421/#3752: a `#<digits>` reference above `u32::MAX` is
        // refused, not wrapped onto a real entity, while resolving which
        // ids a filtered/merged model reaches. The referenced record could
        // never itself be a real entity (every id in this store is also
        // `u32`-bound), so nothing reachable was excluded — this only says
        // at least one input file contains an express id ifc-lite cannot
        // represent.
        stats.warnings.push(format!(
            "{refused_refs_total} reference(s) above the u32 express-id bound were refused (see issue #3421) while resolving model reference closures."
        ));
    }

    if !unrepresented_types_kept.is_empty() {
        // #5116: kept pass-through, not proxied or dropped -- see the fallback in
        // the emit loop (`mod.rs`). Names every affected TYPE (not every occurrence) so this stays
        // readable on a large merge with many instances of the same type.
        stats.warnings.push(format!(
            "{} entity type(s) have no representation in {schema} and are not IfcRoot subtypes, \
             so the merge kept them unconverted instead of guessing (see issue #5116): {}.",
            unrepresented_types_kept.len(),
            unrepresented_types_kept.into_iter().collect::<Vec<_>>().join(", ")
        ));
    }
}


#[derive(Default)]
pub(super) struct MergedUpgrade {
    pub(super) omitted: std::collections::HashSet<u32>,
    pub(super) varying: std::collections::HashSet<u32>,
}

impl MergedUpgrade {
    pub(super) fn note(&mut self, upgrade: Option<crate::schema_unrooted_upgrade::Upgrade>, target: &str, ty: &str, id: u32, text: &str) {
        let Some(upgrade) = upgrade else { return };
        // Only an upgrade can write a record under another omitted type than its own.
        let omitted = if upgrade.removes_obsolete() { upgrade.section_seeds(text.as_bytes()).next().is_some() } else { upgrade.omitted_type(ty) };
        if omitted {
            self.omitted.insert(id);
        } else if upgrade.removes_obsolete() && crate::schema_convert::canon(target) == "IFC4" && crate::schema_structural_varying::StructuralVarying::is_varying(ty) {
            self.varying.insert(id);
        }
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(super) fn finish_output(
    out: &mut String,
    stats: &mut MergedStats,
    schema: &str,
    slot_fill: &crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
    parents: super::single_parents::ParentClaims,
    upgrade: &MergedUpgrade,
    dropped_shapes: &HashSet<u32>,
    offset: u32,
    data: usize,
) -> std::io::Result<()> {
    let mut kept_apart = super::guid::KeptApart::default();
    finish_merged_output(out, stats, schema, slot_fill, checks, parents, &mut kept_apart, upgrade, dropped_shapes, offset, data).map(|_| ())
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(super) fn finish_merged_output(
    out: &mut String,
    stats: &mut MergedStats,
    schema: &str,
    slot_fill: &crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
    mut parents: super::single_parents::ParentClaims,
    kept_apart: &mut super::guid::KeptApart,
    upgrade: &MergedUpgrade,
    dropped_shapes: &HashSet<u32>,
    offset: u32,
    data: usize,
) -> std::io::Result<Vec<(u32, u32, u32)>> {
    // The deferred passes read a DATA section from its first byte, so each is
    // handed what follows `data`, where the header ends; the header stays as
    // written.
    if let Some((text, added)) = checks.finish_typed_properties(&out.as_bytes()[data..], || {
        // Earlier conversion output may have used IDs beyond the model offset.
        let mut max_id = offset;
        let mut scanner = ifc_lite_core::EntityScanner::new_at(out.as_bytes(), data);
        while let Some((id, _, _, _)) = scanner.next_entity() {
            max_id = max_id.max(id);
        }
        IdAllocator::after(max_id)
    }) {
        crate::step_text::put_data_section(out, data, String::from_utf8(text).expect("typed property rewrites preserve merged UTF-8 output"));
        stats.written += added;
    }
    stats.warnings.extend(slot_fill.warnings());
    stats.written = stats.written.saturating_add_signed(checks.finish_temporal_values(out, data, 0));
    stats.warnings.extend(parents.apply_folds(out, data)); // #5774 folds, after every model is written
    // One product per placement in IFC2X3 (#9209).
    stats.written = stats.written.saturating_add_signed(crate::schema_ifc2x3_placements::place_text_for_schema(schema, out, data));
    if let Some((pruned, dropped, losses)) = crate::schema_unrooted_upgrade::prune(&out[data..], &upgrade.omitted, schema) {
        parents.release_omitted(&dropped);
        kept_apart.release_omitted(&dropped);
        crate::step_text::put_data_section(out, data, pruned);
        stats.written -= losses.len();
        stats.warnings.extend(losses);
    }
    let retyped = parents.apply_retypes(out, data, &mut stats.written); // #12741, once pruning settled the later rels
    if !upgrade.varying.is_empty() {
        if let Some((converted, added)) = checks.structural.finish_varying(&out[data..], &mut checks.attribute_values_dropped, Some(&upgrade.varying), 0)? {
            crate::step_text::put_data_section(out, data, converted);
            stats.written += added.len();
        }
    }
    stats.written = stats.written.saturating_sub(super::orphan_shape::withhold_orphaned_shapes(out, data, dropped_shapes));
    stats.warnings.extend(checks.warnings());
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    Ok(retyped)
}
