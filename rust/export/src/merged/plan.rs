// SPDX-License-Identifier: MPL-2.0
//! Per-model indexing and plan helpers for the merged exporter. Ports the parts
//! of `merged-exporter.ts` that operate on one model at a time: line indexing,
//! the visibility forward-reference closure, `#`-reference rewriting, spatial
//! and spatial unification.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use crate::schema_material_referent::MaterialReferents;

use super::guid::{extract_global_id_fast, GuidRecord, KeptApart, Origin, Spans};
use super::line_edit::rewrite_refs;
use super::spatial::{
    ContainerMergeStrategy, SpatialLookup, StoreyMergeStrategy,
};
use super::MergedModel;
use crate::step_index::RecordIndex;
use crate::step_text::{refs_in_line, refs_in_line_counted};

/// Entity types forming shared infrastructure — the first instance of each is
/// unified across compatible models (later duplicates dropped + redirected).
pub const SHARED_INFRASTRUCTURE_TYPES: [&str; 3] = [
    "IFCUNITASSIGNMENT",
    "IFCGEOMETRICREPRESENTATIONCONTEXT",
    "IFCGEOMETRICREPRESENTATIONSUBCONTEXT",
];

/// The types [`ModelIndex::build`] counts or remembers: the spatial roots and
/// [`SHARED_INFRASTRUCTURE_TYPES`].
const COUNTED_TYPES: [&str; 6] = [
    "IFCPROJECT",
    "IFCSITE",
    "IFCBUILDING",
    SHARED_INFRASTRUCTURE_TYPES[0],
    SHARED_INFRASTRUCTURE_TYPES[1],
    SHARED_INFRASTRUCTURE_TYPES[2],
];

/// A single model indexed by express id, plus the derived facts the merge needs.
pub struct ModelIndex<'a> {
    content: &'a [u8],
    /// Express ids in source order, each once, at its kept (last) record.
    pub order: Vec<u32>,
    /// id → byte span of the raw entity line, shared with the model's
    /// [`Origin`] for the content keys (#12648).
    line_of: Rc<Spans>,
    /// id → STEP type token, folded to uppercase.
    pub type_of: HashMap<u32, String>,
    /// All `IFCPROJECT` ids in the model.
    pub projects: Vec<u32>,
    /// First express id per shared-infrastructure type.
    pub first_infra: HashMap<&'static str, u32>,
    /// Count of `IFCSITE` / `IFCBUILDING` (for the single-instance match rule).
    pub site_count: usize,
    pub building_count: usize,
    /// One entry per record dropped because a later record has the same id.
    pub duplicates: Vec<u32>,
}

impl<'a> ModelIndex<'a> {
    /// Index every entity line of `content` in source order, through the one
    /// record index the STEP writers use (#7683, EXPORT-MERGE-18): a repeated
    /// express id keeps its LAST record whole (text, type and place), as core
    /// resolves it, and each earlier record is listed in `duplicates`. It used
    /// to keep the last record's text under the first record's type.
    pub fn build(content: &'a [u8]) -> Self {
        // Every consumer of `type_of` reads it as uppercase; fold once here.
        // A later record overwrites an earlier one's type, the same last-wins
        // rule the spans follow. The few types counted below are collected
        // with their start so a losing record of one is not counted.
        let mut type_of: HashMap<u32, String> = HashMap::new();
        let mut counted: Vec<(u32, usize, &'static str)> = Vec::new();
        let records = RecordIndex::build(content, |id, ty, start| {
            let type_upper = ty.to_ascii_uppercase();
            if let Some(&t) = COUNTED_TYPES.iter().find(|&&t| t == type_upper) {
                counted.push((id, start, t));
            }
            type_of.insert(id, type_upper);
        });
        let (mut projects, mut first_infra, mut site_count, mut building_count) = (Vec::new(), HashMap::new(), 0, 0);
        for (id, _, t) in counted.into_iter().filter(|&(id, start, _)| records.is_kept(id, start)) {
            match t {
                "IFCPROJECT" => projects.push(id),
                "IFCSITE" => site_count += 1,
                "IFCBUILDING" => building_count += 1,
                shared => {
                    first_infra.entry(shared).or_insert(id);
                }
            }
        }
        let RecordIndex { order, spans, duplicates, .. } = records;
        ModelIndex { content, order, line_of: Rc::new(spans), type_of, projects, first_infra, site_count, building_count, duplicates }
    }

    /// The record spans, for [`Origin::share`].
    pub(super) fn spans(&self) -> &Rc<Spans> {
        &self.line_of
    }

    /// Raw bytes of the entity line for `id`.
    pub fn line_bytes(&self, id: u32) -> Option<&'a [u8]> {
        self.line_of.get(&id).map(|&(s, e)| &self.content[s..e])
    }

