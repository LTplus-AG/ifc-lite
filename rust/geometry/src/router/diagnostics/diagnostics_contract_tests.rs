// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Split out of `router/diagnostics.rs` (module-size ratchet, #C1): the
//! `GeometryDiagnostics` contract tests, including the serde camelCase
//! key-stability guard that pins the JSON shape crossing the wasm boundary.

use super::*;
use crate::diagnostics::{BoolFailure, BoolFailureReason, BoolOp};
use crate::rect_fast::RectFastStats;

#[test]
fn issue_9268_budget_dedup_keeps_distinct_limits() {
    let router = GeometryRouter::new();
    router.record_budget_refusal(8, "logical mapped attempts", 3, 5, None);
    router.record_budget_refusal(8, "logical mapped attempts", 4, 5, None);
    router.record_budget_refusal(8, "logical mapped attempts", 3, 5, None);

    let (total, refusals) = router.take_budget_refusal_report();
    assert_eq!(total, 2);
    assert_eq!(refusals.len(), 2);
    assert_eq!(refusals.iter().map(|r| r.limit).collect::<Vec<_>>(), vec![3, 4]);
}

#[test]
fn aggregate_empty_is_all_zero() {
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &FxHashMap::default(),
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert_eq!(d.total_csg_failures, 0);
    assert_eq!(d.total_unsupported_items, 0);
    assert!(d.unsupported_items_by_type.is_empty());
    assert_eq!(d.products_with_failures, 0);
    assert!(d.failures_by_reason.is_empty());
    assert!(d.worst_hosts.is_empty());
    assert!(!d.has_issues());
}

#[test]
fn aggregate_summarizes_failures_hosts_classification_and_silent_noops() {
    let mut csg: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    csg.insert(
        5,
        vec![BoolFailure::new(BoolOp::Difference, BoolFailureReason::DifferenceEmptiedHost)],
    );
    csg.insert(
        7,
        vec![
            BoolFailure::new(BoolOp::Difference, BoolFailureReason::DifferenceEmptiedHost),
            BoolFailure::new(BoolOp::Difference, BoolFailureReason::KernelOutputInvalid),
        ],
    );

    let mut hosts: FxHashMap<u32, HostOpeningDiagnostic> = FxHashMap::default();
    // A FAILED host (also unchanged tris) — must NOT be counted as a silent
    // no-op because it recorded an explicit failure.
    hosts.insert(
        7,
        HostOpeningDiagnostic {
            host_type: "IfcWallStandardCase".into(),
            csg_failure_count: 2,
            first_failure_label: Some("DifferenceEmptiedHost".into()),
            tris_before: Some(120),
            tris_after: Some(120),
            rect_boxes_processed: 1,
            host_bounds: Some(((0.0, 0.0, 0.0), (1.0, 2.0, 3.0))),
            ..Default::default()
        },
    );
    // A TRUE silent no-op host: rect cutters ran, tris unchanged, NO failure.
    hosts.insert(
        9,
        HostOpeningDiagnostic {
            host_type: "IfcSlab".into(),
            csg_failure_count: 0,
            tris_before: Some(50),
            tris_after: Some(50),
            rect_boxes_processed: 2,
            ..Default::default()
        },
    );

    let cls = ClassificationStats { rectangular: 3, diagonal: 1, non_rectangular: 0 };
    let rf = RectFastStats { fired: 2, openings_cut: 4, ..Default::default() };

    let d = aggregate_diagnostics(cls, &csg, &hosts, rf, 16, 0, &FxHashMap::default(), (0, Vec::new()));
    assert_eq!(d.total_csg_failures, 3);
    assert_eq!(d.products_with_failures, 2);
    assert_eq!(d.hosts_with_openings, 2);
    assert_eq!(d.classification.total, 4);
    assert_eq!(d.classification.rectangular, 3);
    // Only host 9 (clean, unchanged tris) counts; host 7 failed, so it is NOT
    // a silent no-op.
    assert_eq!(d.silent_no_ops, 1);
    // The public triangle-only producer keeps the previous wire contract.
    let legacy = serde_json::to_value(&d).unwrap();
    assert_eq!(legacy["schemaVersion"], 5);
    assert_eq!(legacy["silentNoOps"], 1);
    assert_eq!(d.rect_fast.fired, 2);
    // Sorted desc by count: DifferenceEmptiedHost=2 then KernelOutputInvalid=1.
    assert_eq!(d.failures_by_reason[0].reason, "DifferenceEmptiedHost");
    assert_eq!(d.failures_by_reason[0].count, 2);
    assert_eq!(d.worst_hosts.len(), 1);
    assert_eq!(d.worst_hosts[0].product_id, 7);
    assert_eq!(d.worst_hosts[0].csg_failures, 2);
    // bbox/triangle_count (#C1) thread through from the host diagnostic's
    // captured cut effect (tris_after wins over tris_before when both are set).
    let bbox = d.worst_hosts[0].bbox.expect("host_bounds captured");
    assert_eq!(bbox.min, [0.0, 0.0, 0.0]);
    assert_eq!(bbox.max, [1.0, 2.0, 3.0]);
    assert_eq!(d.worst_hosts[0].triangle_count, Some(120));
    assert!(d.has_issues());
}

