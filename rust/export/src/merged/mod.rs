// SPDX-License-Identifier: MPL-2.0
//! **Merged** multi-model STEP exporter. A native (Rust) port of
//! `packages/export/src/merged-exporter.ts`: combine several IFC files into one
//! by offsetting each later model's express ids and rewriting every
//! `#`-reference, while unifying the shared spatial/infrastructure tree so the
//! result is one coherent model rather than N stacked copies.
//!
//! Feature parity with the JS `MergedExporter` (issue #2951):
//! - **Project / infrastructure unification** — later models' `IfcProject` and
//!   the first `IfcUnitAssignment` / representation contexts are dropped and
//!   their references redirected to the first model's (compatible models only).
//! - **Spatial unification** — `IfcSite` / `IfcBuilding` / `IfcBuildingStorey`
//!   are matched onto the first model's by name / elevation ([`spatial`]).
//! - **GlobalId reconciliation** — a rooted entity that duplicates a prior
//!   GlobalId in the same unit space is unified (refs remapped to the first
//!   instance) when it is a container or its content matches (#12648);
//!   otherwise it is re-stamped with a deterministic fresh GlobalId ([`guid`]),
//!   so a federated file never carries duplicate GlobalIds.
//! - **Visibility filtering** — a per-model `included` allowlist is honored via
//!   the forward-reference closure ([`plan::resolve_included`]).
//!
//! Genuine cross-unit rescaling (`unitReconciliation: 'normalize'`) is deferred:
//! a model whose length unit is incompatible with the first is **federated**
//! (kept as its own project, never mis-scaled) and [`MergedStats::unit_rescale_required`]
//! is set so the caller can gate that case to the JS path.

mod application;
mod empty;
mod entry_points;
pub use entry_points::{export_merged, export_merged_with_stats, try_export_merged};
mod guid;
mod header;
mod line_edit;
pub(crate) use line_edit::arg_refs;
mod plan;
mod single_parents;
mod spatial;
mod type_sets;
mod units;
mod warnings;

use std::collections::{HashMap, HashSet};

use crate::schema_detect::detect_schema;

use guid::{can_unify_by_global_id, is_rooted_entity_type, read_leading_guid, replace_global_id, GuidMinter, GuidRecord, KeptApart, Origin};
pub use guid::{deterministic_global_id, extract_global_id_fast, leading_rooted_global_id};
use line_edit::{rewrite_refs, LineDecision};
use plan::{build_plan, model_salt, ModelIndex, PlanCtx};
use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_enum::ConversionChecks;
use units::resolve_model_modes;
pub use units::UnitReconciliation;

pub use spatial::{ContainerMergeStrategy, StoreyMergeStrategy};

/// A single input model for [`export_merged_models`].
pub struct MergedModel<'a> {
    /// Raw IFC/STEP bytes.
    pub content: &'a [u8],
    /// Stable identifier, used to salt re-stamped GlobalIds so they are
    /// reproducible and do not churn when an unrelated model changes size. When
    /// empty, the model's index is used.
    pub id: String,
    /// Express ids to include (visibility). `None` ⇒ the whole model; when set,
    /// the forward-reference closure is added so every emitted `#ref` resolves.
    pub included: Option<Vec<u32>>,
}

impl<'a> MergedModel<'a> {
    /// A model that exports in full with a default (empty) id.
    pub fn new(content: &'a [u8]) -> Self {
        Self { content, id: String::new(), included: None }
    }
}