    /// Index the canonical material records under their exported ids (#10763, #10911).
    pub(super) fn add_materials(
        &self, materials: &mut MaterialReferents, from: &str, to: &str,
        included: &HashSet<u32>, plan: &ModelPlan, offset: u32,
    ) -> bool {
        let written = |id| included.contains(&id) && !plan.skip.contains(&id) && !plan.shared_remap.contains_key(&id);
        materials.load_model(
            self.content, crate::schema_convert::canon(from), "IFCMATERIALPROPERTIES",
            &|id, start| {
                let &(kept, _) = self.line_of.get(&id)?;
                (kept == start).then(|| (id.saturating_add(offset), written(id)))
            },
            &|bytes| rewrite_refs(bytes, offset, &|id| plan.shared_remap.get(&id).copied()),
        );
        crate::schema_convert::needs_conversion(from, to)
    }

    /// The entity line for `id` decoded lossily to a `String`.
    pub fn line_str(&self, id: u32) -> Option<String> {
        self.line_bytes(id).map(|b| String::from_utf8_lossy(b).into_owned())
    }
}

/// Resolve the visible id set for a model: `None` ⇒ every entity; otherwise the
/// forward-reference closure of `roots` (so a filtered export never dangles a
/// `#ref`), mirroring `export_step_with_stats`.
///
/// `refused`, when given, accumulates every `#<digits>` reference this walk
/// discarded for exceeding `u32::MAX` (issue #3421), so a caller can surface
/// it — see [`crate::step_text::refs_in_line_counted`]'s doc for why this
/// does not exclude anything reachable that would otherwise have been
/// included. `None` when a caller only needs the included set itself (e.g. a
/// pre-pass whose own scan of this model is not the one that gets reported).
pub fn resolve_included(
    index: &ModelIndex,
    roots: &Option<Vec<u32>>,
    mut refused: Option<&mut usize>,
) -> HashSet<u32> {
    match roots {
        None => {
            // Every line, plus `#0` and the highest id any line names: `rewrite_refs`
            // still shifts dangling `#N` by `offset`, so `place_model` must clear them
            // (as `Some(roots)` does). Also counts oversized refs (PR #3766).
            let mut keep: HashSet<u32> = index.order.iter().copied().collect();
            let (mut uncounted, mut refs, mut top, mut has_zero) = (0usize, Vec::new(), 0u32, false);
            let refused = refused.unwrap_or(&mut uncounted);
            for &id in &index.order {
                let Some(bytes) = index.line_bytes(id) else { continue };
                refs.clear();
                refs_in_line_counted(bytes, &mut refs, refused);
                for &r in &refs {
                    if r == 0 { has_zero = true; } else { top = top.max(r); }
                }
            }
            if top != 0 { keep.insert(top); }
            if has_zero { keep.insert(0); }
            keep
        }
        Some(roots) => {
            let mut keep: HashSet<u32> = HashSet::new();
            // Missing selection roots emit nothing. Only actual records and their
            // references (including dangling ones) need space in the merged output.
            let mut stack: Vec<u32> = roots.iter().copied().filter(|id| index.line_of.contains_key(id)).collect();
            let mut refs = Vec::new();
            while let Some(id) = stack.pop() {
                if !keep.insert(id) {
                    continue;
                }
                if let Some(bytes) = index.line_bytes(id) {
                    refs.clear();
                    match refused.as_deref_mut() {
                        Some(refused) => refs_in_line_counted(bytes, &mut refs, refused),
                        None => refs_in_line(bytes, &mut refs),
                    }
                    for &r in &refs {
                        if !keep.contains(&r) {
                            stack.push(r);
                        }
                    }
                }
            }
            keep
        }
    }
}

/// Placement of one model in the merged EXPRESS-id space: additive `base`
/// offset, first final id the model can occupy (`None` when empty), and
/// occupied high-water mark after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ModelPlacement { pub(super) base: u32, pub(super) first_id: Option<u32>, pub(super) next: Option<u32> }

