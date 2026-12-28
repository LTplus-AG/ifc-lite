// SPDX-License-Identifier: MPL-2.0
//! Writing one model's planned lines: container pruning, style flattening,
//! id remapping, schema conversion, single-parent claims, and GlobalId
//! reconciliation, in that order. Moved verbatim out of `export_merged_models`.

use std::collections::HashSet;

use super::super::guid::{can_unify_by_global_id, is_rooted_entity_type, read_leading_guid, replace_global_id, GuidRecord};
use super::super::line_edit::{self, LineDecision};
use super::super::plan::{self, ModelIndex, ModelPlan};
use super::super::MergedStats;
use super::{MergeRun, MergeSetup};
use crate::schema_style_flatten::{Flat, StyleFlatten};
use crate::schema_unrepresented::UnrepresentedEntityError;
use crate::schema_unrooted_upgrade::Upgrade;

/// Whether a line of this model is written at all: it is in the visible
/// closure and the plan does not skip it.
#[derive(Clone, Copy)]
pub(super) struct Writes<'p> {
    pub(super) included: &'p HashSet<u32>,
    pub(super) plan: &'p ModelPlan,
}

impl Writes<'_> {
    pub(super) fn contains(self, id: u32) -> bool {
        self.included.contains(&id) && !self.plan.skip.contains(&id)
    }
}

/// One model's planned pass, as each of its written lines reads it.
pub(super) struct ModelPass<'p, 'c> {
    pub(super) i: usize,
    pub(super) offset: u32,
    pub(super) is_first: bool,
    pub(super) compatible: bool,
    pub(super) index: &'p ModelIndex<'c>,
    pub(super) plan: &'p ModelPlan,
    pub(super) writes: Writes<'p>,
    pub(super) dropped_containers: Option<&'p HashSet<u32>>,
    pub(super) missing: HashSet<u32>,
    pub(super) salt: &'p str,
    pub(super) source_schema: &'p str,
    pub(super) converting: bool,
    pub(super) upgrading: Option<Upgrade>,
    pub(super) preserve_latin1: bool,
    pub(super) flatten: StyleFlatten,
    pub(super) reserved: Option<HashSet<String>>,
}

impl<'r> MergeRun<'r> {
    /// Write line `id` of the model `pass` covers, unless pruning, flattening
    /// or conversion leaves nothing to write.
    pub(super) fn emit_line(
        &mut self,
        setup: &'r MergeSetup<'_, '_>,
        pass: &mut ModelPass<'_, 'r>,
        id: u32,
        out: &mut super::super::output::Body<'r>,
        stats: &mut MergedStats,
    ) -> Result<(), UnrepresentedEntityError> {
        let (schema, offset, index) = (setup.schema, pass.offset, pass.index);
        let Some(bytes) = index.line_bytes(id) else { return Ok(()) };
        let source = bytes;
        let source_text = pass.preserve_latin1.then(|| crate::schema_typed_properties::source_text(bytes, true));
        let bytes = source_text.as_deref().map_or(bytes, str::as_bytes);
        // A dropped container is never written, and any line naming one is
        // rewritten without it (or dropped with it), so the merge emits no
        // reference to a line it did not write — no clean-up pass needed.
        let mut pruned: Option<String> = None;
        if let Some(dropped) = pass.dropped_containers {
            if dropped.contains(&id) {
                return Ok(());
            }
            match line_edit::decide_line(&String::from_utf8_lossy(bytes), dropped) {
                LineDecision::Skip => return Ok(()),
                LineDecision::Rewrite(text) => pruned = Some(text),
                LineDecision::Keep => {}
            }
        }
        // A missing style target can also affect records emitted earlier.
        // Track these omissions in merged id space for the final pass (#15065).
        let ty = index.type_of.get(&id).map_or("", String::as_str);
        if !pass.missing.is_empty() && crate::step_log::STYLE_RESCUE_TYPES.contains(&ty) {
            let line = pruned.take().unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned());
            match crate::step_log::scrub_omitted(line, id, crate::schema_convert::canon(pass.source_schema), &pass.missing) {
                Ok(line) => pruned = Some(line),
                Err(warning) => {
                    self.upgrade.omitted.insert(id.saturating_add(offset));
                    stats.warnings.push(format!("{}: {warning}", self.model_labels[pass.i]));
                    return Ok(());
                }
            }
        }
        if pass.flatten.drops(id) {
            return Ok(());
        }
        match pass.flatten.bytes(pass.source_schema, pruned.as_deref().map_or(bytes, str::as_bytes)) {
            Flat::Drop => return Ok(()),
            Flat::Write(text) => pruned = Some(text),
            Flat::Keep => {}
        }
        let bytes: &[u8] = pruned.as_deref().map_or(bytes, str::as_bytes);
        let plan = pass.plan;
        let remapped = super::super::output::renumber(bytes, offset, &plan.shared_remap).into_owned();
        // IFC2X3 names one property set per relation: a relation over several is cut to the first (#14665).
        let mut cut = (pass.converting && crate::schema_convert::targets_ifc2x3(schema))
            .then(|| crate::relation_set_split::cut(&remapped))
            .flatten();
        let final_text = if pass.converting {
            // Pass the remapped id so a proxy that needs a generated GlobalId
            // has a distinct seed even when two models share the same local id.
            //
            // Falls back to the UNCONVERTED line for unknown types: the
            // merged API has no fallible signature (a separate, deliberate
            // change; the TS twin documents the same scope, #5114), and a
            // non-rooted type with no target representation is COMMON input
            // (any IFC4 model with tessellated geometry), so panicking would
            // abort a merge the single-model path only mis-converted before
            // #5116, and wasm cannot unwind. Reported in `stats.warnings`.
            match crate::schema_convert::convert_step_line(
                cut.as_ref().map_or(&remapped, |cut| &cut.line),
                pass.source_schema,
                schema,
                id.saturating_add(offset),
                &mut self.slot_fill,
                Some(&mut self.checks),
            ) {
                Ok(text) => text,
                Err(e) if e.reason.is_some() => return Err(e),
                Err(e) => {
                    self.unrepresented_types_kept.insert(e.entity_type);
                    cut = None;
                    remapped
                }
            }
        } else {
            remapped
        };