#[test]
fn worst_host_triangle_count_falls_back_to_tris_before_when_no_cut_ran() {
    // A host that failed before any void cut effect was recorded (tris_after
    // never set) should still report tris_before — the un-cut mesh is what
    // actually renders in that case.
    let mut hosts: FxHashMap<u32, HostOpeningDiagnostic> = FxHashMap::default();
    hosts.insert(
        3,
        HostOpeningDiagnostic {
            host_type: "IfcSlab".into(),
            csg_failure_count: 1,
            first_failure_label: Some("EmptyOperand".into()),
            tris_before: Some(80),
            tris_after: None,
            ..Default::default()
        },
    );
    let mut csg: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    csg.insert(3, vec![BoolFailure::new(BoolOp::Difference, BoolFailureReason::EmptyOperand)]);
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &csg,
        &hosts,
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert_eq!(d.worst_hosts[0].triangle_count, Some(80));
    assert!(d.worst_hosts[0].bbox.is_none());
}

#[test]
fn serializes_camelcase_keys_matching_the_ts_contract() {
    // Guard the serde rename_all against drift from the @ifc-lite/geometry
    // GeometryDiagnostics TS interface. The wasm getter uses the same renames
    // via serde-wasm-bindgen, so this JSON key set is what crosses to JS.
    let mut hosts: FxHashMap<u32, HostOpeningDiagnostic> = FxHashMap::default();
    hosts.insert(
        7,
        HostOpeningDiagnostic {
            host_type: "IfcWall".into(),
            csg_failure_count: 1,
            first_failure_label: Some("KernelError".into()),
            tris_before: Some(40),
            tris_after: Some(36),
            host_bounds: Some(((-1.0, -1.0, 0.0), (1.0, 1.0, 3.0))),
            ..Default::default()
        },
    );
    let mut csg: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    csg.insert(7, vec![BoolFailure::new(BoolOp::Difference, BoolFailureReason::KernelOutputInvalid)]);
    let mut unsupported: FxHashMap<String, u64> = FxHashMap::default();
    unsupported.insert("IfcSectionedSpine".to_string(), 3);
    let d = aggregate_diagnostics(
        ClassificationStats { rectangular: 1, ..Default::default() },
        &csg,
        &hosts,
        RectFastStats::default(),
        16,
        0,
        &unsupported,
        (0, Vec::new()),
    );
    assert_eq!(d.total_unsupported_items, 3);
    assert_eq!(d.unsupported_items_by_type[0].reason, "IfcSectionedSpine");
    assert_eq!(d.unsupported_items_by_type[0].count, 3);
    let v = serde_json::to_value(&d).expect("serializes");
    for key in [
        "totalCsgFailures",
        "productsWithFailures",
        "hostsWithOpenings",
        "classification",
        "failuresByReason",
        "silentNoOps",
        "rectFast",
        "worstHosts",
        "oversizedRefDrops",
        "totalUnsupportedItems",
        "unsupportedItemsByType",
    ] {
        assert!(v.get(key).is_some(), "missing top-level key {key}");
    }
    assert!(v["classification"].get("nonRectangular").is_some());
    assert!(v["rectFast"].get("deferHostNotBox").is_some());
    let wh = &v["worstHosts"][0];
    for key in [
        "productId",
        "ifcType",
        "openings",
        "csgFailures",
        "firstFailureLabel",
        "bbox",
        "triangleCount",
    ] {
        assert!(wh.get(key).is_some(), "missing worstHosts key {key}");
    }
    assert!(wh["bbox"].get("min").is_some() && wh["bbox"].get("max").is_some());
    let fr = &v["failuresByReason"][0];
    assert!(fr.get("reason").is_some() && fr.get("count").is_some());
}

