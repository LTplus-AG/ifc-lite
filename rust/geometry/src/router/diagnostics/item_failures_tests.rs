// SPDX-License-Identifier: MPL-2.0
//! One failure list per boolean item, whoever uses the item, and exact counts.
use super::item_failures::{ItemFailureCounts, ItemFailures};
use super::*;
use crate::{BoolFailureReason, BoolOp};
use ifc_lite_core::EntityDecoder;

/// #9 loses its cutter, a type the boolean cannot mesh, and keeps its base.
const LOST_CUTTER: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
    #3=IFCDIRECTION((0.,0.,1.));#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,2.);\
    #5=IFCEXTRUDEDAREASOLID(#4,#2,#3,3.);#6=IFCCOMPOSITECURVE((),$);\
    #7=IFCSECTIONEDSPINE(#6,(#4),(#2));#9=IFCBOOLEANRESULT(.DIFFERENCE.,#5,#7);";

fn failure(reason: BoolFailureReason) -> BoolFailure {
    BoolFailure::new(BoolOp::Difference, reason)
}

/// Mesh #9 as one product on a router of its own, and take its reports.
fn product(cache: &crate::ItemDedupCache) -> Vec<ItemFailures> {
    let mut decoder = EntityDecoder::new(LOST_CUTTER);
    let mut router = GeometryRouter::new();
    router.enable_content_dedup_shared(std::sync::Arc::clone(cache));
    let item = decoder.decode_by_id(9).unwrap();
    assert!(!router.process_representation_item(&item, &mut decoder).unwrap().is_empty());
    let ProductFailures { records, items } = router.finish_product_failures().unwrap();
    assert!(records.is_empty(), "the item's failure has one home: {records:?}");
    assert!(router.take_csg_failures().is_empty(), "the final drain leaves nothing");
    items
}

#[test]
fn a_cache_hit_shares_the_stored_failures_4083() {
    let cache = GeometryRouter::new_dedup_cache();
    let [first, second] = [product(&cache), product(&cache)];
    assert_eq!((first.len(), second.len()), (1, 1));
    assert_eq!((first[0].total(), first[0].records().len()), (1, 1));
    assert!(first[0].shares_records_with(&second[0]), "a hit must not copy the list");
}

#[test]
fn an_item_keeps_64_records_and_counts_all() {
    assert!(ItemFailures::new(Vec::new()).is_none());
    let mut records = vec![failure(BoolFailureReason::EmptyOperand); 70];
    records.push(failure(BoolFailureReason::KernelOutputInvalid));
    let item = ItemFailures::new(records).unwrap();
    assert_eq!((item.records().len(), item.total()), (64, 71));

    let mut counts = ItemFailureCounts::default();
    for id in [10, 20] {
        counts.add(id, std::slice::from_ref(&item));
    }
    let mut reasons: Vec<_> = counts.reasons().collect();
    reasons.sort_unstable();
    assert_eq!(reasons, [("EmptyOperand", 140), ("KernelOutputInvalid", 2)]);
    assert_eq!(counts.total(), 142);
}

#[test]
fn item_reports_drain_by_item_id_and_a_repeat_is_only_counted() {
    let router = GeometryRouter::new();
    let lost = |count| ItemFailures::new(vec![failure(BoolFailureReason::EmptyOperand); count]);
    for (item, count) in [(9, 1), (3, 3), (7, 2), (3, 5), (12, 4)] {
        router.report_item(item, lost(count));
    }
    router.report_item(5, None);
    assert_eq!((router.csg_failure_total(), router.csg_scope.repeated.get()), (10, 5));
    let items = router.finish_product_failures().unwrap().items;
    assert_eq!(items.iter().map(ItemFailures::total).collect::<Vec<_>>(), [3, 2, 1, 4]);
    assert_eq!(router.csg_failure_total(), 0);
}

#[test]
fn item_counts_join_the_other_failures_of_a_product() {
    let mut logs: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    logs.insert(10, vec![failure(BoolFailureReason::EmptyOperand)]);
    logs.insert(UNATTRIBUTED_PRODUCT_ID, vec![failure(BoolFailureReason::EmptyOperand)]);
    let item = ItemFailures::new(vec![failure(BoolFailureReason::KernelOutputInvalid); 3]).unwrap();
    let mut counts = ItemFailureCounts::default();
    counts.add(10, std::slice::from_ref(&item));
    counts.add(20, std::slice::from_ref(&item));
    counts.add(30, &[]);

    let diagnostics = aggregate_diagnostics(ClassificationStats::default(), &logs, &FxHashMap::default(),
        crate::rect_fast::RectFastStats::default(), 16, 0, &FxHashMap::default(), (0, Vec::new()))
        .with_item_failures(&counts, &logs);
    assert_eq!(diagnostics.total_csg_failures, 8);
    assert_eq!(diagnostics.products_with_failures, 2, "#10 failed both ways and counts once");
    let reasons: Vec<_> = diagnostics.failures_by_reason.iter().map(|r| (r.reason.as_str(), r.count)).collect();
    assert_eq!(reasons, [("KernelOutputInvalid", 6), ("EmptyOperand", 2)]);
}