/// Options for merged export.
pub struct MergedOptions {
    /// FILE_SCHEMA label to write. `None` ⇒ the first model's schema; each model
    /// whose source schema differs is converted to it.
    pub schema: Option<String>,
    pub description: String,
    pub application: String,
    /// Cross-unit reconciliation policy (see [`UnitReconciliation`]).
    pub unit_reconciliation: UnitReconciliation,
    /// `IfcSite` matching strategy.
    pub merge_sites: ContainerMergeStrategy,
    /// `IfcBuilding` matching strategy.
    pub merge_buildings: ContainerMergeStrategy,
    /// `IfcBuildingStorey` matching strategy.
    pub merge_storeys: StoreyMergeStrategy,
    /// Drop spatial containers (`IfcSite` / `IfcBuilding` / `IfcBuildingStorey` /
    /// `IfcSpace`) that the merge leaves holding nothing — the "Merge Projects"
    /// recipe step that container matching alone does not cover (#3643).
    /// Emptiness is judged on the MERGED model, after visibility filtering and
    /// spatial unification, and an emptied container is simply never planned, so
    /// nothing is written referencing it. Off by default: output is byte-identical
    /// to a merge that never asked for it.
    pub drop_empty_containers: bool,
}

impl Default for MergedOptions {
    fn default() -> Self {
        Self {
            schema: None,
            description: "ViewDefinition [CoordinationView]".to_string(),
            application: "ifc-lite".to_string(),
            unit_reconciliation: UnitReconciliation::default(),
            merge_sites: ContainerMergeStrategy::default(),
            merge_buildings: ContainerMergeStrategy::default(),
            merge_storeys: StoreyMergeStrategy::default(),
            drop_empty_containers: false,
        }
    }
}

/// Coverage stats for a merged export.
pub struct MergedStats {
    /// Number of input models.
    pub models: usize,
    /// Entity lines written.
    pub written: usize,
    /// Models federated as their own `IfcProject` (incompatible units under
    /// `Auto` / `Normalize`).
    pub federated_model_count: usize,
    /// Models left unmerged because placing them would overflow the u32 EXPRESS-id
    /// space. Non-zero means the merge stopped early to avoid wrapping ids; the
    /// caller should route the whole set to a wider-id path if this is hit.
    pub unmerged_model_count: usize,
    /// True when a `Normalize` export encountered an incompatible-unit model
    /// that was federated rather than rescaled — the caller should route that
    /// case to the JS path if true single-project normalization is required.
    pub unit_rescale_required: bool,
    /// Spatial containers dropped for holding nothing, counted in the merged
    /// model (a container unified across three inputs counts once). Always 0
    /// unless [`MergedOptions::drop_empty_containers`] is set.
    pub dropped_container_count: usize,
    /// Human-readable notes (e.g. federation relaxing `IfcSingleProjectInstance`).
    pub warnings: Vec<String>,
}

