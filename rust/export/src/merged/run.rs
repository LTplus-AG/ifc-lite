// SPDX-License-Identifier: MPL-2.0
//! One merged export, split into what every model's pass reads
//! ([`MergeSetup`]) and the state that runs from one model to the next
//! ([`MergeRun`]). Moved out of `export_merged_models` so that function reads
//! as setup, one pass per model, and the finish. Every step keeps its order, so
//! the bytes written are unchanged.

mod line;

use std::collections::{BTreeSet, HashMap, HashSet};

use super::guid::{GuidMinter, GuidRecord, KeptApart, Origin};
use super::plan::{build_plan, model_salt, ModelIndex, PlanCtx};
use super::spatial::SpatialLookup;
use super::units::{resolve_model_modes, ModelUnitMode, UnitNotes};
use super::{application, empty, first_model, orphan_shape, plan, single_parents, units, warnings};
use super::{MergedModel, MergedOptions, MergedStats, UnitReconciliation};
use crate::schema_detect::detect_schema;
use crate::schema_enum::ConversionChecks;
use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_unrepresented::UnrepresentedEntityError;
use line::{ModelPass, Writes};

/// What every model's pass reads and none writes: the inputs, the first
/// model's facts, the unit verdicts, each model's source origin, and the
/// empty-container plan.
pub(super) struct MergeSetup<'s, 'a> {
    models: &'s [MergedModel<'a>],
    opts: &'s MergedOptions,
    /// The FILE_SCHEMA label written; every model converts to it.
    schema: &'s str,
    canonical_project: Option<u32>,
    first_infra: HashMap<&'static str, u32>,
    spatial_lookup: SpatialLookup,
    modes: Vec<ModelUnitMode>,
    origins: Vec<Origin<'a>>,
    pub(super) drop_plan: Option<empty::DropPlan>,
}

impl<'s, 'a> MergeSetup<'s, 'a> {
    /// `models` must not be empty: the first one anchors the merge.
    pub(super) fn new(models: &'s [MergedModel<'a>], opts: &'s MergedOptions, schema: &'s str) -> Self {
        let primary_scale = units::primary_scale(models);
        let first_model::FirstModelFacts { canonical_project, first_infra, spatial_lookup } =
            first_model::FirstModelFacts::build(&models[0], primary_scale, opts.unit_reconciliation);

        // Unit verdicts for every model, resolved once: the empty-container pre-pass
        // has to know which models unify before anything is written, and the emit
        // loop must reach the same verdict — so both read this one answer.
        let modes = resolve_model_modes(models, opts.unit_reconciliation, primary_scale);
        let origins = Origin::all(models, &modes, crate::schema_convert::canon(schema), opts.unit_reconciliation == UnitReconciliation::Normalize); // #12648, #12720
        let drop_plan = empty::plan_drops_for_schema(models, opts, schema, &spatial_lookup, &modes, &origins);
        Self { models, opts, schema, canonical_project, first_infra, spatial_lookup, modes, origins, drop_plan }
    }
}

/// The state that runs from one model to the next: the id offset, the
/// GlobalIds written so far, and the conversion and finishing bookkeeping.
pub(super) struct MergeRun<'r> {
    /// Total `#<digits>` references above `u32::MAX` refused (issue #3421)
    /// while resolving every model's reachable set. Surfaced in
    /// `stats.warnings` once the loop finishes — see `resolve_included`'s doc
    /// for why this is a diagnostic about the source file, not a completeness
    /// gap in the merge (#3752).
    refused_refs_total: usize,
    /// The units the merge warns about.
    unit_notes: UnitNotes,
    upgrade: warnings::MergedUpgrade,
    upgrade_omissions: HashSet<u32>,
    /// #5116: a non-rooted type with no representation in the target schema
    /// (e.g. `IfcCartesianPointList3D` downgraded to IFC2X3) cannot become an
    /// `IFCPROXY` either, so `convert_step_line` errs instead of guessing.
    /// `export_merged_models` has no fallible signature to propagate that
    /// through today, and this is common enough real-world input (any IFC4
    /// model with tessellated geometry) that panicking here would abort a
    /// merge that the SINGLE-model path only ever silently mis-converted —
    /// a regression, not an improvement. Counted here and kept as the prior
    /// (pass-through-unchanged) behavior instead; see the fallback in
    /// `MergeRun::emit_line`.
    unrepresented_types_kept: BTreeSet<String>,
    guid_to_final: HashMap<String, GuidRecord<'r>>,
    emitted_guids: HashSet<String>,
    minter: GuidMinter,
    kept_apart: KeptApart, // #12648
    applications: application::WrittenApplications, // UR1/UR2: one per identifier, name, version
    dropped_shapes: HashSet<u32>, // #12738
    moved_storeys: Vec<String>,
    /// Highest final EXPRESS id occupied so far (0 before any model claims an id).
    offset: u32,
    /// True once any model claimed an id (distinguishing `#0` from empty).
    placed_any: bool,
    /// What was added to the ids of each model written, in their order (#14870).
    pub(super) offsets: Vec<u32>,
    /// Model warning labels (`Model "<id>"`) for each model written, in their order (#15066).
    model_labels: Vec<String>,
    slot_fill: Ifc2x3SlotFill,
    checks: ConversionChecks,
    parents: single_parents::ParentClaims, // one rel per single-valued inverse (#5727, #5802, #5774, #5923)
    /// Multi-set `IfcRelDefinesByProperties` final ids -> all sets named in source order, for IFC2X3 settlement (#14665).
    multi_sets: HashMap<u32, Vec<u32>>,
}

