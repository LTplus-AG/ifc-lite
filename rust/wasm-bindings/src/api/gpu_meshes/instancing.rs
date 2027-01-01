// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #1623 Phase 3 browser don't-bake finalize.
//!
//! The batch router (armed in BATCH-LOCAL mode) materializes ONE template per
//! repeated single-solid `IfcRepresentationMap` source per batch and emits every
//! OTHER occurrence as a lightweight [`RawInstanceOccurrence`] (no per-occurrence
//! vertex bake). This module turns those raw occurrences into the two outputs the
//! partitioned batch needs:
//!
//! - [`ShardOccurrence`]s: occurrences whose (in-batch) template is shard-eligible
//!   AND whose group clears the instancing threshold. They ride the IFNS shard as
//!   pose-only instances (empty-geometry `InstanceMeshRef`s → `collate_refs`), so
//!   their vertices are never materialized — the Phase 3 CPU win.
//! - recovered flat [`MeshData`]s: every other occurrence, baked from the shared
//!   mapped-item source registry so no geometry is lost. These render flat exactly
//!   as if instancing had never fired (byte-identical world triangles to the flat
//!   baseline) — through the SAME `ifc_lite_processing::recover_occurrences_flat`
//!   the native orphan recovery uses, so the two cannot drift.
//!
//! Grouping (`group_occurrences_by_rep`) and template selection
//! (`index_templates_by_rep`, called by `batch_recovery`) are the native
//! finalize's too. What stays here is the browser's own keep-or-recover policy,
//! scoped to ONE batch: a group rides the shard only against a shard-eligible
//! template from the same batch and only when it clears the per-batch
//! threshold. The native finalize runs once over the whole model and has
//! neither gate (EDGE-WASM-18, #8341).

use super::batch_partition::is_class_toggled;
use super::global_key_plan::is_mirrored;
use ifc_lite_geometry::SharedMappedItemCache;
use ifc_lite_processing::element::StyleSource;
use ifc_lite_processing::{
    recover_occurrences_flat, MeshData, RawInstanceOccurrence,
};
use rustc_hash::FxHashMap;

/// A batch-local template's shard-relevant facts: its PRE-RTC composed world
/// transform (row-major) and whether it is shard-eligible (opaque, untextured,
/// ordinary occurrence geometry — the exact criteria the partition routes a
/// candidate to the instanced shard by). Built by the batch from each retained instanceable
/// mesh; consumed here to decide keep-as-shard vs recover-flat per rep group.
pub(super) struct TemplateInfo {
    pub eligible: bool,
    pub world_transform: [f64; 16],
    /// How many indices its mesh has.
    pub indices: usize,
}

impl TemplateInfo {
    /// Whether the transform the shard stores for a copy placed at `world` tells
    /// a reader which way round its triangles go. The engine reverses a finished
    /// copy when its placement mirrors, so the copy is the reverse of the
    /// finished template when exactly one of the two placements does. A nearly
    /// flat transform can lose that when it is rounded to `f32`.
    fn gives_triangle_order(&self, world: &[f64; 16], rtc: [f64; 3]) -> bool {
        ifc_lite_geometry::instance_rel_row_major_f32(world, &self.world_transform, rtc)
            .and_then(|rel| ifc_lite_geometry::is_mirroring_f32(&rel))
            == Some(is_mirrored(world) != is_mirrored(&self.world_transform))
    }
}

/// The copies larger than their template (#14824): joining corners may have changed the
/// template, and a larger copy changes by more.
struct LargerCopies<'a> {
    template: &'a TemplateInfo,
    scale: ifc_lite_geometry::TemplateScale,
    rep: u128,
    cache: &'a SharedMappedItemCache,
    /// Asked when the first larger copy comes.
    changed: std::cell::OnceCell<bool>,
}

impl<'a> LargerCopies<'a> {
    fn new(template: &'a TemplateInfo, rep: u128, cache: &'a SharedMappedItemCache) -> Self {
        let scale = ifc_lite_geometry::TemplateScale::new(&template.world_transform);
        Self { template, scale, rep, cache, changed: std::cell::OnceCell::new() }
    }