/// Merge several parsed models into one STEP/IFC string, honoring per-model
/// visibility, spatial-merge strategies, and unit reconciliation.
/// An unrepresentable bounded property (#11117) yields empty output and a diagnostic.
pub fn export_merged_models(models: &[MergedModel], opts: &MergedOptions) -> (String, MergedStats) {
    let schema = header::output_schema(models, opts);
    let mut out = header::merged_header(opts, &schema);
    let data = out.len();
    let mut stats = MergedStats::new(models.len());
    if models.is_empty() {
        out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        return (out, stats);
    }

    // First-model facts every later model unifies against. Restrict them to the
    // first model's VISIBLE set: a redirect target that visibility excludes from
    // emission would leave later models dangling a `#ref` to a line never written
    // (Greptile P1 / CR). An excluded canonical simply isn't a target — later
    // models then keep their own project/infra/containers (less dedup, still valid).
    // Total `#<digits>` references above `u32::MAX` refused (issue #3421)
    // while resolving every model's reachable set below. Surfaced in
    // `stats.warnings` once the loop finishes — see `resolve_included`'s doc
    // for why this is a diagnostic about the source file, not a completeness
    // gap in the merge (#3752).
    let mut refused_refs_total = 0usize;
    let mut upgrade = warnings::MergedUpgrade::default();
    let mut upgrade_omissions = HashSet::new();
    // #5116: a non-rooted type with no representation in the target schema
    // (e.g. `IfcCartesianPointList3D` downgraded to IFC2X3) cannot become an
    // `IFCPROXY` either, so `convert_step_line` errs instead of guessing.
    // `export_merged_models` has no fallible signature to propagate that
    // through today, and this is common enough real-world input (any IFC4
    // model with tessellated geometry) that panicking here would abort a
    // merge that the SINGLE-model path only ever silently mis-converted —
    // a regression, not an improvement. Counted here and kept as the prior
    // (pass-through-unchanged) behavior instead; see the fallback below.
    let mut unrepresented_types_kept: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    // `None`: the emit loop below re-resolves model 0 at i == 0 and is the
    // scan that gets reported (CodeRabbit, PR #3766).
    let first = ModelIndex::build(models[0].content);
    let first_included = plan::resolve_included(&first, &models[0].included, None);
    let canonical_project = first.projects.iter().copied().find(|id| first_included.contains(id));
    let first_infra: HashMap<&'static str, u32> = first
        .first_infra
        .iter()
        .filter(|(_, id)| first_included.contains(id))
        .map(|(&ty, &id)| (ty, id))
        .collect();
    let first_order: Vec<u32> =
        first.order.iter().copied().filter(|id| first_included.contains(id)).collect();
    let spatial_lookup = spatial::SpatialLookup::build(
        &first_order,
        &|id| first.line_str(id),
        &|id| first.type_of.get(&id).cloned(),
    );
    let primary_scale = units::primary_scale(models);
    drop(first);

    // Unit verdicts for every model, resolved once: the empty-container pre-pass
    // has to know which models unify before anything is written, and the emit
    // loop below must reach the same verdict — so both read this one answer.
    let modes = resolve_model_modes(models, opts.unit_reconciliation, primary_scale);
    let origins = Origin::all(models, &modes); // #12648
    let drop_plan = empty::plan_drops(models, opts, &spatial_lookup, &modes, &origins);
    stats.dropped_container_count = drop_plan.as_ref().map_or(0, |p| p.count);

    let mut guid_to_final: HashMap<String, GuidRecord> = HashMap::new();
    let mut emitted_guids: HashSet<String> = HashSet::new();
    let mut minter = GuidMinter::new();
    let mut kept_apart = KeptApart::default(); // #12648
    let mut applications = application::WrittenApplications::new(); // UR1/UR2: one per identifier, name, version
    let mut offset: u32 = 0;
    let mut slot_fill = Ifc2x3SlotFill::new(None);
    let mut checks = ConversionChecks::new(crate::schema_material_referent::MaterialReferents::for_target(crate::schema_convert::canon(&schema)));
    checks.structural.defer_varying = crate::schema_convert::canon(&schema) == "IFC4";
    checks.merged = true;
    checks.forms.defer_temporal_values();
    checks.typed_properties.enabled = true;
    let mut parents = single_parents::ParentClaims::for_schema(&schema); // one rel per single-valued inverse (#5727, #5802, #5774, #5923)

    for (i, model) in models.iter().enumerate() {
        let is_first = i == 0;
        let index = ModelIndex::build(model.content);
        origins[i].share(&index); // content keys read members through it (#12648)
        let included = plan::resolve_included(&index, &model.included, Some(&mut refused_refs_total));
        // Placing this model would push the merged EXPRESS-id space past u32::MAX,
        // so stop here instead: the file emitted so far is valid, and the unmerged
        // tail is reported for the caller to gate. `plan::next_offset` is the single
        // home for that bound — the drop pre-pass stops at the same model.
        let Some(next) = plan::next_offset(offset, &included) else {
            warnings::unmerged_tail(&mut stats, i, models.len());
            break;
        };
        // A repeated id writes only its last record (EXPORT-MERGE-18, #7683).
        stats.warnings.extend(index.duplicates.iter().map(|&id| format!("Model {i}: {}", crate::step_index::RecordIndex::duplicate_warning(id))));

        // Unit mode. Counted here, not where the verdicts are resolved, so an
        // id-space break above still reports only the models actually merged.
        let mode = &modes[i];
        let (compatible, effective_scale) = (mode.compatible, mode.scale);
        stats.federated_model_count += usize::from(mode.federated);
        stats.unit_rescale_required |= mode.rescale_required;

        // Empty spatial containers this model must not write (#3643). The plan
        // covers only the models that will actually be emitted, so a model past
        // the id-space cut has no entry — `get` rather than index.
        let dropped_containers =
            drop_plan.as_ref().and_then(|p| p.per_model.get(i)).filter(|d| !d.is_empty());

        let salt = model_salt(model, i);
        kept_apart.begin_model(offset, &salt);
        let source_schema = detect_schema(model.content);
        let mut plan = build_plan(&index, is_first, compatible, PlanCtx {
            canonical_project,
            first_infra: &first_infra,
            spatial_lookup: &spatial_lookup,
            merge_sites: opts.merge_sites,
            merge_buildings: opts.merge_buildings,
            merge_storeys: opts.merge_storeys,
            primary_scale,
            guid_to_final: &guid_to_final,
            schemas: (crate::schema_convert::canon(&source_schema), crate::schema_convert::canon(&schema)),
            origin: &origins[i],
            kept_apart: &kept_apart,
            included: &included,
            selected: model.included.as_deref(),
        });
        application::unify_applications(&index, &included, offset, &mut plan, &mut applications);

        parents.separate_ids.extend(plan.kept_apart.iter().map(|id| id.saturating_add(offset)));
        kept_apart.note_container_diffs(&plan.container_diffs, &salt);

        // IFC2X3 `$` OwnerHistory: this model's first written one, else an earlier model's (#4686).
        if crate::schema_convert::targets_ifc2x3(&schema) {
            slot_fill.prefer(index.order.iter().copied().find(|&id| {
                index.type_of.get(&id).is_some_and(|t| t == "IFCOWNERHISTORY")
                    && included.contains(&id)
                    && !plan.skip.contains(&id)
            }).map(|id| id.saturating_add(offset)));
        }

        let converting = index.add_materials(&mut checks.materials, &source_schema, &schema, &included, &plan, offset);
        let upgrading = crate::schema_unrooted_upgrade::Upgrade::between(&source_schema, &schema);
        let preserve_latin1 = crate::schema_typed_properties::applies_to_source(model.content, &source_schema, &schema);
        let model_start = out.len();
        let mut flatten = crate::schema_style_flatten::StyleFlatten::for_export(model.content, &source_schema, &schema); // D57
        let writes = |id: &u32| included.contains(id) && !plan.skip.contains(id);
        flatten.retain_grids(|id| writes(&id));
        let mut reserved = None; // `plan::reserved_guids`, read at the first re-stamp (#12719)
        for &id in &index.order {
            if !writes(&id) {
                continue;
            }
            let Some(bytes) = index.line_bytes(id) else { continue };
            let source_text = preserve_latin1.then(|| crate::schema_typed_properties::source_text(bytes, true));
            let bytes = source_text.as_deref().map_or(bytes, str::as_bytes);
            // A dropped container is never written, and any line naming one is
            // rewritten without it (or dropped with it), so the merge emits no
            // reference to a line it did not write — no clean-up pass needed.
            let mut pruned: Option<String> = None;
            if let Some(dropped) = dropped_containers {
                if dropped.contains(&id) {
                    continue;
                }
                match line_edit::decide_line(&String::from_utf8_lossy(bytes), dropped) {
                    LineDecision::Skip => continue,
                    LineDecision::Rewrite(text) => pruned = Some(text),
                    LineDecision::Keep => {}
                }
            }
            if flatten.drops(id) {
                continue;
            }
            match flatten.bytes(&source_schema, pruned.as_deref().map_or(bytes, str::as_bytes)) {
                crate::schema_style_flatten::Flat::Drop => continue,
                crate::schema_style_flatten::Flat::Write(text) => pruned = Some(text),
                crate::schema_style_flatten::Flat::Keep => {}
            }
            let bytes: &[u8] = pruned.as_deref().map_or(bytes, str::as_bytes);
            let remapped = if offset == 0 && plan.shared_remap.is_empty() {
                String::from_utf8_lossy(bytes).into_owned()
            } else {
                rewrite_refs(bytes, offset, &|n| plan.shared_remap.get(&n).copied())
            };
            let final_text = if converting {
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
                    &remapped,
                    &source_schema,
                    &schema,
                    id.saturating_add(offset),
                    &mut slot_fill,
                    Some(&mut checks),
                ) {
                    Ok(text) => text,
                    Err(e) if e.reason.is_some() => return stats.refused(e),
                    Err(e) => {
                        unrepresented_types_kept.insert(e.entity_type);
                        remapped
                    }
                }
            } else {
                remapped
            };

            if final_text.is_empty() && checks.boundaries.left_out(id.saturating_add(offset)) { upgrade.omitted.insert(id.saturating_add(offset)); }
            let ty = index.type_of.get(&id).map_or("", String::as_str);
            let Some(mut final_text) = (!final_text.is_empty()).then_some(final_text).and_then(|t| parents.claim(ty, t, !is_first && compatible)) else { continue }; // empty: not written (#10763)

            let has_guid_slot = plan.local_guids.contains_key(&id) || (converting && is_rooted_entity_type(ty));
            if let Some(mut emitted) = has_guid_slot.then(|| read_leading_guid(&final_text)).flatten() {
                // A schema-conversion placeholder (an alignment/linear entity
                // downgraded to IFCPROXY) is minted at emit time, AFTER GlobalId
                // reconciliation, so it can still collide with a rooted GlobalId an
                // earlier model already emitted. Reconciliation never saw it —
                // re-stamp it here so the merged file keeps no duplicate GlobalIds
                // (Greptile P1 #2952).
                if emitted_guids.contains(&emitted) {
                    let reserved = reserved.get_or_insert_with(|| plan::reserved_guids(plan.local_guids.iter()
                        .filter(|(id, _)| writes(id) && !dropped_containers.is_some_and(|d| d.contains(id)))
                        .map(|(id, g)| (index.type_of.get(id).map_or("", String::as_str), g.as_str())), &emitted_guids));
                    let minted = minter.mint(&emitted, &salt, &emitted_guids, reserved);
                    if plan.kept_apart.contains(&id) { kept_apart.note(&emitted, &minted, id.saturating_add(offset)); }
                    final_text = replace_global_id(&final_text, &minted);
                    emitted = minted;
                }
                guid_to_final.insert(emitted.clone(), GuidRecord { final_id: id.saturating_add(offset), scale: effective_scale,
                    can_unify: can_unify_by_global_id(ty, converting.then_some(&final_text)), source: origins[i].record(index.line_bytes(id)) });
                emitted_guids.insert(emitted);
            }

            upgrade.note(upgrading, &schema, ty, id.saturating_add(offset), &final_text);
            out.push_str(&final_text);
            out.push('\n');
            stats.written += 1;
        }
        if i + 1 < models.len() { warnings::forget_omitted_guids(&out[model_start..], &schema, &upgrade.omitted, &mut upgrade_omissions, &mut guid_to_final, &mut emitted_guids, &mut parents, &mut kept_apart); }
        checks.forms.durations.finish_merged_model(model.content, plan.written_projects(&index.projects, &included, offset));
        offset = next;
    }
    warnings::push_merge_warnings(&mut stats, refused_refs_total, unrepresented_types_kept, &schema);
    let untyped = match warnings::finish_merged_output(&mut out, &mut stats, &schema, &slot_fill, &mut checks, parents, &mut kept_apart, &upgrade, offset, data) {
        Ok(untyped) => untyped,
        Err(error) => return stats.refused(error),
    };
    stats.warnings.extend(kept_apart.warnings(&out, &untyped)); // on the final records, as TypeScript reads them
    (out, stats)
}

#[cfg(test)]
mod tests;