/// RED for issue #3752: `oversized_ref_drops` must pass through
/// `aggregate_diagnostics` unchanged and must NOT be swallowed by
/// `is_empty`'s all-zero gate — a model whose ONLY diagnostic-worthy event is
/// a refused oversized reference must still be surfaced, not suppressed.
#[test]
fn oversized_ref_drops_passes_through_and_defeats_is_empty() {
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &FxHashMap::default(),
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        3,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert_eq!(d.oversized_ref_drops, 3);
    assert!(
        !d.is_empty(),
        "a nonzero oversized_ref_drops must defeat is_empty so the diagnostics object is attached"
    );
}

/// Control: zero refusals is genuinely empty (all other fields already zero).
#[test]
fn zero_oversized_ref_drops_stays_empty() {
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &FxHashMap::default(),
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert!(d.is_empty());
}

#[test]
fn schema_version_round_trips_and_defaults() {
    let d = GeometryDiagnostics::default();
    assert_eq!(d.schema_version, GEOMETRY_DIAGNOSTICS_SCHEMA_VERSION);
    let json = serde_json::to_string(&d).unwrap();
    assert!(
        json.contains("\"schemaVersion\":7"),
        "serialized unconditionally: {json}"
    );
    let back: GeometryDiagnostics = serde_json::from_str(&json).unwrap();
    assert_eq!(back.schema_version, GEOMETRY_DIAGNOSTICS_SCHEMA_VERSION);
    // A pre-versioned producer (field absent) deserializes to 0, distinguishable.
    let legacy: GeometryDiagnostics =
        serde_json::from_str(&json.replace("\"schemaVersion\":7,", "")).unwrap();
    assert_eq!(legacy.schema_version, 0);
}

/// A `WorstHost` field the TypeScript mirrors declare as `field?: T` must be
/// ABSENT from the JSON when it is `None`, not present as an explicit `null`.
///
/// The two are different wire states and `?:` means absent: an HTTP consumer
/// doing `if (h.triangleCount !== undefined) h.triangleCount.toLocaleString()`
/// typechecks and then throws on a `null`. The wasm boundary hid this because
/// `serde_wasm_bindgen` writes `None` as `undefined`; `serde_json`, which is
/// what the server response goes through, writes it as `null`.
///
/// Both directions are asserted, so "always skip" fails this test too.
#[test]
fn worst_host_optional_fields_are_omitted_when_none_and_present_when_some() {
    let none = WorstHost {
        product_id: 1,
        ifc_type: "IfcWall".to_string(),
        openings: 2,
        csg_failures: 1,
        first_failure_label: None,
        bbox: None,
        triangle_count: None,
    };
    let obj = serde_json::to_value(&none).unwrap();
    let obj = obj.as_object().expect("serializes to a JSON object");
    for key in ["firstFailureLabel", "bbox", "triangleCount"] {
        assert!(
            !obj.contains_key(key),
            "`{key}` must be absent when None, not null: {obj:?}"
        );
    }

    let some = WorstHost {
        first_failure_label: Some("difference_emptied_host".to_string()),
        bbox: Some(HostBbox { min: [0.0, 0.0, 0.0], max: [1.0, 2.0, 3.0] }),
        triangle_count: Some(42),
        ..none
    };
    let obj = serde_json::to_value(&some).unwrap();
    let obj = obj.as_object().expect("serializes to a JSON object");
    for key in ["firstFailureLabel", "bbox", "triangleCount"] {
        assert!(
            obj.contains_key(key),
            "`{key}` must be present when Some: {obj:?}"
        );
    }
    assert_eq!(obj["triangleCount"], serde_json::json!(42));

    // A legacy payload that still writes explicit nulls stays readable.
    let legacy = serde_json::json!({
        "productId": 1, "ifcType": "IfcWall", "openings": 2, "csgFailures": 1,
        "firstFailureLabel": null, "bbox": null, "triangleCount": null,
    });
    let back: WorstHost = serde_json::from_value(legacy).unwrap();
    assert!(back.bbox.is_none() && back.triangle_count.is_none());
}