    fn may_exceed(&self, world: &[f64; 16]) -> bool {
        self.scale.is_smaller_than(world)
            && *self.changed.get_or_init(|| {
                let source = self.cache.lock().unwrap_or_else(|e| e.into_inner()).get(&(self.rep as u32)).cloned();
                source.is_some_and(|source| ifc_lite_processing::element::may_exceed(&source, self.template.indices))
            })
    }
}

/// One resolved don't-bake occurrence, ready to ride the IFNS shard as a pose-only
/// instance. Carries no geometry (the batch-local template supplies it) — only the
/// per-occurrence id, colour, and PRE-RTC composed world transform. The partition
/// wraps each as an empty-geometry `InstanceMeshRef` so `collate_refs` derives its
/// `rel_k` against the template, exactly as a materialized occurrence would.
pub(super) struct ShardOccurrence {
    pub entity_id: u32,
    pub color: [f32; 4],
    pub rep_identity: u128,
    /// PRE-RTC composed world transform (row-major) — `RawInstanceOccurrence::world_transform`.
    pub world_transform: [f64; 16],
    /// The `IfcRepresentationItem` this occurrence's geometry comes from (#2985);
    /// rides the IFNS shard as the v2 per-instance item id.
    pub geometry_item_id: Option<u32>,
    /// Where its colour came from (#10698), paired with it by production.
    pub style: ifc_lite_processing::element::StyleSource,
    /// Its IFC-authored finish (#5984), joined by the batch from `style` after
    /// resolution; rides the IFNS shard as the v3 per-instance finish.
    pub finish: Option<ifc_lite_processing::style::SpecularMaterial>,
}

