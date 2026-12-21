// SPDX-License-Identifier: MPL-2.0
use crate::{EntityDecoder, EntityScanner, GridAxisIndex, SourceBundle};
use rustc_hash::FxHashMap;
use std::sync::Arc;

#[test]
fn foreign_raw_decoded_cache_cannot_acquire_or_retain_bundle_authority() {
    let source = SourceBundle::new(b"DATA;#1=IFCWALL();".to_vec());
    let mut foreign = EntityDecoder::new(b"DATA;#1=IFCBEAM();");
    foreign.decode_by_id(1).unwrap();
    let cache = foreign.drain_cache();
    let mut candidate = EntityDecoder::new(source.bytes());
    candidate.inject_shared_cache(&cache);
    assert!(!source.bind_decoder(&mut candidate));
    let mut bound = source.decoder();
    bound.inject_shared_cache(&cache);
    assert!(!source.owns_decoder(&bound));
    assert_eq!(
        bound.decode_by_id(1).unwrap().ifc_type.as_str(),
        "IFCBEAM",
        "legacy trusted-input behavior remains usable, without authentication"
    );
    let inputs = bound.trusted_inputs().unwrap();
    assert!(inputs.matches(&bound));
    bound.inject_shared_cache(&cache);
    assert!(
        !inputs.matches(&bound),
        "later imports create a new trusted revision"
    );
}