#[test]
fn the_unattributed_bucket_counts_in_the_totals_but_is_not_a_product() {
    // One real host plus one record swept in with no owner (a boolean
    // processor's own log, or PENDING_MAPPED_BOOL_FAILURES). Id 0 is not a
    // valid express id, so reporting it as a product would tell the user
    // "2 products failed" for a model where one product failed and one failure
    // has an unknown owner.
    let mut csg: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    csg.insert(
        42,
        vec![BoolFailure::new(BoolOp::Difference, BoolFailureReason::DifferenceEmptiedHost)],
    );
    csg.insert(
        UNATTRIBUTED_PRODUCT_ID,
        vec![BoolFailure::new(
            BoolOp::Unknown,
            BoolFailureReason::UnsupportedOperand("IfcSectionedSpine".to_string()),
        )],
    );

    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &csg,
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );

    assert_eq!(d.products_with_failures, 1, "the synthetic bucket is not a product");
    assert_eq!(d.total_csg_failures, 2, "but its records still count as failures");
    let reasons: Vec<&str> = d.failures_by_reason.iter().map(|r| r.reason.as_str()).collect();
    assert!(
        reasons.contains(&"UnsupportedOperand"),
        "and still appear in the reason breakdown: {reasons:?}"
    );
}

#[test]
fn an_unattributed_only_pass_reports_zero_products_and_still_has_issues() {
    // The boundary the count must not round the wrong way: failures exist, no
    // product owns them. `has_issues` must still fire, or the pass would look
    // clean to every caller that gates on it.
    let mut csg: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    csg.insert(
        UNATTRIBUTED_PRODUCT_ID,
        vec![BoolFailure::new(BoolOp::Union, BoolFailureReason::EmptyOperand)],
    );
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &csg,
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert_eq!(d.products_with_failures, 0);
    assert_eq!(d.total_csg_failures, 1);
    assert!(d.has_issues(), "an unowned failure is still a failure");
    assert!(!d.is_empty(), "and must not be skipped as an empty diagnostic");
}

/// RED for the #3691 counter, mirroring #3752's pair above: a model whose ONLY
/// diagnostic-worthy event is a dropped representation item must still be
/// surfaced. `is_empty()` gates whether `processor/mod.rs` attaches the
/// diagnostics object at all — `(!diag.is_empty()).then_some(diag)` — so
/// deleting the `total_unsupported_items == 0` arm does not merely loosen a
/// predicate, it throws the whole object away on exactly the models this
/// counter was added for. Nothing failed when that arm was deleted.
#[test]
fn unsupported_items_pass_through_and_defeat_is_empty() {
    let mut unsupported: FxHashMap<String, u64> = FxHashMap::default();
    unsupported.insert("IfcGeometricSet".to_string(), 2);
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &FxHashMap::default(),
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &unsupported,
        (0, Vec::new()),
    );
    assert_eq!(d.total_unsupported_items, 2);
    assert_eq!(d.unsupported_items_by_type[0].reason, "IfcGeometricSet");
    assert!(
        !d.is_empty(),
        "a nonzero total_unsupported_items must defeat is_empty, or processor/mod.rs drops the \
         diagnostics object and the drop is invisible again"
    );
}

