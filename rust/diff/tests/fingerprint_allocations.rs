// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Real allocation observables for fingerprint construction (#14057) and diff (#15259).
//!
//! Uses a thread-local counting `GlobalAlloc` in this isolated integration test
//! binary (matching the repository pattern in `retained_finishes_from_source.rs`
//! and `c4_11b_prepass_tests.rs`) so measurements are deterministic and
//! unaffected by other test binaries or background threads.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use ifc_lite_diff::engine::{diff_models_for_transport, DiffOptions};
use ifc_lite_diff::fingerprint::{
    build_data_fingerprint, check_property_sets, check_quantity_sets,
};
use ifc_lite_diff::input::{
    DataFingerprintInput, PropertyEntryInput, PropertySetInput, PropertyValue, QuantitySetInput,
};
use ifc_lite_diff::model::{EntityFingerprint, KeyDiffOptions};
use ifc_lite_diff::sparse_collection::SparseCollection;
use ifc_lite_diff::JsString;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct AllocStats {
    allocs: usize,
    total_bytes: usize,
    live_bytes: usize,
    peak_live_bytes: usize,
}

thread_local! {
    static ACTIVE: Cell<Option<AllocStats>> = const { Cell::new(None) };
}

struct CountingAlloc;

#[global_allocator]
static ALLOCATOR: CountingAlloc = CountingAlloc;

fn on_alloc(size: usize) {
    let _ = ACTIVE.try_with(|cell| {
        if let Some(mut stats) = cell.get() {
            stats.allocs += 1;
            stats.total_bytes += size;
            stats.live_bytes += size;
            if stats.live_bytes > stats.peak_live_bytes {
                stats.peak_live_bytes = stats.live_bytes;
            }
            cell.set(Some(stats));
        }
    });
}

fn on_dealloc(size: usize) {
    let _ = ACTIVE.try_with(|cell| {
        if let Some(mut stats) = cell.get() {
            stats.live_bytes = stats.live_bytes.saturating_sub(size);
            cell.set(Some(stats));
        }
    });
}

fn on_realloc(old_size: usize, new_size: usize) {
    let _ = ACTIVE.try_with(|cell| {
        if let Some(mut stats) = cell.get() {
            stats.allocs += 1;
            stats.total_bytes += new_size;
            stats.live_bytes = stats.live_bytes.saturating_sub(old_size) + new_size;
            if stats.live_bytes > stats.peak_live_bytes {
                stats.peak_live_bytes = stats.live_bytes;
            }
            cell.set(Some(stats));
        }
    });
}

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            on_alloc(layout.size());
        }
        ptr
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc_zeroed(layout) };
        if !ptr.is_null() {
            on_alloc(layout.size());
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        on_dealloc(layout.size());
        unsafe { System.dealloc(ptr, layout) };
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let new_ptr = unsafe { System.realloc(ptr, layout, new_size) };
        if !new_ptr.is_null() {
            on_realloc(layout.size(), new_size);
        }
        new_ptr
    }
}

struct ResetGuard;
impl Drop for ResetGuard {
    fn drop(&mut self) {
        let _ = ACTIVE.try_with(|cell| cell.set(None));
    }
}

fn measure<T>(f: impl FnOnce() -> T) -> (T, AllocStats) {
    ACTIVE.with(|cell| cell.set(Some(AllocStats::default())));
    let guard = ResetGuard;
    let output = f();
    let stats = ACTIVE.with(|cell| cell.replace(None).unwrap_or_default());
    drop(guard);
    (output, stats)
}

fn diff_row(i: usize, ifc_type: JsString) -> EntityFingerprint<usize> {
    EntityFingerprint {
        key: format!("3fF7BVde2HUaC3X{i:07X}").into(),
        ifc_type,
        data_hash: "data".into(),
        geometry_hash: Some("geometry".into()),
        aabb: None,
        volume: None,
        components: None,
        container: None,
        reference: i,
    }
}

fn exclusions(class: &str) -> DiffOptions {
    DiffOptions {
        key: KeyDiffOptions { exclude_types: vec![class.into()], ..Default::default() },
        ..Default::default()
    }
}