impl<'r> MergeRun<'r> {
    pub(super) fn new(schema: &str) -> Self {
        let target = crate::schema_convert::canon(schema);
        let mut checks = ConversionChecks::new(crate::schema_material_referent::MaterialReferents::for_target(target));
        checks.structural.defer_varying = target == "IFC4";
        checks.merged = true;
        checks.forms.defer_temporal_values();
        checks.typed_properties.enabled = true;
        Self {
            refused_refs_total: 0,
            unit_notes: UnitNotes::default(),
            upgrade: warnings::MergedUpgrade::default(),
            upgrade_omissions: HashSet::new(),
            unrepresented_types_kept: BTreeSet::new(),
            guid_to_final: HashMap::new(),
            emitted_guids: HashSet::new(),
            minter: GuidMinter::new(),
            kept_apart: KeptApart::default(),
            applications: application::WrittenApplications::new(),
            dropped_shapes: HashSet::new(),
            moved_storeys: Vec::new(),
            offset: 0,
            placed_any: false,
            offsets: Vec::new(),
            model_labels: Vec::new(),
            slot_fill: Ifc2x3SlotFill::new(None),
            checks,
            parents: single_parents::ParentClaims::for_schema(schema),
            multi_sets: HashMap::new(),
        }
    }

    /// Plan model `i` and write its lines. `Ok(false)` stops the merge before
    /// this model; an `Err` is a refusal the whole export reports.
    pub(super) fn merge_model(
        &mut self,
        setup: &'r MergeSetup<'_, '_>,
        i: usize,
        out: &mut super::output::Body<'r>,
        stats: &mut MergedStats,
    ) -> Result<bool, UnrepresentedEntityError> {
        let (models, schema, opts) = (setup.models, setup.schema, setup.opts);
        let model = &models[i];
        let is_first = i == 0;
        let index = ModelIndex::build(model.content);
        setup.origins[i].share(&index); // content keys read members through it (#12648)
        let included = plan::resolve_included(&index, &model.included, Some(&mut self.refused_refs_total));
        // Placing this model would push the merged EXPRESS-id space past u32::MAX,
        // so stop here instead: the file emitted so far is valid, and the unmerged
        // tail is reported for the caller to gate. `plan::place_model` is the single
        // home for that bound — the drop pre-pass stops at the same model.
        let high_water = self.placed_any.then_some(self.offset);
        let Some(placement) = plan::place_model(high_water, &included) else {
            warnings::unmerged_tail(stats, i, models.len());
            return Ok(false);
        };
        let offset = placement.base;
        // A repeated id writes only its last record (EXPORT-MERGE-18, #7683).
        stats.warnings.extend(index.duplicates.iter().map(|&id| format!("Model {i}: {}", crate::step_index::RecordIndex::duplicate_warning(id))));

        // Unit mode. Counted here, not where the verdicts are resolved, so an
        // id-space break above still reports only the models actually merged.
        let mode = &setup.modes[i];
        let compatible = mode.compatible;
        stats.federated_model_count += usize::from(mode.federated);
        self.unit_notes.note(mode);
        stats.unit_rescale_required |= mode.rescale_required;

        // Empty spatial containers this model must not write (#3643). The plan
        // covers only the models that will actually be emitted, so a model past
        // the id-space cut has no entry — `get` rather than index.
        let dropped_containers =
            setup.drop_plan.as_ref().and_then(|p| p.per_model.get(i)).filter(|d| !d.is_empty());

        let salt = model_salt(model, i);
        if let Some(first_id) = placement.first_id {
            self.kept_apart.begin_model(first_id, &salt);
        }
        let source_schema = detect_schema(model.content);
        let mut plan = build_plan(&index, is_first, compatible, PlanCtx {
            canonical_project: setup.canonical_project,
            first_infra: &setup.first_infra,
            spatial_lookup: &setup.spatial_lookup,
            merge_sites: opts.merge_sites,
            merge_buildings: opts.merge_buildings,
            merge_storeys: opts.merge_storeys,
            guid_to_final: &self.guid_to_final,
            schemas: (crate::schema_convert::canon(&source_schema), crate::schema_convert::canon(schema)),
            origin: &setup.origins[i],
            kept_apart: &self.kept_apart,
            included: &included,
            selected: model.included.as_deref(),
        });
        self.moved_storeys.append(&mut plan.moved_storeys);
        application::unify_applications(&index, &included, offset, &mut plan, &mut self.applications);

        self.parents.separate_ids.extend(plan.kept_apart.iter().map(|id| id.saturating_add(offset)));
        if !is_first { orphan_shape::collect_dropped_roots(&index, &plan, &included, offset, &mut self.dropped_shapes); }
        self.kept_apart.note_container_diffs(&plan.container_diffs, &salt);

        // IFC2X3 `$` OwnerHistory: this model's first written one, else an earlier model's (#4686).
        if crate::schema_convert::targets_ifc2x3(schema) {
            self.slot_fill.prefer(index.order.iter().copied().find(|&id| {
                index.type_of.get(&id).is_some_and(|t| t == "IFCOWNERHISTORY")
                    && included.contains(&id)
                    && !plan.skip.contains(&id)
            }).map(|id| id.saturating_add(offset)));
        }

        let converting = index.add_materials(&mut self.checks.materials, &source_schema, schema, &included, &plan, offset);
        out.begin(offset);
        self.offsets.push(offset);
        self.model_labels.push(warnings::model_warning_label(model, i));
        let writes = Writes { included: &included, plan: &plan };
        let mut pass = ModelPass {
            i,
            offset,
            is_first,
            compatible,
            index: &index,
            plan: &plan,
            writes,
            dropped_containers,
            // A selection reserves missing ids for renumbering too. Only the
            // selected closure enumerates every such reference (#15065).
            missing: if model.included.is_some() {
                included.iter().copied().filter(|id| !index.type_of.contains_key(id)).collect()
            } else {
                HashSet::new()
            },
            salt: &salt,
            source_schema: &source_schema,
            converting,
            upgrading: crate::schema_unrooted_upgrade::Upgrade::merging(&source_schema, schema),
            preserve_latin1: crate::schema_typed_properties::applies_to_source(model.content, &source_schema, schema),
            flatten: crate::schema_style_flatten::StyleFlatten::for_export(model.content, &source_schema, schema), // D57
            reserved: None, // `plan::reserved_guids`, read at the first re-stamp (#12719)
        };
        pass.flatten.retain_grids(|id| writes.contains(id));
        for &id in &index.order {
            if writes.contains(id) {
                self.emit_line(setup, &mut pass, id, out, stats)?;
            }
        }
        self.checks.forms.durations.finish_merged_model(model.content, plan.written_projects(&index.projects, &included, offset));
        out.end(plan.shared_remap);
        if i + 1 < models.len() && !self.upgrade.omitted.is_empty() { warnings::forget_omitted_guids(out.last_model(), schema, &self.upgrade.omitted, &mut self.upgrade_omissions, &mut self.guid_to_final, &mut self.emitted_guids, &mut self.parents, &mut self.kept_apart); }
        self.offset = placement.next.unwrap_or(0);
        self.placed_any = placement.next.is_some();
        Ok(true)
    }

