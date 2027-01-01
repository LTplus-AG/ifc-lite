// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
    TemplateInfo { eligible, world_transform: IDENTITY, indices: 3 }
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

    // Identity + finite Tx = 1e39 narrows to +Inf in f32: must not ride the
    // shard or publish a non-finite recovered flat mesh (#14582).
    let mut inf_occ = make_occ(200);
    inf_occ.world_transform[3] = 1e39;
    let mut raw: Vec<RawInstanceOccurrence> = (0..3).map(make_occ).collect();
    raw.push(inf_occ);
    let templates = FxHashMap::from_iter([(REP, template(true))]);
    let mut flats = Vec::new();
    let shard = resolve_batch_occurrences(paired(raw), &templates, &cache, [0.0; 3], MIN_OCCURRENCES, &mut flats);
    assert_eq!(shard.iter().map(|o| o.entity_id).collect::<Vec<_>>(), vec![0, 1, 2]);
    assert!(flats.is_empty(), "non-finite f32 translation must not publish an +Inf flat mesh");
}

/// #14824: joining corners may have changed a template whose cut shape has open edges. A
/// larger copy would change by more, so it is baked from the cut shape; the others share.
/// Where that shape is closed they all share.
#[test]
fn a_larger_copy_of_a_shape_with_open_edges_is_baked_from_the_cut_shape_14824() {
    for (indices, baked) in [(vec![0, 1, 2], vec![1]), (vec![0, 1, 2, 0, 2, 1], vec![])] {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = [0.0, 0.0, 1.0].repeat(3);
        source.indices = indices.clone();
        let cache: SharedMappedItemCache = Arc::new(Mutex::new(FxHashMap::default()));
        cache.lock().unwrap().insert(REP as u32, Arc::new(source));
        let mut raw: Vec<RawInstanceOccurrence> = (0..6).map(make_occ).collect();
        for (occ, size) in raw.iter_mut().zip([1.0, 2.0, 0.5]) {
            [0, 5, 10].iter().for_each(|&k| occ.world_transform[k] = size);
        }
        let template = TemplateInfo { indices: indices.len(), ..template(true) };
        let mut flats = Vec::new();
        let shard = resolve_batch_occurrences(
            paired(raw),
            &[(REP, template)].into_iter().collect(),
            &cache,
            [0.0; 3],
            MIN_OCCURRENCES,
            &mut flats,
        );
        assert_eq!(flats.iter().map(|(m, _)| m.express_id).collect::<Vec<_>>(), baked, "{indices:?}");
        assert_eq!(shard.len() + baked.len(), 6);
    }
}