/// Checked placement for a model after `high_water`, or `None` on `u32::MAX`
/// overflow (CR #2952). Ordinary 1-based models keep `base = prev_max`; models
/// including `#0` advance to `prev_max + 1`. Shared by emission and drop pre-pass (#3643).
pub(super) fn place_model(high_water: Option<u32>, included: &HashSet<u32>) -> Option<ModelPlacement> {
    let Some(max_local) = included.iter().copied().max() else {
        return Some(ModelPlacement { base: high_water.unwrap_or(0), first_id: None, next: high_water });
    };
    let has_zero = included.contains(&0);
    let base = match high_water {
        None => 0,
        Some(prev) if has_zero => prev.checked_add(1)?,
        Some(prev) => prev,
    };
    let next = base.checked_add(max_local)?;
    Some(ModelPlacement { base, first_id: Some(if has_zero { base } else { base + 1 }), next: Some(next) })
}

/// Match this model's `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` onto the
/// first model's (via `lookup`), recording each match in `shared_remap` (local
/// id → first-model id) and `skip` (the local line is not emitted).
#[allow(clippy::too_many_arguments)]
pub fn unify_spatial(
    lookup: &SpatialLookup,
    index: &ModelIndex,
    shared_remap: &mut HashMap<u32, u32>,
    skip: &mut HashSet<u32>,
    site_strategy: ContainerMergeStrategy,
    building_strategy: ContainerMergeStrategy,
    storey_strategy: StoreyMergeStrategy,
    elevation_factor: f64,
) {
    let mut matched_sites: HashSet<u32> = HashSet::new();
    let mut matched_buildings: HashSet<u32> = HashSet::new();
    let mut matched_storeys: HashSet<u32> = HashSet::new();
    for &id in &index.order {
        let Some(ty) = index.type_of.get(&id) else { continue };
        let Some(line) = index.line_str(id) else { continue };
        let matched = match ty.as_str() {
            "IFCSITE" => lookup
                .match_site(&line, index.site_count, &matched_sites, site_strategy)
                .inspect(|&m| {
                    matched_sites.insert(m);
                }),
            "IFCBUILDING" => lookup
                .match_building(&line, index.building_count, &matched_buildings, building_strategy)
                .inspect(|&m| {
                    matched_buildings.insert(m);
                }),
            "IFCBUILDINGSTOREY" => lookup
                .match_storey(&line, &matched_storeys, storey_strategy, elevation_factor)
                .inspect(|&m| {
                    matched_storeys.insert(m);
                }),
            _ => None,
        };
        if let Some(m) = matched {
            shared_remap.insert(id, m);
            skip.insert(id);
        }
    }
}

/// Parse a `(#a,#b,...)` list of references into ids, skipping an item that is
/// not exactly one reference. Items are core's `StepListItems`, so a comment is
/// trivia (`#5 /* c */` is `5`).
pub(super) fn parse_ref_list(arg: &str) -> Vec<u32> {
    match ifc_lite_core::StepListItems::of_list(arg.as_bytes()) {
        Some(items) => items.filter_map(ifc_lite_core::parser::parse_ref).collect(),
        None => Vec::new(),
    }
}

/// The plan state built for one model before it is emitted.
#[derive(Default)]
pub(super) struct ModelPlan {
    /// Local express id → absolute final id (redirect; no offset applied).
    pub(super) shared_remap: HashMap<u32, u32>,
    /// Local express ids whose line is not emitted (unified into the first model).
    pub(super) skip: HashSet<u32>,
    /// Local express id → its source GlobalId (rooted entities only).
    pub(super) local_guids: HashMap<u32, String>,
    /// Local express ids that repeat an earlier GlobalId with other content (#12648): re-stamped, and reported.
    pub(super) kept_apart: HashSet<u32>,
    /// Unified records whose equivalence was verified by content (#12648, #12720), eligible for type-set pruning.
    pub(super) verified_types: HashSet<u32>,
    /// Shared containers unified onto an earlier record with the same GlobalId whose own attributes differed (#12661).
    pub(super) container_diffs: Vec<(String, String)>,
}

impl ModelPlan {
    /// Final project ids governing this model after folding, filtering and renumbering.
    pub(super) fn written_projects<'a>(&'a self, projects: &'a [u32], included: &'a HashSet<u32>, offset: u32) -> impl Iterator<Item = u32> + 'a {
        projects.iter().filter_map(move |id| {
            self.shared_remap.get(id).copied().or_else(|| {
                (included.contains(id) && !self.skip.contains(id)).then(|| id.saturating_add(offset))
            })
        })
    }
}