    /// Settle IFC2X3 multi-set `IfcRelDefinesByProperties` records together with
    /// any relations sharing their sets, after folds and omissions (#14665).
    fn settle_split_relations(
        multi_sets: &mut HashMap<u32, Vec<u32>>,
        offset: u32,
        body: &mut super::output::Body<'_>,
        stats: &mut MergedStats,
    ) {
        use crate::relation_set_split::{
            apply_settled, set_name_from_line, settle, RelationRecord, DEFINITION, RELATION,
        };
        use crate::step_log::read_slots;
        use crate::step_reference_list::slot_references;
        use crate::step_text::data_scanner;

        if multi_sets.is_empty() {
            return;
        }
        let mut max_id = offset;
        let mut positions: Vec<(usize, usize)> = Vec::new();
        let mut records: Vec<RelationRecord> = Vec::new();
        let mut blocked_sets: HashSet<u32> = HashSet::new();
        let mut set_names: HashMap<u32, String> = HashMap::new();
        for (pos, line) in body.rows() {
            let mut scanner = data_scanner(line.as_bytes());
            while let Some((id, ty, start, end)) = scanner.next_entity() {
                max_id = max_id.max(id);
                let slice = &line[start..end];
                if ty.eq_ignore_ascii_case(RELATION) {
                    positions.push(pos);
                    let multi = multi_sets.remove(&id);
                    records.push(RelationRecord {
                        id,
                        line: slice.to_owned(),
                        multi_sets: multi,
                    });
                } else if ty.eq_ignore_ascii_case("IFCRELOVERRIDESPROPERTIES") {
                    if let Some((_, slots)) = read_slots(slice) {
                        if let Some(def) = slots.get(DEFINITION) {
                            blocked_sets.extend(slot_references(def));
                        }
                    }
                } else if ty.eq_ignore_ascii_case("IFCPROPERTYSET")
                    || ty.eq_ignore_ascii_case("IFCELEMENTQUANTITY")
                {
                    if let Some(name) = set_name_from_line(slice) {
                        set_names.insert(id, name);
                    }
                }
            }
        }
        let mut ids = crate::step_ids::IdAllocator::after(max_id);
        let plan = settle(
            &records,
            &blocked_sets,
            false,
            |set| set_names.get(&set).cloned(),
            || {
                body.lines()
                    .filter_map(|line| super::guid::leading_rooted_global_id(line.as_bytes()))
                    .collect()
            },
            &mut ids,
        );
        let mut by_model: HashMap<usize, HashMap<usize, Vec<String>>> = HashMap::new();
        for (pos, rec) in positions.into_iter().zip(&records) {
            if plan.drop.contains(&rec.id) {
                by_model.entry(pos.0).or_default().insert(pos.1, Vec::new());
                stats.written = stats.written.saturating_sub(1);
            } else if let Some(settled) = plan.keep.get(&rec.id) {
                let own = apply_settled(&rec.line, settled).unwrap_or_else(|| rec.line.clone());
                let added_count = settled.added.len();
                let mut lines = Vec::with_capacity(1 + added_count);
                lines.push(own);
                for (_, part) in &settled.added {
                    lines.push(part.clone());
                }
                by_model.entry(pos.0).or_default().insert(pos.1, lines);
                stats.written += added_count;
            }
        }
        if !by_model.is_empty() {
            body.apply_row_replacements(by_model);
        }
        stats.warnings.extend(plan.warnings);
    }