#[test]
fn issue_15259_repeated_class_exclusions_do_not_allocate_per_row() {
    let snapshot = || (0..1024).map(|i| {
        diff_row(i, ["IfcWall", "IfcDoor", "IfcSlab", "IfcBeam"][i % 4].into())
    }).collect::<Vec<_>>();
    let (base, head) = (snapshot(), snapshot());
    let empty = DiffOptions::default();
    let filtered = exclusions(" ifcspace ");
    let blank = exclusions("\u{feff} ");
    let _ = diff_models_for_transport(&base, &head, &empty);
    let (unfiltered, baseline) = measure(|| diff_models_for_transport(&base, &head, &empty));
    let (result, stats) = measure(|| diff_models_for_transport(&base, &head, &filtered));
    assert_eq!(result.core.counts, unfiltered.core.counts);
    assert_eq!(result.core.counts.unchanged, base.len());
    assert_eq!(result.core.excluded_types, ["IFCSPACE"]);
    assert!(
        stats.allocs <= baseline.allocs + 64,
        "four repeated classes should add at most 64 allocation requests: unfiltered={baseline:?}, filtered={stats:?}"
    );
    let (result, stats) = measure(|| diff_models_for_transport(&base, &head, &blank));
    assert!(result.core.excluded_types.is_empty());
    assert_eq!(result.core.counts, unfiltered.core.counts);
    assert!(
        stats.allocs <= baseline.allocs + 2,
        "blank exclusions should only allocate during option normalization: unfiltered={baseline:?}, blank={stats:?}"
    );
}

#[test]
fn issue_15259_distinct_classes_keep_exclusion_memory_bounded() {
    let snapshot = || (0..4096)
        .map(|i| diff_row(i, format!("SyntheticClass{i}").into()))
        .collect::<Vec<_>>();
    let (base, head) = (snapshot(), snapshot());
    let empty = DiffOptions::default();
    let filtered = exclusions(" syntheticclass4095 ");
    let (_, baseline) = measure(|| diff_models_for_transport(&base, &head, &empty));
    let (result, stats) = measure(|| diff_models_for_transport(&base, &head, &filtered));
    let last = base.last().unwrap();
    assert_eq!(result.core.counts.unchanged, base.len() - 1);
    assert!(result.core.entries.iter().all(|entry| entry.key != last.key));
    assert!(
        stats.peak_live_bytes <= baseline.peak_live_bytes + 12 * 1024,
        "4,096 distinct raw classes should add at most 12 KiB of live allocation: unfiltered={baseline:?}, filtered={stats:?}"
    );
}

fn make_entries(count: usize, holes: usize) -> SparseCollection<PropertyEntryInput> {
    let present: Vec<PropertyEntryInput> = (0..count)
        .map(|index| PropertyEntryInput {
            name: format!("p{index:04}").into(),
            value: PropertyValue::Number(index as f64),
        })
        .collect();
    let mut collection: SparseCollection<PropertyEntryInput> = present.into();
    collection.push_holes(holes);
    collection
}

fn warm_up_static_caches() {
    let input = DataFingerprintInput {
        ifc_type: "IfcWall".into(),
        property_sets: vec![PropertySetInput {
            name: "Warm".into(),
            properties: make_entries(1, 1),
        }]
        .into(),
        quantity_sets: vec![QuantitySetInput {
            name: "Warm".into(),
            quantities: make_entries(1, 1),
        }]
        .into(),
        ..Default::default()
    };
    let _ = build_data_fingerprint(&input);
    let _ = check_property_sets(&input.property_sets, true, &mut |_| Ok::<(), ()>(()));
    let _ = check_quantity_sets(&input.quantity_sets, true, &mut |_| Ok::<(), ()>(()));
}