/// Immutable-ish context threaded into [`build_plan`].
pub(super) struct PlanCtx<'a> {
    pub(super) canonical_project: Option<u32>,
    pub(super) first_infra: &'a HashMap<&'static str, u32>,
    pub(super) spatial_lookup: &'a SpatialLookup,
    pub(super) merge_sites: ContainerMergeStrategy,
    pub(super) merge_buildings: ContainerMergeStrategy,
    pub(super) merge_storeys: StoreyMergeStrategy,
    pub(super) primary_scale: f64,
    pub(super) guid_to_final: &'a HashMap<String, GuidRecord<'a>>,
    pub(super) schemas: (&'static str, &'static str),
    /// The model's source, for the content comparison (#12648).
    pub(super) origin: &'a Origin<'a>,
    /// The copies re-stamped so far, which a repeat may unify onto (#12648).
    pub(super) kept_apart: &'a KeptApart,
    /// The model's included closure ([`resolve_included`]).
    pub(super) included: &'a HashSet<u32>,
    /// Explicitly selected roots when `MergedModel::included` is `Some` (#12648).
    pub(super) selected: Option<&'a [u32]>,
}

/// Build the [`ModelPlan`] for one model: project / infrastructure / spatial
/// unification (compatible non-first models only) plus GlobalId reconciliation.
pub(super) fn build_plan(
    index: &ModelIndex,
    is_first: bool,
    compatible: bool,
    ctx: PlanCtx,
) -> ModelPlan {
    let mut plan = ModelPlan::default();

    for &id in &index.order {
        if let Some(ty) = index.type_of.get(&id) {
            if let Some(bytes) = index.line_bytes(id) {
                if let Some(guid) = extract_global_id_fast(ty, bytes) {
                    plan.local_guids.insert(id, guid);
                }
            }
        }
    }

    if !is_first && compatible {
        // Unify each later project into the first model's.
        if let Some(cp) = ctx.canonical_project {
            for &pid in &index.projects {
                plan.shared_remap.insert(pid, cp);
                plan.skip.insert(pid);
            }
        }
        // Deduplicate the first instance of each shared-infrastructure type.
        for &ty in &SHARED_INFRASTRUCTURE_TYPES {
            if let (Some(&this_id), Some(&first_id)) =
                (index.first_infra.get(ty), ctx.first_infra.get(ty))
            {
                plan.shared_remap.insert(this_id, first_id);
                plan.skip.insert(this_id);
            }
        }
        // Unify spatial containers. Aggregations they make redundant are
        // stripped at emit time, on the final line (`single_parents`, #5727).
        unify_spatial(
            ctx.spatial_lookup,
            index,
            &mut plan.shared_remap,
            &mut plan.skip,
            ctx.merge_sites,
            ctx.merge_buildings,
            ctx.merge_storeys,
            1.0,
        );
    }

    // Reconcile GlobalIds for every model — including the first, whose two rooted
    // entities can share a GlobalId (a defective source) and must not both survive.
    super::guid::reconcile_global_ids(index, compatible, &mut plan, &ctx);
    // The sets only a content-verified unified type named (#12648).
    let withheld = super::type_sets::withheld_type_sets(index, &plan.skip, &plan.verified_types, &plan.local_guids, ctx.included, ctx.selected);
    plan.skip.extend(withheld);

    plan
}

/// The GlobalId-mint salt for a model: its stable id, or its index when empty.
pub(super) fn model_salt(model: &MergedModel, index: usize) -> String {
    if model.id.is_empty() {
        index.to_string()
    } else {
        model.id.clone()
    }
}

/// The GlobalIds `(type, GlobalId)` a model writes that no earlier model did: a re-stamp
/// never mints onto one before its own record is written (#12719). A relationship is left
/// out, as the emit loop may still withhold it. TypeScript: `reservedGuids`.
pub(super) fn reserved_guids<'g>(written: impl Iterator<Item = (&'g str, &'g str)>, emitted: &HashSet<String>) -> HashSet<String> {
    written.filter(|&(ty, g)| !super::guid::is_relationship_type(ty) && !emitted.contains(g)).map(|(_, g)| g.to_owned()).collect()
}

#[cfg(test)]
#[path = "plan_tests.rs"]
mod plan_tests;