    /// Push the merge warnings and run the deferred passes over the whole
    /// output, once every model is written.
    pub(super) fn finish(
        mut self, schema: &str, header: String, mut stats: MergedStats,
        mut body: super::output::Body<'_>, out: super::output::Destination<'_>,
    ) -> std::io::Result<MergedStats> {
        stats.warnings.extend(super::storey_match::moved_storeys_warning(&self.moved_storeys));
        warnings::push_merge_warnings(&mut stats, &self.unit_notes, self.refused_refs_total, self.unrepresented_types_kept, schema);
        // The origin index and GUID comparisons are finished. Release them
        // before allocating the ownership graph or the conversion buffer.
        drop(self.guid_to_final);
        drop(self.emitted_guids);
        body.typed(&mut self.checks, self.offset, &mut stats);
        stats.warnings.extend(self.slot_fill.warnings());
        body.temporal(&mut self.checks, &mut stats);
        // Folding can save a relationship from omission. Split multi-set IFC2X3
        // relations right after folds so omission pruning sees each set's own
        // relation and never drops a surviving sibling set or leaves a dangling ref (#14665).
        body.relationships(&self.parents, |text| stats.warnings.extend(self.parents.apply_folds(text, 0)));
        Self::settle_split_relations(&mut self.multi_sets, self.offset, &mut body, &mut stats);
        if crate::schema_convert::targets_ifc2x3(schema) {
            body.placements(&mut stats);
        }
        if let Some(dropped) = body.omissions(schema, &self.upgrade.omitted, &self.model_labels, &mut stats) {
            self.parents.release_omitted(&dropped);
            self.kept_apart.release_omitted(&dropped);
        }
        let retyped = body.relationships(&self.parents, |text| self.parents.apply_retypes(text, 0, &mut stats.written));
        body.varying(&mut self.checks, &self.upgrade.varying, &mut stats)?;
        stats.written = stats.written.saturating_sub(orphan_shape::prune_body(&mut body, &self.dropped_shapes));
        stats.warnings.extend(self.checks.warnings());
        stats.warnings.extend(self.kept_apart.warnings(body.lines(), &retyped));
        out.publish(header, &body)?;
        Ok(stats)
    }
}

#[cfg(test)]
#[path = "repair_tests.rs"]
mod repair_tests;
