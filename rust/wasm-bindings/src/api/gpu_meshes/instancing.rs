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
        // triangles go: its own bake does.
        let template = template_by_rep.get(&rep).filter(|t| t.eligible);
        let (occs, unclear): (Vec<_>, Vec<_>) = occs
            .into_iter()
            .partition(|(occ, _)| template.is_none_or(|t| t.gives_triangle_order(&occ.world_transform, rtc)));
        if !unclear.is_empty() {
            recover_paired_flat(rep, &unclear, mapped_item_cache, rtc, recovered_flats);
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
    shard.sort_by_key(|o| (o.entity_id, o.rep_identity));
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
    groups.sort_by_key(|(rep, _)| *rep);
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
mod resolve_batch_occurrences_tests {
    //! Pins the `(occs.len() + 1) >= min_occurrences` instancing-threshold gate at
    //! its exact boundary. `occs` holds only the don't-bake PLACEHOLDER occurrences
    //! for a rep group — the batch-local template itself is a separate materialized
    //! mesh, counted once elsewhere (`batch.rs`'s `counts` accumulation: 1 per
    //! candidate template + 1 per kept shard occurrence, see lines ~826-850). So the
    //! `+ 1` here reproduces that template's count so this gate agrees with the
    //! batch's own tally instead of undercounting by one. A group is kept (routed to
    //! the instanced shard) exactly when template + placeholders clears
    //! `min_occurrences`; otherwise every placeholder recovers flat.
    //!
    //! With no source registered in `mapped_item_cache`, `recover_occurrences_flat` no-ops
    //! (`Some(source)` fails) and contributes nothing to `shard` either way, so
    //! `shard.len()` alone distinguishes kept (== occs.len()) from not-kept (== 0)
    //! without needing real bakeable geometry.
    use super::*;
    use std::sync::{Arc, Mutex};

    const MIN_OCCURRENCES: usize = 4;

    /// Occurrences as the batch collects them: each paired with its colour's source.
    fn paired(raw: Vec<RawInstanceOccurrence>) -> Vec<(RawInstanceOccurrence, StyleSource)> {
        raw.into_iter().map(|occ| (occ, StyleSource::Unstyled)).collect()
    }
    const REP: u128 = 42;

    const IDENTITY: [f64; 16] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

    fn template(eligible: bool) -> TemplateInfo {
        TemplateInfo { eligible, world_transform: IDENTITY }
    }

    fn make_occ(express_id: u32) -> RawInstanceOccurrence {
        RawInstanceOccurrence {
            express_id,
            ifc_type: "IfcFlowFitting".to_string(),
            global_id: None,
            name: None,
            presentation_layer: None,
            color: [1.0, 1.0, 1.0, 1.0],
            rep_identity: REP,
            geometry_item_id: None,
            world_transform: [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ],
        }
    }

    fn empty_cache() -> SharedMappedItemCache {
        Arc::new(Mutex::new(FxHashMap::default()))
    }

    /// Runs `resolve_batch_occurrences` with a single shard-eligible rep group of
    /// `occ_count` placeholder occurrences and returns the resulting shard length —
    /// `occ_count` when the group is kept, `0` when it is recovered flat instead.
    fn shard_len_for(occ_count: u32) -> usize {
        let raw: Vec<RawInstanceOccurrence> = (0..occ_count).map(make_occ).collect();
        let mut template_by_rep = FxHashMap::default();
        template_by_rep.insert(REP, template(true));
        let mut recovered_flats = Vec::new();
        let shard = resolve_batch_occurrences(
            paired(raw),
            &template_by_rep,
            &empty_cache(),
            [0.0, 0.0, 0.0],
            MIN_OCCURRENCES,
            &mut recovered_flats,
        );
        shard.len()
    }

    #[test]
    fn one_below_threshold_recovers_flat_not_shard() {
        // occs.len() + 1 == MIN_OCCURRENCES - 1: must NOT be kept.
        let occ_count = (MIN_OCCURRENCES - 2) as u32;
        assert_eq!(shard_len_for(occ_count), 0);
    }

    #[test]
    fn exactly_at_threshold_is_kept() {
        // occs.len() + 1 == MIN_OCCURRENCES: the `>=` boundary, must be kept.
        let occ_count = (MIN_OCCURRENCES - 1) as u32;
        assert_eq!(shard_len_for(occ_count), occ_count as usize);
    }

    #[test]
    fn one_above_threshold_is_kept() {
        // occs.len() + 1 == MIN_OCCURRENCES + 1: comfortably kept.
        let occ_count = MIN_OCCURRENCES as u32;
        assert_eq!(shard_len_for(occ_count), occ_count as usize);
    }

    /// #5409: a class-toggled occurrence recovers flat even when its group's
    /// template is shard-eligible and the group clears the gate, and it no
    /// longer counts toward that gate. The physical occurrences of the same
    /// group still ride the shard, so the split is per occurrence, not per group.
    #[test]
    fn class_toggled_occurrences_recover_flat_and_leave_the_rest_instanced() {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        source.indices = vec![0, 1, 2];
        let cache: SharedMappedItemCache = Arc::new(Mutex::new(FxHashMap::default()));
        cache.lock().unwrap().insert(REP as u32, Arc::new(source));

        let physical = MIN_OCCURRENCES as u32;
        let mut raw: Vec<RawInstanceOccurrence> = (0..physical).map(make_occ).collect();
        for (i, class) in ["IfcOpeningElement", "IfcSpace"].iter().enumerate() {
            let mut occ = make_occ(100 + i as u32);
            occ.ifc_type = (*class).to_string();
            raw.push(occ);
        }
        let mut template_by_rep = FxHashMap::default();
        template_by_rep.insert(REP, template(true));
        let mut recovered_flats = Vec::new();
        let shard = resolve_batch_occurrences(
            paired(raw),
            &template_by_rep,
            &cache,
            [0.0, 0.0, 0.0],
            MIN_OCCURRENCES,
            &mut recovered_flats,
        );

        let shard_ids: Vec<u32> = shard.iter().map(|o| o.entity_id).collect();
        assert_eq!(shard_ids, (0..physical).collect::<Vec<_>>(), "only physical occurrences instance");
        let mut flat: Vec<(u32, String)> =
            recovered_flats.iter().map(|(m, _)| (m.express_id, m.ifc_type.clone())).collect();
        flat.sort();
        assert_eq!(
            flat,
            vec![(100, "IfcOpeningElement".to_string()), (101, "IfcSpace".to_string())],
            "class-toggled occurrences render flat, carrying their class"
        );

        // With only toggled occurrences beyond the gate, the physical remainder
        // is judged on its own count: one short of the gate recovers flat.
        let mut raw: Vec<RawInstanceOccurrence> = (0..(MIN_OCCURRENCES as u32 - 2)).map(make_occ).collect();
        let mut opening = make_occ(100);
        opening.ifc_type = "IfcOpeningElement".to_string();
        raw.push(opening);
        let mut recovered_flats = Vec::new();
        let shard = resolve_batch_occurrences(
            paired(raw),
            &template_by_rep,
            &cache,
            [0.0, 0.0, 0.0],
            MIN_OCCURRENCES,
            &mut recovered_flats,
        );
        assert!(shard.is_empty(), "a toggled occurrence must not lift a group over the gate");
        assert_eq!(recovered_flats.len(), MIN_OCCURRENCES - 1);
    }

    /// #2985. A SUB-THRESHOLD occurrence never reaches the shard, so the wire
    /// format cannot carry its item id — it renders flat and the id has to ride
    /// the recovered `MeshData` instead. This is the half of the gap that needs
    /// no wire change and is therefore the easiest to leave behind: the shard
    /// path could be perfect while every recovered occurrence still reported no
    /// source item, and nothing above would notice, because "no item id" and
    /// "this geometry has no item" look identical to a consumer.
    ///
    /// Needs a REGISTERED source, unlike the threshold tests above: with an
    /// empty cache `recover_occurrences_flat` returns before building any `MeshData`, so the
    /// assertion would be vacuous — zero recovered meshes, zero wrong ids.
    #[test]
    fn a_recovered_flat_occurrence_reports_its_item_id() {
        const ITEM_ID: u32 = 4638;
        const SOURCE_ID: u32 = REP as u32;

        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        source.indices = vec![0, 1, 2];
        let cache: SharedMappedItemCache = Arc::new(Mutex::new(FxHashMap::default()));
        cache
            .lock()
            .unwrap()
            .insert(SOURCE_ID, std::sync::Arc::new(source));

        const STYLED_ITEM: u32 = 99;
        let mut occ = make_occ(7);
        occ.geometry_item_id = Some(ITEM_ID);
        let mut template_by_rep = FxHashMap::default();
        // Not eligible ⇒ the group recovers flat rather than riding the shard.
        template_by_rep.insert(REP, template(false));
        let mut recovered_flats = Vec::new();
        let shard = resolve_batch_occurrences(
            vec![(occ, StyleSource::Style(STYLED_ITEM))],
            &template_by_rep,
            &cache,
            [0.0, 0.0, 0.0],
            MIN_OCCURRENCES,
            &mut recovered_flats,
        );

        assert!(shard.is_empty(), "an ineligible group must not reach the shard");
        assert_eq!(recovered_flats.len(), 1, "the occurrence must be recovered, not dropped");
        assert_eq!(
            recovered_flats[0].0.geometry_item_id,
            Some(ITEM_ID),
            "the recovered flat mesh lost the item id the occurrence carried"
        );
        // #3199 disjointness: the id is a representation item, never a material.
        assert_eq!(recovered_flats[0].0.material_id, None);
        // #10698: the recovered mesh keeps the source of the occurrence it was baked from.
        assert_eq!(recovered_flats[0].1, StyleSource::Style(STYLED_ITEM));
    }

    /// A copy whose stored transform does not say which way round its triangles
    /// go is baked instead, in the order the engine gives it: here a mirroring
    /// shear that is flat once rounded to `f32`. Clear copies, mirrored ones
    /// included, still ride the shard, and the baked one no longer lifts the
    /// group over the gate.
    #[test]
    fn a_copy_whose_stored_transform_loses_its_side_is_baked() {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
        source.normals = vec![0.0; 9];
        source.indices = vec![0, 1, 2];
        let cache: SharedMappedItemCache = Arc::new(Mutex::new(FxHashMap::default()));
        cache.lock().unwrap().insert(REP as u32, Arc::new(source));
        let mut sheared = IDENTITY;
        (sheared[1], sheared[4], sheared[5]) = (1.0, 1.0, 1.0 - 2f64.powi(-26));
        let resolve = |clear: u32| {
            let mut raw: Vec<RawInstanceOccurrence> = (0..clear).map(make_occ).collect();
            raw[0].world_transform[0] = -1.0;
            let mut unclear = make_occ(100);
            unclear.world_transform = sheared;
            raw.push(unclear);
            let templates = FxHashMap::from_iter([(REP, template(true))]);
            let mut flats = Vec::new();
            let shard = resolve_batch_occurrences(paired(raw), &templates, &cache, [0.0; 3], MIN_OCCURRENCES, &mut flats);
            let flats: Vec<(u32, Vec<u32>)> = flats.into_iter().map(|(m, _)| (m.express_id, m.indices)).collect();
            (shard.iter().map(|o| o.entity_id).collect::<Vec<_>>(), flats)
        };
        assert_eq!(resolve(3), (vec![0, 1, 2], vec![(100, vec![0, 2, 1])]));
        let (shard, flats) = resolve(2);
        assert!(shard.is_empty() && flats.len() == 3, "the group is below the gate without it");
    }
}