/// Control: no dropped items is genuinely empty, so the arm above cannot be
/// satisfied by making `is_empty` always false.
#[test]
fn zero_unsupported_items_stays_empty() {
    let d = aggregate_diagnostics(
        ClassificationStats::default(),
        &FxHashMap::default(),
        &FxHashMap::default(),
        RectFastStats::default(),
        16,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert!(d.is_empty());
}

/// ROUTER-37 (#8385 X3), end to end through the void gateway: a host whose
/// openings are an undecodable id and a body-less opening is left uncut, and
/// both openings reach `GeometryDiagnostics` as dropped items (keyed by the
/// declared `RelatedOpeningElement` type and by the opening's own type), so the
/// object is attached and reports issues. No new wire field: the channel is
/// `unsupported_items_by_type`.
#[test]
fn unmeshable_openings_reach_geometry_diagnostics_as_dropped_items() {
    const SOURCE: &str = "#10=IFCBLOCK($,2.,3.,4.);
#1=IFCWALL('host',$,$,$,$,$,#2,$);
#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));
#3=IFCSHAPEREPRESENTATION($,'Body','CSG',(#10));
#22=IFCOPENINGELEMENT('no-body',$,$,$,$,$,$,$);";
    let router = GeometryRouter::new();
    let mut decoder = ifc_lite_core::EntityDecoder::new(SOURCE);
    let host = decoder.decode_by_id(1).unwrap();
    let voids: FxHashMap<u32, Vec<u32>> = [(1, vec![999, 22, 22])].into_iter().collect();
    let mesh = router.process_element_with_voids(&host, &mut decoder, &voids).unwrap();
    assert!(!mesh.is_empty(), "no cutter, so the host is kept uncut");
    let d = aggregate_diagnostics(
        router.take_classification_stats(),
        &router.take_csg_failures(),
        &router.take_host_opening_diagnostics(),
        RectFastStats::default(),
        16,
        0,
        &router.take_unsupported_items(),
        (0, Vec::new()),
    );
    assert_eq!(d.total_unsupported_items, 2, "once per opening: {:?}", d.unsupported_items_by_type);
    let by_type: Vec<_> = d.unsupported_items_by_type.iter().map(|r| (r.reason.as_str(), r.count)).collect();
    assert_eq!(by_type, [("IfcFeatureElementSubtraction", 1), ("IfcOpeningElement", 1)]);
    assert_eq!(d.classification.total, 0);
    assert!(d.has_issues() && !d.is_empty(), "the drop must not be skipped as an empty diagnostic");
}

/// The runtime half of `OpeningDiagnostic`'s field-list guard.
///
/// The compile-time half is the destructuring pattern beside the struct in
/// `diagnostics_recording.rs`. This half exists because the revert-oracle reverts
/// production files WHOLESALE: that takes the pattern with it, so a compile guard
/// alone leaves nothing to observe and the oracle scores INCONCLUSIVE instead of
/// RED. The rule is that the revert must remove the guard and leave an assertion
/// STANDING.
///
/// That rule is why this asserts on `size_of` and never CONSTRUCTS an
/// `OpeningDiagnostic`. A `format!("{d:?}")` assertion would be strictly
/// stronger — it sees renames, reorders and zero-sized fields, which this does
/// not — but building the value needs an exhaustive struct literal, and under
/// revert that literal is `error[E0063]: missing field`, which puts the whole
/// test file back into load-failure and the verdict back to INCONCLUSIVE.
/// Measured, not assumed: the `Debug` variant scored INCONCLUSIVE where this one
/// scores OBSERVED. A guard that cannot be scored protects nothing.
///
/// THIS IS NOT THE PRIMARY GUARD, and it is weaker than it looks: it is blind to
/// a zero-sized field, to one that fits the struct's 3 bytes of padding, to a
/// rename and to a same-width type swap. The destructuring pattern catches all
/// of those, and it is what makes someone stop and read. Do not update the
/// mirror to make a failure go away: drop the field, or raise `majorOffset` in
/// `rust-major-offset.json` and update both halves in the same commit.
#[test]
fn opening_diagnostic_field_list_is_pinned() {
    struct ExpectedShape {
        _opening_id: u32,
        _kind: OpeningKindDiag,
        _vertex_count: usize,
    }
    assert_eq!(
        core::mem::size_of::<OpeningDiagnostic>(),
        core::mem::size_of::<ExpectedShape>(),
        "OpeningDiagnostic changed size, so its field list moved. A new field of \
         any visibility is a MAJOR semver break on a crate-root re-exported struct \
         that is not #[non_exhaustive] (#4192)."
    );
}

/// #9268 review: the aggregate takes the router's refusal report as a required
/// argument, so no caller of this public function can drop refusals.
#[test]
fn issue_9268_aggregate_carries_the_refusal_report_it_is_given() {
    let refusal = super::BudgetRefusal {
        budget: "logical mapped attempts".into(), limit: 3, reached: 4, source_id: 8,
        product_id: Some(25), product_type: Some("IfcWall".into()), global_id: None,
    };
    let d = aggregate_diagnostics(ClassificationStats::default(), &FxHashMap::default(), &FxHashMap::default(),
        crate::rect_fast::RectFastStats::default(), 16, 0, &FxHashMap::default(), (40, vec![refusal.clone()]));
    assert_eq!((d.total_budget_refusals, d.budget_refusals), (40, vec![refusal]));
    let only_refusals = aggregate_diagnostics(ClassificationStats::default(), &FxHashMap::default(), &FxHashMap::default(),
        crate::rect_fast::RectFastStats::default(), 16, 0, &FxHashMap::default(), (1, Vec::new()));
    assert!(!only_refusals.is_empty(), "a load with only budget refusals still reports");
}