/// Resolve the batch's collected don't-bake occurrences (#1623 Phase 3). For each
/// rep group with a SHARD-ELIGIBLE in-batch template whose total occurrence count
/// (template + placeholders) clears `min_occurrences`, the occurrences become
/// [`ShardOccurrence`]s; every other occurrence is RECOVERED FLAT (baked from the
/// shared source registry) and pushed to `recovered_flats` so nothing is lost.
/// Deterministic: groups are visited in rep-id order and the shard output is sorted.
/// Each occurrence arrives paired with its colour's [`StyleSource`] and stays
/// paired: a shard instance keeps it, and a recovered flat mesh is paired with
/// the source of the occurrence it was baked from.
pub(super) fn resolve_batch_occurrences(
    raw: Vec<(RawInstanceOccurrence, StyleSource)>,
    template_by_rep: &FxHashMap<u128, TemplateInfo>,
    mapped_item_cache: &SharedMappedItemCache,
    rtc: [f64; 3],
    min_occurrences: usize,
    recovered_flats: &mut Vec<(MeshData, StyleSource)>,
) -> Vec<ShardOccurrence> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut shard: Vec<ShardOccurrence> = Vec::new();
    for (rep, occs) in group_paired_by_rep(raw) {
        // A class-toggled occurrence (#5409) never rides the shard, whatever its
        // group's template is: the shard carries no class, so its toggle could
        // not reach it. It recovers flat, and only the rest weigh on the gate.
        let (occs, toggled): (Vec<_>, Vec<_>) =
            occs.into_iter().partition(|(occ, _)| !is_class_toggled(&occ.ifc_type));
        if !toggled.is_empty() {
            // Its `false` (source absent) is dropped for the reason given at the
            // other call below: the router registers the source before emitting any
            // placeholder, and skips the insert only for a source that meshed EMPTY,
            // which has no geometry to draw on the shard or flat either. So an
            // absent source is not a toggled occurrence this split loses.
            recover_paired_flat(rep, &toggled, mapped_item_cache, rtc, recovered_flats);
        }
        if occs.is_empty() {
            continue;
        }
        // Nor does one whose stored transform would not say which way round its
        // triangles go, or one that could be off by more than a mesh may: its own
        // bake does.
        let template = template_by_rep.get(&rep).filter(|t| t.eligible);
        let larger = template.map(|t| LargerCopies::new(t, rep, mapped_item_cache));
        let (occs, own): (Vec<_>, Vec<_>) = occs.into_iter().partition(|(occ, _)| {
            template.is_none_or(|t| t.gives_triangle_order(&occ.world_transform, rtc))
                && !larger.as_ref().is_some_and(|l| l.may_exceed(&occ.world_transform))
        });
        if !own.is_empty() {
            recover_paired_flat(rep, &own, mapped_item_cache, rtc, recovered_flats);
        }
        // Keep as shard instances only when a shard-eligible in-batch template exists
        // (batch-local mode materializes one per source, so it normally does) AND the
        // group (template + occurrences) clears the instancing gate — matching the
        // partition's `INSTANCE_MIN_OCCURRENCES` routing. Otherwise recover flat: the
        // template renders flat and these occurrences must too.
        let keep = template.is_some() && (occs.len() + 1) >= min_occurrences;
        if keep {
            for (occ, style) in occs {
                shard.push(ShardOccurrence {
                    entity_id: occ.express_id,
                    color: occ.color,
                    rep_identity: rep,
                    world_transform: occ.world_transform,
                    geometry_item_id: occ.geometry_item_id,
                    style,
                    finish: None,
                });
            }
        } else {
            // Recovery lives in `processing` so the browser and native paths cannot
            // drift (see `recover_occurrences_flat`). Its `false` — the group's
            // source missing from the registry — is dropped rather than logged
            // here: `ensure_shared_mapped_source` registers it before any
            // placeholder is emitted on this path, and the wasm build has no
            // tracing sink. The native mirror logs it.
            recover_paired_flat(rep, &occs, mapped_item_cache, rtc, recovered_flats);
        }
    }
    // Deterministic shard-instance order (occurrences arrive in job order, already
    // deterministic, but sort defensively so the wire bytes are stable run to run).
    ifc_lite_geometry::stable_sort_by(&mut shard, |a, b| (a.entity_id, a.rep_identity).cmp(&(b.entity_id, b.rep_identity)));
    shard
}

/// `group_occurrences_by_rep` over paired occurrences: the same groups, in
/// ascending `rep_identity`, each in arrival order, each occurrence with its source.
fn group_paired_by_rep(raw: Vec<(RawInstanceOccurrence, StyleSource)>) -> Vec<(u128, Vec<(RawInstanceOccurrence, StyleSource)>)> {
    let mut by_rep: FxHashMap<u128, Vec<(RawInstanceOccurrence, StyleSource)>> = FxHashMap::default();
    for paired in raw {
        by_rep.entry(paired.0.rep_identity).or_default().push(paired);
    }
    let mut groups: Vec<_> = by_rep.into_iter().collect();
    ifc_lite_geometry::stable_sort_by(&mut groups, |a, b| a.0.cmp(&b.0));
    groups
}

/// `recover_occurrences_flat` one occurrence at a time, so each recovered mesh
/// is paired with the source of the occurrence it was baked from (the shared
/// recovery skips an occurrence whose bake is empty, so its output is not one
/// for one with its input).
fn recover_paired_flat(
    rep: u128,
    occs: &[(RawInstanceOccurrence, StyleSource)],
    mapped_item_cache: &SharedMappedItemCache,
    rtc: [f64; 3],
    recovered_flats: &mut Vec<(MeshData, StyleSource)>,
) {
    let mut flats = Vec::new();
    for (occ, style) in occs {
        if !recover_occurrences_flat(rep, std::slice::from_ref(occ), mapped_item_cache, rtc, &mut flats) {
            return;
        }
        recovered_flats.extend(flats.drain(..).map(|mesh| (mesh, *style)));
    }
}

#[cfg(test)]
#[path = "instancing_tests.rs"]
mod resolve_batch_occurrences_tests;