#[test]
fn unique_sparse_sets_without_components_skip_entry_materialization() {
    warm_up_static_caches();

    let empty_psets: SparseCollection<PropertySetInput> = vec![
        PropertySetInput { name: "Pset_Alpha".into(), properties: make_entries(0, 1) },
        PropertySetInput { name: "Pset_Beta".into(), properties: make_entries(0, 2) },
    ]
    .into();
    let populated_psets: SparseCollection<PropertySetInput> = vec![
        PropertySetInput { name: "Pset_Alpha".into(), properties: make_entries(128, 1) },
        PropertySetInput { name: "Pset_Beta".into(), properties: make_entries(128, 2) },
    ]
    .into();

    let mut empty_calls = 0usize;
    let (res_empty, stats_empty) = measure(|| {
        check_property_sets(&empty_psets, false, &mut |_| {
            empty_calls += 1;
            Ok::<(), ()>(())
        })
    });
    assert_eq!(res_empty, Ok(()));
    assert_eq!(empty_calls, 0);

    let mut pop_calls = 0usize;
    let (res_pop, stats_pop) = measure(|| {
        check_property_sets(&populated_psets, false, &mut |_| {
            pop_calls += 1;
            Ok::<(), ()>(())
        })
    });
    assert_eq!(res_pop, Ok(()));
    assert_eq!(pop_calls, 0);
    assert_eq!(
        (stats_pop.allocs, stats_pop.total_bytes),
        (stats_empty.allocs, stats_empty.total_bytes),
        "unique sparse property sets with components=false must not materialize entries: empty={stats_empty:?}, populated={stats_pop:?}"
    );

    let empty_qsets: SparseCollection<QuantitySetInput> = vec![
        QuantitySetInput { name: "Qto_Alpha".into(), quantities: make_entries(0, 1) },
        QuantitySetInput { name: "Qto_Beta".into(), quantities: make_entries(0, 2) },
    ]
    .into();
    let populated_qsets: SparseCollection<QuantitySetInput> = vec![
        QuantitySetInput { name: "Qto_Alpha".into(), quantities: make_entries(128, 1) },
        QuantitySetInput { name: "Qto_Beta".into(), quantities: make_entries(128, 2) },
    ]
    .into();

    let (res_q_empty, stats_q_empty) =
        measure(|| check_quantity_sets(&empty_qsets, false, &mut |_| Ok::<(), ()>(())));
    let (res_q_pop, stats_q_pop) =
        measure(|| check_quantity_sets(&populated_qsets, false, &mut |_| Ok::<(), ()>(())));
    assert_eq!(res_q_empty, Ok(()));
    assert_eq!(res_q_pop, Ok(()));
    assert_eq!(
        (stats_q_pop.allocs, stats_q_pop.total_bytes),
        (stats_q_empty.allocs, stats_q_empty.total_bytes),
        "unique sparse quantity sets with components=false must not materialize entries: empty={stats_q_empty:?}, populated={stats_q_pop:?}"
    );
}

#[test]
fn set_to_json_moves_owned_members_without_cloning_entries() {
    warm_up_static_caches();

    const SMALL: usize = 64;
    const LARGE: usize = 192;
    const DELTA: usize = LARGE - SMALL;

    let small_pset = DataFingerprintInput {
        ifc_type: "IfcWall".into(),
        property_sets: vec![PropertySetInput {
            name: "Pset_WallCommon".into(),
            properties: make_entries(SMALL, 0),
        }]
        .into(),
        ..Default::default()
    };
    let large_pset = DataFingerprintInput {
        ifc_type: "IfcWall".into(),
        property_sets: vec![PropertySetInput {
            name: "Pset_WallCommon".into(),
            properties: make_entries(LARGE, 0),
        }]
        .into(),
        ..Default::default()
    };

    let (hash_small, stats_small) = measure(|| build_data_fingerprint(&small_pset));
    let (hash_large, stats_large) = measure(|| build_data_fingerprint(&large_pset));
    assert_ne!(hash_small, hash_large);
    assert_eq!(hash_large.len(), 16);

    let marginal_pset_allocs = stats_large.allocs.saturating_sub(stats_small.allocs);
    assert!(
        marginal_pset_allocs <= DELTA + 16,
        "moving owned property members should allocate ~1 object vec per entry (<= {}), got {marginal_pset_allocs} (small={stats_small:?}, large={stats_large:?})",
        DELTA + 16
    );

    let small_qset = DataFingerprintInput {
        ifc_type: "IfcWall".into(),
        quantity_sets: vec![QuantitySetInput {
            name: "Qto_WallBaseQuantities".into(),
            quantities: make_entries(SMALL, 0),
        }]
        .into(),
        ..Default::default()
    };
    let large_qset = DataFingerprintInput {
        ifc_type: "IfcWall".into(),
        quantity_sets: vec![QuantitySetInput {
            name: "Qto_WallBaseQuantities".into(),
            quantities: make_entries(LARGE, 0),
        }]
        .into(),
        ..Default::default()
    };

    let (q_hash_small, q_stats_small) = measure(|| build_data_fingerprint(&small_qset));
    let (q_hash_large, q_stats_large) = measure(|| build_data_fingerprint(&large_qset));
    assert_ne!(q_hash_small, q_hash_large);

    let marginal_qset_allocs = q_stats_large.allocs.saturating_sub(q_stats_small.allocs);
    assert!(
        marginal_qset_allocs <= DELTA + 16,
        "moving owned quantity members should allocate ~1 object vec per entry (<= {}), got {marginal_qset_allocs} (small={q_stats_small:?}, large={q_stats_large:?})",
        DELTA + 16
    );
}