#[test]
fn direct_duplicate_reads_cannot_override_canonical_id_cache() {
    let source = SourceBundle::new(b"DATA;#1=IFCWALL();#1=IFCBEAM();".to_vec());
    let (_, _, start, end) = EntityScanner::new(source.bytes()).next_entity().unwrap();
    let mut borrowed = EntityDecoder::new(source.bytes());
    borrowed.decode_at(start, end).unwrap();
    assert!(!source.bind_decoder(&mut borrowed));
    // #13690: both `decode_at` and `decode_at_with_id` honor the caller's span
    // even after canonical warmup, without seeding or overwriting the canonical cache.
    for known_id in [false, true] {
        for warm in [false, true] {
            let mut bound = source.decoder();
            if warm {
                assert_eq!(bound.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");
            }
            let earlier = if known_id {
                bound.decode_at_with_id(1, start, end).unwrap()
            } else {
                bound.decode_at(start, end).unwrap()
            };
            assert_eq!(earlier.ifc_type.as_str(), "IFCWALL");
            assert_eq!(
                bound.cache_size(),
                usize::from(warm),
                "cold earlier-duplicate reads must not seed the canonical cache"
            );
            assert_eq!(bound.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");
            assert_eq!(
                bound.decode_at(start, end).unwrap().ifc_type.as_str(),
                "IFCWALL"
            );
            assert_eq!(
                bound
                    .decode_at_with_id(1, start, end)
                    .unwrap()
                    .ifc_type
                    .as_str(),
                "IFCWALL"
            );
            assert!(source.owns_decoder(&bound));
        }
    }
}

#[test]
fn prewarmed_decoded_cache_has_checked_same_bundle_transfer() {
    let source = SourceBundle::new(b"DATA;#1=IFCWALL();".to_vec());
    let foreign = SourceBundle::new(b"DATA;#1=IFCBEAM();".to_vec());
    let mut warm = source.decoder();
    warm.decode_by_id(1).unwrap();
    let cache = warm.drain_source_cache();
    let mut fresh = source.decoder();
    assert!(fresh.inject_source_cache(&cache));
    assert_eq!(fresh.cache_size(), 1);
    assert!(source.owns_decoder(&fresh));
    assert_eq!(fresh.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCWALL");
    let mut wrong = foreign.decoder();
    assert!(!wrong.inject_source_cache(&cache));
    assert_eq!(wrong.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");
}

#[test]
fn point_and_placement_cache_transfers_reject_foreign_and_reuse_same_source() {
    let source = SourceBundle::new(
        b"DATA;#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCPOLYLOOP((#1,#1,#1));".to_vec(),
    );
    let foreign = SourceBundle::new(
        b"DATA;#1=IFCCARTESIANPOINT((9.,8.,7.));#2=IFCPOLYLOOP((#1,#1,#1));".to_vec(),
    );
    let mut warm = source.decoder();
    assert_eq!(
        warm.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    // Placement memo entries are written under the existing trusted canonical
    // transform contract; the transfer must not assert a foreign source.
    warm.cache_placement_transform(3, [4.; 16]);
    let mut same = source.decoder();
    assert!(same.set_source_point_cache(warm.take_source_point_cache()));
    assert!(same.set_source_placement_cache(warm.take_source_placement_cache()));
    assert_eq!(
        same.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    assert_eq!(same.point_cache_stats(), (3, 0));
    assert_eq!(same.get_placement_transform_cached(3), Some([4.; 16]));
    assert!(source.owns_decoder(&same));
    let mut wrong = foreign.decoder();
    assert!(!wrong.set_source_point_cache(same.take_source_point_cache()));
    assert!(!wrong.set_source_placement_cache(same.take_source_placement_cache()));
    assert_eq!(
        wrong.get_polyloop_coords_cached(2).unwrap(),
        vec![(9., 8., 7.); 3]
    );
    assert_eq!(wrong.get_placement_transform_cached(3), None);
    assert!(foreign.owns_decoder(&wrong));
}

#[test]
fn raw_point_placement_and_grid_imports_revoke_authority_even_when_empty() {
    let source = SourceBundle::new(b"DATA;#1=IFCWALL();".to_vec());
    let mut points = source.decoder();
    points.set_point_cache(FxHashMap::default());
    assert!(!source.owns_decoder(&points));
    let mut placements = source.decoder();
    placements.set_placement_transform_cache(FxHashMap::default());
    assert!(!source.owns_decoder(&placements));
    let mut grids = source.decoder();
    grids.set_grid_axis_index(Arc::new(GridAxisIndex::default()));
    assert!(!source.owns_decoder(&grids));
    // Unbound decoders over the bundle's own bytes: binding is refused only
    // because the raw import revoked authority, which the control proves.
    let mut control = EntityDecoder::new(source.bytes());
    assert!(source.bind_decoder(&mut control));
    let mut points = EntityDecoder::new(source.bytes());
    points.set_point_cache(FxHashMap::default());
    let mut placements = EntityDecoder::new(source.bytes());
    placements.set_placement_transform_cache(FxHashMap::default());
    let mut grids = EntityDecoder::new(source.bytes());
    grids.set_grid_axis_index(Arc::new(GridAxisIndex::default()));
    for decoder in [&mut points, &mut placements, &mut grids] {
        assert!(!source.bind_decoder(decoder));
    }
}

#[test]
fn populated_foreign_grid_inverse_is_compatibility_only() {
    let bytes = b"DATA;#1=IFCGRIDAXIS('A',$,.T.);#9=IFCGRID('g',$,$,$,$,$,$,(#1),(),$);";
    let shared = Arc::new(GridAxisIndex::default());
    let mut foreign = EntityDecoder::new(bytes);
    foreign.set_grid_axis_index(shared.clone());
    assert_eq!(foreign.grid_of_axis(1), Some(9));
    let source = SourceBundle::new(b"DATA;#1=IFCGRIDAXIS('A',$,.T.);".to_vec());
    let mut bound = source.decoder();
    bound.set_grid_axis_index(shared);
    assert_eq!(
        bound.grid_of_axis(1),
        Some(9),
        "raw compatibility retains trusted behavior"
    );
    assert!(!source.owns_decoder(&bound));
    assert_eq!(
        source.decoder().grid_of_axis(1),
        None,
        "factory inverse stays independent"
    );
}

// Round-2 preservation: a typed move must never turn a lossless overflow into
// a successful strict geometry read, while ordinary records remain reusable.
#[test]
fn lossless_typed_transfer_preserves_strict_overflow_refusal() {
    let source =
        SourceBundle::new(b"DATA;#1=IFCCARTESIANPOINT((1.E400,0.,0.));#2=IFCWALL();".to_vec());
    let mut lossless = source.decoder();
    assert!(lossless.decode_by_id_lossless(1).is_ok());
    lossless.decode_by_id(2).unwrap();
    let cache = lossless.drain_source_cache();
    let mut strict = source.decoder().with_strict_reals();
    assert!(strict.inject_source_cache(&cache));
    assert_eq!(strict.cache_size(), 1);
    assert_eq!(strict.decode_by_id(2).unwrap().ifc_type.as_str(), "IFCWALL");
    assert!(matches!(
        strict.decode_by_id(1),
        Err(crate::Error::UnrepresentableReal(1))
    ));
    assert_eq!(strict.refused_records(), 1);
    assert!(source.owns_decoder(&strict));
}

#[test]
fn rejected_foreign_transfers_preserve_all_populated_destination_caches() {
    let source = SourceBundle::new(
        b"DATA;#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCPOLYLOOP((#1,#1,#1));#4=IFCWALL();".to_vec(),
    );
    let foreign = SourceBundle::new(
        b"DATA;#1=IFCCARTESIANPOINT((9.,8.,7.));#2=IFCPOLYLOOP((#1,#1,#1));#4=IFCBEAM();".to_vec(),
    );
    let mut target = source.decoder();
    target.decode_by_id(4).unwrap();
    target.get_polyloop_coords_cached(2).unwrap();
    target.cache_placement_transform(3, [4.; 16]);
    let mut donor = foreign.decoder();
    donor.decode_by_id(4).unwrap();
    donor.get_polyloop_coords_cached(2).unwrap();
    donor.cache_placement_transform(3, [9.; 16]);
    let before = target.cache_size();
    assert!(!target.inject_source_cache(&donor.drain_source_cache()));
    assert!(!target.set_source_point_cache(donor.take_source_point_cache()));
    assert!(!target.set_source_placement_cache(donor.take_source_placement_cache()));
    assert_eq!(target.cache_size(), before);
    assert_eq!(target.decode_by_id(4).unwrap().ifc_type.as_str(), "IFCWALL");
    assert_eq!(
        target.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    assert_eq!(target.point_cache_stats(), (5, 1));
    assert_eq!(target.get_placement_transform_cached(3), Some([4.; 16]));
    assert!(source.owns_decoder(&target));
}

#[test]
fn seeded_unit_scales_revoke_source_authority() {
    let source = SourceBundle::new(b"DATA;#1=IFCCARTESIANPOINT((1.,2.,3.));".to_vec());
    let mut decoder = source.decoder();
    let inputs = decoder.trusted_inputs().unwrap();
    assert!(source.owns_decoder(&decoder));
    decoder.seed_unit_scales(0.001, 1.);
    assert!(!source.owns_decoder(&decoder));
    assert!(!inputs.matches(&decoder));
}

#[test]
fn unbound_raw_imports_still_block_a_later_bind() {
    let mut decoder = crate::EntityDecoder::new(b"DATA;");
    decoder.set_point_cache(Default::default());
    assert_ne!(decoder.cache_revision, 0);
    assert!(!decoder.can_bind_source());
}

#[test]
fn raw_entity_index_install_revokes_like_the_other_raw_setters() {
    let mut decoder = EntityDecoder::new(b"DATA;#1=IFCWALL();");
    decoder.set_entity_index(Arc::new(crate::EntityIndex::default()));
    assert_ne!(decoder.cache_revision, 0);
    assert!(!decoder.can_bind_source());
}

/// Regression for #13690 review finding 1: unbound `drain_source_cache` ->
/// `inject_source_cache` must preserve per-entry byte-span provenance so an
/// earlier duplicate warmed on an unindexed donor cannot override canonical
/// `decode_by_id`, `decode_at_with_id`, `decode_and_cache`, or strict refusal.
#[test]
fn unbound_source_cache_transfer_preserves_span_provenance_and_strict_refusal_13690() {
    let bytes = b"DATA;#1=IFCWALL();#1=IFCBEAM();";
    let mut scanner = EntityScanner::new(bytes);
    let (_, _, wall_s, wall_e) = scanner.next_entity().unwrap();
    let (_, _, beam_s, beam_e) = scanner.next_entity().unwrap();

    let mut donor = EntityDecoder::new(bytes);
    assert_eq!(donor.decode_at(wall_s, wall_e).unwrap().ifc_type.as_str(), "IFCWALL");
    let cache = donor.drain_source_cache();

    let mut receiver = EntityDecoder::with_index(bytes, crate::build_entity_index(bytes));
    assert!(receiver.inject_source_cache(&cache));
    assert_eq!(receiver.cache_size(), 0, "noncanonical earlier span must be skipped");
    assert_eq!(receiver.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");
    assert_eq!(
        receiver.decode_at_with_id(1, beam_s, beam_e).unwrap().ifc_type.as_str(),
        "IFCBEAM"
    );
    assert_eq!(
        receiver.decode_and_cache(1, beam_s, beam_e).unwrap().ifc_type.as_str(),
        "IFCBEAM"
    );
    assert_eq!(
        receiver.decode_at_with_id(1, wall_s, wall_e).unwrap().ifc_type.as_str(),
        "IFCWALL"
    );

    // Same unbound transfer must not bypass strict refusal when canonical #1 overflows.
    let overflow_bytes = b"DATA;#1=IFCWALL();#1=IFCCARTESIANPOINT((1.E400,0.,0.));";
    let (_, _, w_s, w_e) = EntityScanner::new(overflow_bytes).next_entity().unwrap();
    let mut overflow_donor = EntityDecoder::new(overflow_bytes);
    assert_eq!(overflow_donor.decode_at(w_s, w_e).unwrap().ifc_type.as_str(), "IFCWALL");
    let overflow_cache = overflow_donor.drain_source_cache();

    let mut strict = EntityDecoder::with_index(
        overflow_bytes,
        crate::build_entity_index(overflow_bytes),
    )
    .with_strict_reals();
    assert!(strict.inject_source_cache(&overflow_cache));
    assert!(matches!(
        strict.decode_by_id(1),
        Err(crate::Error::UnrepresentableReal(1))
    ));
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87Fkmh5`): matching byte offsets alone
/// cannot establish source identity on an unbound transfer; a foreign donor's
/// `#1=IFCWALL();` must not poison an indexed or unindexed receiver's
/// `#1=IFCBEAM();` at the exact same offsets.
#[test]
fn unbound_source_cache_transfer_rejects_foreign_bytes_with_identical_offsets_13690() {
    let wall_bytes = b"DATA;#1=IFCWALL();";
    let beam_bytes = b"DATA;#1=IFCBEAM();";
    assert_eq!(wall_bytes.len(), beam_bytes.len());

    let (_, _, wall_s, wall_e) = EntityScanner::new(wall_bytes).next_entity().unwrap();
    let (_, _, beam_s, beam_e) = EntityScanner::new(beam_bytes).next_entity().unwrap();
    assert_eq!((wall_s, wall_e), (beam_s, beam_e));

    let mut donor = EntityDecoder::new(wall_bytes);
    assert_eq!(donor.decode_at(wall_s, wall_e).unwrap().ifc_type.as_str(), "IFCWALL");
    let cache = donor.drain_source_cache();

    // Indexed receiver over different bytes at identical offsets.
    let mut indexed_receiver = EntityDecoder::with_index(beam_bytes, crate::build_entity_index(beam_bytes));
    assert!(indexed_receiver.inject_source_cache(&cache));
    assert_eq!(indexed_receiver.cache_size(), 0);
    assert_eq!(indexed_receiver.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");

    // Unindexed receiver over different bytes at identical offsets.
    let mut unindexed_receiver = EntityDecoder::new(beam_bytes);
    assert!(unindexed_receiver.inject_source_cache(&cache));
    assert_eq!(unindexed_receiver.cache_size(), 0);
    assert_eq!(unindexed_receiver.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCBEAM");

    // Same-source unbound transfer with matching bytes still warms the cache.
    let mut same_receiver = EntityDecoder::with_index(wall_bytes, crate::build_entity_index(wall_bytes));
    assert!(same_receiver.inject_source_cache(&cache));
    assert_eq!(same_receiver.cache_size(), 1);
    assert_eq!(same_receiver.decode_by_id(1).unwrap().ifc_type.as_str(), "IFCWALL");
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87Fm6yS`): importing a spanless
/// override via `inject_source_cache` or `inject_shared_cache` (or dropping an
/// active override via `clear_entity_cache` / `drain_cache`) must invalidate
/// derived memos such as `placement_transform_cache`, `linear_basis_cache`,
/// and `point_cache`.
#[test]
fn override_cache_import_and_eviction_invalidate_derived_memos_13690() {
    let base_bytes = b"DATA;\
#1=IFCCARTESIANPOINT((1.,2.,3.));\
#2=IFCPOLYLOOP((#1,#1,#1));\
#3=IFCAXIS2PLACEMENT3D(#1,$,$);\
#4=IFCLOCALPLACEMENT($,#3);\
#5=IFCAXIS2PLACEMENT3D(#1,$,$);";
    let override_bytes = b"DATA;#4=IFCLOCALPLACEMENT($,#5);";
    let mut override_src = EntityDecoder::new(override_bytes);
    let override_plc = Arc::new(override_src.decode_by_id(4).unwrap());
    let mut override_map = FxHashMap::default();
    override_map.insert(4, Arc::clone(&override_plc));

    // Case 1: unbound `inject_source_cache` carrying a spanless placement override.
    let mut donor = EntityDecoder::new(base_bytes);
    donor.inject_shared_cache(&override_map);
    let transferred = donor.drain_source_cache();

    let mut receiver =
        EntityDecoder::with_index(base_bytes, crate::build_entity_index(base_bytes));
    assert_eq!(receiver.decode_by_id(4).unwrap().get_ref(1), Some(3));
    receiver.cache_placement_transform(4, [7.0; 16]);
    receiver.cache_linear_basis(4, Arc::new(99u32));
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    assert!(receiver.inject_source_cache(&transferred));
    assert_eq!(receiver.decode_by_id(4).unwrap().get_ref(1), Some(5));
    assert_eq!(
        receiver.get_placement_transform_cached(4),
        None,
        "inject_source_cache with a spanless override must clear placement_transform_cache"
    );
    assert!(
        receiver.get_linear_basis_cached(4).is_none(),
        "inject_source_cache with a spanless override must clear linear_basis_cache"
    );
    let (_, misses_before) = receiver.point_cache_stats();
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    assert!(
        receiver.point_cache_stats().1 > misses_before,
        "inject_source_cache with a spanless override must clear point_cache"
    );

    // Case 2: direct `inject_shared_cache` and subsequent `clear_entity_cache`.
    let mut direct = EntityDecoder::with_index(base_bytes, crate::build_entity_index(base_bytes));
    direct.cache_placement_transform(4, [2.0; 16]);
    direct.cache_linear_basis(4, Arc::new(11u32));
    direct.inject_shared_cache(&override_map);
    assert_eq!(direct.decode_by_id(4).unwrap().get_ref(1), Some(5));
    assert_eq!(direct.get_placement_transform_cached(4), None);
    assert!(direct.get_linear_basis_cached(4).is_none());

    // Warming memos under the override and then dropping overrides must also invalidate.
    direct.cache_placement_transform(4, [5.0; 16]);
    direct.clear_entity_cache();
    assert_eq!(direct.decode_by_id(4).unwrap().get_ref(1), Some(3));
    assert_eq!(
        direct.get_placement_transform_cached(4),
        None,
        "clear_entity_cache dropping overrides must invalidate override-derived placement memo"
    );

    // Case 3: detached derived caches taken under an override cannot be
    // reinstalled after override eviction (`clear_entity_cache` / `drain_source_cache`),
    // while revoked entity-cache round-trips still work.
    let bundle = SourceBundle::new(base_bytes.to_vec());
    let mut revoked = bundle.decoder();
    revoked.inject_shared_cache(&override_map);
    revoked.cache_placement_transform(4, [8.0; 16]);
    assert_eq!(
        revoked.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    let detached_plc = revoked.take_source_placement_cache();
    let detached_pts = revoked.take_source_point_cache();
    revoked.clear_entity_cache();
    assert_eq!(revoked.decode_by_id(4).unwrap().get_ref(1), Some(3));
    assert!(
        !revoked.set_source_placement_cache(detached_plc),
        "detached placement cache from before override eviction must be rejected"
    );
    assert!(
        !revoked.set_source_point_cache(detached_pts),
        "detached point cache from before override eviction must be rejected"
    );
    assert_eq!(revoked.get_placement_transform_cached(4), None);

    // Same for unbound decoders: override eviction rejects detached placement cache.
    let mut unbound_evict = EntityDecoder::new(base_bytes);
    unbound_evict.inject_shared_cache(&override_map);
    unbound_evict.cache_placement_transform(4, [6.0; 16]);
    let unbound_detached = unbound_evict.take_source_placement_cache();
    unbound_evict.clear_entity_cache();
    assert!(!unbound_evict.set_source_placement_cache(unbound_detached));
    assert_eq!(unbound_evict.get_placement_transform_cached(4), None);

    // Case 4: unbound indexed decoders with distinct entity indexes over the
    // same duplicate-ID bytes must not exchange point or placement caches,
    // while decoders sharing the same `Arc<EntityIndex>` still reuse them.
    let dup_bytes = b"DATA;\
#1=IFCCARTESIANPOINT((1.,2.,3.));\
#1=IFCCARTESIANPOINT((9.,8.,7.));\
#2=IFCPOLYLOOP((#1,#1,#1));";
    let mut dup_scanner = EntityScanner::new(dup_bytes);
    let mut dup_first = crate::EntityIndex::default();
    let mut dup_last = crate::EntityIndex::default();
    while let Some((id, _, start, end)) = dup_scanner.next_entity() {
        dup_first.entry(id).or_insert((start, end));
        dup_last.insert(id, (start, end));
    }
    let idx_first = Arc::new(dup_first);
    let idx_last = Arc::new(dup_last);

    let mut d_first = EntityDecoder::with_arc_index(dup_bytes, Arc::clone(&idx_first));
    assert_eq!(d_first.get_polyloop_coords_cached(2).unwrap(), vec![(1., 2., 3.); 3]);
    d_first.cache_placement_transform(1, [1.0; 16]);
    let pt_from_first = d_first.take_source_point_cache();
    let plc_from_first = d_first.take_source_placement_cache();

    let mut d_last = EntityDecoder::with_arc_index(dup_bytes, Arc::clone(&idx_last));
    assert!(
        !d_last.set_source_point_cache(pt_from_first),
        "point cache from a distinct entity index must be rejected"
    );
    assert!(
        !d_last.set_source_placement_cache(plc_from_first),
        "placement cache from a distinct entity index must be rejected"
    );
    assert_eq!(d_last.get_polyloop_coords_cached(2).unwrap(), vec![(9., 8., 7.); 3]);
    assert_eq!(d_last.get_placement_transform_cached(1), None);

    // Same Arc<EntityIndex> still reuses derived caches cleanly.
    let pt_from_last = d_last.take_source_point_cache();
    let mut d_last_peer = EntityDecoder::with_arc_index(dup_bytes, Arc::clone(&idx_last));
    assert!(d_last_peer.set_source_point_cache(pt_from_last));
    assert_eq!(d_last_peer.get_polyloop_coords_cached(2).unwrap(), vec![(9., 8., 7.); 3]);
    assert_eq!(d_last_peer.point_cache_stats(), (3, 0));

    // Case 5: canonical unrevoked SourceBundle transfer still preserves memos.
    let mut bundle_donor = bundle.decoder();
    bundle_donor.decode_by_id(4).unwrap();
    let canonical_cache = bundle_donor.drain_source_cache();
    let mut bundle_receiver = bundle.decoder();
    bundle_receiver.cache_placement_transform(4, [3.0; 16]);
    assert!(bundle_receiver.inject_source_cache(&canonical_cache));
    assert_eq!(bundle_receiver.get_placement_transform_cached(4), Some([3.0; 16]));
}

/// Regression for #13690 (`PRRT_kwDOQ3UF-87FomZ6`): `get_polyloop_coords_cached`
/// and `get_cartesian_point_fast` must honor injected `IfcCartesianPoint` and
/// `IfcPolyLoop` overrides (both via `inject_shared_cache` and via
/// `inject_source_cache`) and revert cleanly once overrides are evicted.
#[test]
fn polyloop_fast_reader_honors_injected_point_overrides_13690() {
    let base_bytes = b"DATA;\
#1=IFCCARTESIANPOINT((1.,2.,3.));\
#2=IFCPOLYLOOP((#1,#1,#1));";
    let mut pt_donor = EntityDecoder::new(b"DATA;#1=IFCCARTESIANPOINT((9.,8.,7.));");
    let override_pt = Arc::new(pt_donor.decode_by_id(1).unwrap());
    let mut pt_map = FxHashMap::default();
    pt_map.insert(1, override_pt);

    // Warm the point memo with source (1,2,3), then import override via `inject_source_cache`.
    let mut donor = EntityDecoder::new(base_bytes);
    donor.inject_shared_cache(&pt_map);
    let transferred = donor.drain_source_cache();

    let mut receiver = EntityDecoder::with_index(base_bytes, crate::build_entity_index(base_bytes));
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );
    assert!(receiver.inject_source_cache(&transferred));
    assert_eq!(
        receiver.get_cartesian_point_fast(1),
        Some((9., 8., 7.)),
        "fast point reader must honor injected IfcCartesianPoint override"
    );
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(9., 8., 7.); 3],
        "polyloop reader must honor injected IfcCartesianPoint override"
    );

    // Evicting overrides reverts both readers to source (1,2,3).
    receiver.clear_entity_cache();
    assert_eq!(receiver.get_cartesian_point_fast(1), Some((1., 2., 3.)));
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(1., 2., 3.); 3]
    );

    // Non-point override replacing #1 must refuse the polyloop rather than falling back to source.
    let mut wall_donor = EntityDecoder::new(b"DATA;#1=IFCWALL();");
    let mut wall_map = FxHashMap::default();
    wall_map.insert(1, Arc::new(wall_donor.decode_by_id(1).unwrap()));
    receiver.inject_shared_cache(&wall_map);
    assert_eq!(receiver.get_cartesian_point_fast(1), None);
    assert_eq!(receiver.get_polyloop_coords_cached(2), None);

    // `get_cartesian_point_fast` is a type-agnostic tuple probe (matching the raw
    // path on `IfcDirection`), while `get_polyloop_coords_cached` still requires
    // `IfcCartesianPoint` (`PRRT_kwDOQ3UF-87FrpKT`).
    let mut dir_donor = EntityDecoder::new(b"DATA;#1=IFCDIRECTION((1.,0.,0.));");
    let mut dir_map = FxHashMap::default();
    dir_map.insert(1, Arc::new(dir_donor.decode_by_id(1).unwrap()));
    receiver.inject_shared_cache(&dir_map);
    assert_eq!(receiver.get_cartesian_point_fast(1), Some((1., 0., 0.)));
    assert_eq!(receiver.get_polyloop_coords_cached(2), None);

    // Typed numeric wrappers (e.g. `IFCLENGTHMEASURE(1.)`) are rejected on the
    // raw fast path (`parse_point_coordinates_end`); injected point and direction
    // overrides must agree (`PRRT_kwDOQ3UF-87FzL4D`).
    for typed_record in [
        &b"DATA;#1=IFCCARTESIANPOINT((IFCLENGTHMEASURE(1.),2.,3.));#2=IFCPOLYLOOP((#1,#1,#1));"[..],
        &b"DATA;#1=IFCCARTESIANPOINT((1.,IFCLENGTHMEASURE(2.)));#2=IFCPOLYLOOP((#1,#1,#1));"[..],
        &b"DATA;#1=IFCDIRECTION((IFCREAL(1.),0.,0.));#2=IFCPOLYLOOP((#1,#1,#1));"[..],
    ] {
        let mut raw_dec = EntityDecoder::new(typed_record);
        let raw_fast = raw_dec.get_cartesian_point_fast(1);
        let raw_loop = raw_dec.get_polyloop_coords_cached(2);
        assert_eq!(raw_fast, None, "raw fast path must reject typed coordinates");
        assert_eq!(raw_loop, None, "raw polyloop path must reject typed coordinates");

        let mut typed_donor = EntityDecoder::new(typed_record);
        let mut typed_map = FxHashMap::default();
        typed_map.insert(1, Arc::new(typed_donor.decode_by_id(1).unwrap()));
        receiver.inject_shared_cache(&typed_map);
        assert_eq!(
            receiver.get_cartesian_point_fast(1),
            raw_fast,
            "injected fast point must match raw path on typed coordinates"
        );
        assert_eq!(
            receiver.get_polyloop_coords_cached(2),
            raw_loop,
            "injected polyloop must match raw path on typed coordinates"
        );
    }

    // Untyped 2D integer/float overrides still match the raw fast path.
    let raw_2d = b"DATA;#1=IFCCARTESIANPOINT((4,5.5));#2=IFCPOLYLOOP((#1,#1,#1));";
    let mut raw_2d_dec = EntityDecoder::new(raw_2d);
    assert_eq!(raw_2d_dec.get_cartesian_point_fast(1), Some((4., 5.5, 0.)));
    let mut pt2d_donor = EntityDecoder::new(raw_2d);
    let mut pt2d_map = FxHashMap::default();
    pt2d_map.insert(1, Arc::new(pt2d_donor.decode_by_id(1).unwrap()));
    receiver.inject_shared_cache(&pt2d_map);
    assert_eq!(receiver.get_cartesian_point_fast(1), Some((4., 5.5, 0.)));
    assert_eq!(
        receiver.get_polyloop_coords_cached(2).unwrap(),
        vec![(4., 5.5, 0.); 3]
    );

    // Injected reference list with a non-reference item must return None and leave
    // the caller's scratch buffer empty (never partial output).
    let mut bad_face_donor = EntityDecoder::new(b"DATA;#3=IFCFACE((#10,$,#12));");
    let mut bad_face_map = FxHashMap::default();
    bad_face_map.insert(3, Arc::new(bad_face_donor.decode_by_id(3).unwrap()));
    receiver.inject_shared_cache(&bad_face_map);
    let mut scratch = vec![99u32];
    assert_eq!(receiver.get_entity_ref_list_fast_into(3, &mut scratch), None);
    assert!(
        scratch.is_empty(),
        "rejected injected ref list must clear caller scratch buffer"
    );
}