        // Empty records are withheld (#10763).
        if final_text.is_empty() {
            if self.checks.boundaries.left_out(id.saturating_add(offset)) {
                self.upgrade.omitted.insert(id.saturating_add(offset));
            }
            return Ok(());
        }
        // Multi-set relations settle with their peers in MergeRun::finish (#14665).
        let multi = cut.filter(|cut| cut.sets.len() > 1);
        let final_text = if multi.is_some() {
            final_text
        } else {
            let Some(claimed) =
                self.parents
                    .claim(ty, final_text, !pass.is_first && pass.compatible)
            else {
                return Ok(());
            };
            claimed
        };
        let final_text = self.reconcile_guid(setup, pass, id, ty, final_text);
        if let Some(cut) = multi {
            let rel = id.saturating_add(offset);
            for &set in &cut.sets {
                self.parents.split_sets.entry(set).or_insert(rel);
            }
            self.multi_sets.insert(rel, cut.sets);
        }

        self.upgrade.note(pass.upgrading, schema, ty, id.saturating_add(offset), &final_text);
        // claim can narrow a relationship, and reconcile_guid can restamp
        // a root. Plain geometry needs no second comparison or owned copy.
        let may_change = pass.converting || pruned.is_some() || source_text.is_some()
            || plan.local_guids.contains_key(&id) || !super::single_parents::rules_of(ty, crate::schema_convert::canon(schema)).is_empty();
        let changed = may_change && super::super::output::renumber(source, offset, &plan.shared_remap) != final_text;
        out.push(source, changed.then_some(final_text));
        stats.written += 1;
        Ok(())
    }

    /// Record the GlobalId `final_text` is written under, re-stamping the line
    /// when an earlier model already emitted that GlobalId.
    fn reconcile_guid(
        &mut self,
        setup: &'r MergeSetup<'_, '_>,
        pass: &mut ModelPass<'_, 'r>,
        id: u32,
        ty: &str,
        mut final_text: String,
    ) -> String {
        let offset = pass.offset;
        let has_guid_slot = pass.plan.local_guids.contains_key(&id) || (pass.converting && is_rooted_entity_type(ty));
        let Some(mut emitted) = has_guid_slot.then(|| read_leading_guid(&final_text)).flatten() else { return final_text };
        // A schema-conversion placeholder (an alignment/linear entity
        // downgraded to IFCPROXY) is minted at emit time, AFTER GlobalId
        // reconciliation, so it can still collide with a rooted GlobalId an
        // earlier model already emitted. Reconciliation never saw it —
        // re-stamp it here so the merged file keeps no duplicate GlobalIds
        // (Greptile P1 #2952).
        if self.emitted_guids.contains(&emitted) {
            let (index, plan, writes, dropped_containers) = (pass.index, pass.plan, pass.writes, pass.dropped_containers);
            let emitted_guids = &self.emitted_guids;
            let reserved = pass.reserved.get_or_insert_with(|| plan::reserved_guids(plan.local_guids.iter()
                .filter(|(id, _)| writes.contains(**id) && !dropped_containers.is_some_and(|d| d.contains(id)))
                .map(|(id, g)| (index.type_of.get(id).map_or("", String::as_str), g.as_str())), emitted_guids));
            let minted = self.minter.mint(&emitted, pass.salt, &self.emitted_guids, reserved);
            if plan.kept_apart.contains(&id) { self.kept_apart.note(&emitted, &minted, id.saturating_add(offset)); }
            final_text = replace_global_id(&final_text, &minted);
            emitted = minted;
        }
        self.guid_to_final.insert(emitted.clone(), GuidRecord { final_id: id.saturating_add(offset), unified: pass.compatible,
            can_unify: can_unify_by_global_id(ty, pass.converting.then_some(&final_text)), source: setup.origins[pass.i].record(pass.index.line_bytes(id)) });
        self.emitted_guids.insert(emitted);
        final_text
    }
}