#[test]
fn shared_sparse_sets_with_components_avoid_cloning_member_arrays() {
    warm_up_static_caches();

    const SMALL: usize = 64;
    const LARGE: usize = 320;

    let small_psets: SparseCollection<PropertySetInput> = vec![
        PropertySetInput { name: "Shared".into(), properties: make_entries(SMALL, 1) },
        PropertySetInput { name: "Shared".into(), properties: make_entries(SMALL, 2) },
    ]
    .into();
    let large_psets: SparseCollection<PropertySetInput> = vec![
        PropertySetInput { name: "Shared".into(), properties: make_entries(LARGE, 1) },
        PropertySetInput { name: "Shared".into(), properties: make_entries(LARGE, 2) },
    ]
    .into();

    let mut small_seen = Vec::with_capacity(2);
    let (res_small, stats_small) = measure(|| {
        check_property_sets(&small_psets, true, &mut |n| {
            small_seen.push(n);
            Ok::<(), ()>(())
        })
    });
    assert_eq!(res_small, Ok(()));
    assert_eq!(small_seen.len(), 2);

    let mut large_seen = Vec::with_capacity(2);
    let (res_large, stats_large) = measure(|| {
        check_property_sets(&large_psets, true, &mut |n| {
            large_seen.push(n);
            Ok::<(), ()>(())
        })
    });
    assert_eq!(res_large, Ok(()));
    assert_eq!(large_seen.len(), 2);
    assert!(large_seen[0] > small_seen[0] && large_seen[1] > small_seen[1]);

    // Each additional entry in a set holds one `JsonValue` slot + one 2-entry
    // `JsonValue::Object` vec in `entries`. Moving `entries` into `set_to_json`
    // and extracting `member_array` keeps one live copy instead of cloning a
    // second copy while `entries` is still live.
    let delta_entries = LARGE - SMALL;
    let peak_delta = stats_large.peak_live_bytes.saturating_sub(stats_small.peak_live_bytes);
    let bytes_per_entry = peak_delta / delta_entries;
    // One live copy of `Vec<JsonValue>` + `JsonValue::Object` (~144 B/entry)
    // vs two live copies when `set_to_json` clones `members` (~256 B/entry).
    assert!(
        bytes_per_entry < 192,
        "shared sparse property set check should keep a single live member copy (<192 B/entry), got {bytes_per_entry} B/entry (small={stats_small:?}, large={stats_large:?})"
    );

    let small_qsets: SparseCollection<QuantitySetInput> = vec![
        QuantitySetInput { name: "Shared".into(), quantities: make_entries(SMALL, 1) },
        QuantitySetInput { name: "Shared".into(), quantities: make_entries(SMALL, 2) },
    ]
    .into();
    let large_qsets: SparseCollection<QuantitySetInput> = vec![
        QuantitySetInput { name: "Shared".into(), quantities: make_entries(LARGE, 1) },
        QuantitySetInput { name: "Shared".into(), quantities: make_entries(LARGE, 2) },
    ]
    .into();

    let mut q_small_seen = Vec::with_capacity(2);
    let (q_res_small, q_stats_small) = measure(|| {
        check_quantity_sets(&small_qsets, true, &mut |n| {
            q_small_seen.push(n);
            Ok::<(), ()>(())
        })
    });
    let mut q_large_seen = Vec::with_capacity(2);
    let (q_res_large, q_stats_large) = measure(|| {
        check_quantity_sets(&large_qsets, true, &mut |n| {
            q_large_seen.push(n);
            Ok::<(), ()>(())
        })
    });
    assert_eq!(q_res_small, Ok(()));
    assert_eq!(q_res_large, Ok(()));
    assert_eq!(q_small_seen.len(), 2);
    assert_eq!(q_large_seen.len(), 2);

    let q_peak_delta = q_stats_large.peak_live_bytes.saturating_sub(q_stats_small.peak_live_bytes);
    let q_bytes_per_entry = q_peak_delta / delta_entries;
    assert!(
        q_bytes_per_entry < 192,
        "shared sparse quantity set check should keep a single live member copy (<192 B/entry), got {q_bytes_per_entry} B/entry (small={q_stats_small:?}, large={q_stats_large:?})"
    );
}
