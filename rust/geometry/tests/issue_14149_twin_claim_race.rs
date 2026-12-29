// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14149: the CSG failure count of structurally identical twin items (two
//! entity ids, one content) must not depend on the thread count, the element
//! order, or which element's CSG budget happened to trip.
//!
//! Every product reports each of its failing items once, whether it meshed the
//! item or found it in the shared cache (#4083). So twins always total 2:
//!
//!  * A NON-EMPTY failing result (a torn union) is cached. Run in sequence,
//!    the second twin HITS and reports the failures stored with the mesh.
//!    Raced, both miss and each records its own.
//!  * The same holds when one twin's element has spent its CSG budget, so that
//!    its result is not cached and may even come back EMPTY (a tripped
//!    intersection).
//!  * An EMPTY failing result (an unsupported first operand) is never cached.
//!    Each twin misses and records.
//!  * One product that reaches the SAME item again adds no second report.
//!
//! Each case runs twin walls through routers sharing one `ItemDedupCache`,
//! one after the other (in both orders where order can matter), then
//! barrier-raced, and asserts every total agrees.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::budget;
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter, ItemDedupCache};
use std::sync::Barrier;

const HEADER: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('14149 twin claim race'),'2;1');
FILE_NAME('t.ifc','2026-12-19T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6h',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('1Twin14149RaceWall01',$,'Wall 1',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#170));
#20=IFCWALL('2Twin14149RaceWall02',$,'Wall 2',$,$,#21,#22,$,$);
#21=IFCLOCALPLACEMENT($,#5);
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#23=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#270));
"#;

const FOOTER: &str = "ENDSEC;\nEND-ISO-10303-21;\n";

/// `issue_4067_diagnostic_cache_repro`'s open-box union: a unit cube missing
/// its top face, unioned with an overlapping box. Twins #170 and #270 are the
/// same `IFCBOOLEANRESULT` content over the same operands; the result is a
/// non-empty torn mesh, so it is cached.
const TORN_UNION: &str = r#"#100=IFCCARTESIANPOINT((0.,0.,0.));
#101=IFCCARTESIANPOINT((1.,0.,0.));
#102=IFCCARTESIANPOINT((1.,1.,0.));
#103=IFCCARTESIANPOINT((0.,1.,0.));
#104=IFCCARTESIANPOINT((0.,0.,1.));
#105=IFCCARTESIANPOINT((1.,0.,1.));
#106=IFCCARTESIANPOINT((1.,1.,1.));
#107=IFCCARTESIANPOINT((0.,1.,1.));
#110=IFCPOLYLOOP((#100,#103,#102,#101));
#111=IFCPOLYLOOP((#100,#101,#105,#104));
#112=IFCPOLYLOOP((#101,#102,#106,#105));
#113=IFCPOLYLOOP((#102,#103,#107,#106));
#114=IFCPOLYLOOP((#103,#100,#104,#107));
#120=IFCFACEOUTERBOUND(#110,.T.);
#121=IFCFACEOUTERBOUND(#111,.T.);
#122=IFCFACEOUTERBOUND(#112,.T.);
#123=IFCFACEOUTERBOUND(#113,.T.);
#124=IFCFACEOUTERBOUND(#114,.T.);
#130=IFCFACE((#120));
#131=IFCFACE((#121));
#132=IFCFACE((#122));
#133=IFCFACE((#123));
#134=IFCFACE((#124));
#140=IFCCLOSEDSHELL((#130,#131,#132,#133,#134));
#150=IFCFACETEDBREP(#140);
#161=IFCCARTESIANPOINT((0.5,0.5,0.5));
#160=IFCAXIS2PLACEMENT3D(#161,$,$);
#162=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,1.0);
#163=IFCDIRECTION((0.,0.,1.));
#164=IFCEXTRUDEDAREASOLID(#162,#160,#163,1.0);
#170=IFCBOOLEANRESULT(.UNION.,#150,#164);
#270=IFCBOOLEANRESULT(.UNION.,#150,#164);
"#;

/// A difference whose FIRST operand (`IFCSECTIONEDSPINE`) the boolean
/// dispatch cannot mesh: an empty result, never cached.
const UNSUPPORTED_OPERAND: &str = r#"#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,0.3);
#15=IFCDIRECTION((0.,0.,1.));
#16=IFCCOMPOSITECURVE((),$);
#17=IFCSECTIONEDSPINE(#16,(#14),(#5));
#18=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.2);
#19=IFCEXTRUDEDAREASOLID(#18,#5,#15,1.0);
#170=IFCBOOLEANRESULT(.DIFFERENCE.,#17,#19);
#270=IFCBOOLEANRESULT(.DIFFERENCE.,#17,#19);
"#;

/// A difference whose SECOND operand (`IFCSECTIONEDSPINE`) the boolean
/// dispatch cannot mesh: the uncut base extrusion comes back, a NON-EMPTY
/// failing result, cached unless the element's CSG budget has tripped.
const UNSUPPORTED_CUTTER: &str = r#"#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,0.3);
#15=IFCDIRECTION((0.,0.,1.));
#16=IFCCOMPOSITECURVE((),$);
#17=IFCSECTIONEDSPINE(#16,(#14),(#5));
#19=IFCEXTRUDEDAREASOLID(#14,#5,#15,3.0);
#170=IFCBOOLEANRESULT(.DIFFERENCE.,#19,#17);
#270=IFCBOOLEANRESULT(.DIFFERENCE.,#19,#17);
"#;

/// An INTERSECTION of the unsupported-cutter difference (#180) with a box:
/// a non-empty result normally, but EMPTY once the element's CSG budget has
/// tripped (a tripped intersection bails to nothing). Emptiness alone thus
/// varies with the budget, so it cannot decide the claim on its own.
const NESTED_INTERSECTION: &str = r#"#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,0.3);
#15=IFCDIRECTION((0.,0.,1.));
#16=IFCCOMPOSITECURVE((),$);
#17=IFCSECTIONEDSPINE(#16,(#14),(#5));
#19=IFCEXTRUDEDAREASOLID(#14,#5,#15,3.0);
#180=IFCBOOLEANRESULT(.DIFFERENCE.,#19,#17);
#181=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,1.0);
#182=IFCEXTRUDEDAREASOLID(#181,#5,#15,1.0);
#170=IFCBOOLEANRESULT(.INTERSECTION.,#180,#182);
#270=IFCBOOLEANRESULT(.INTERSECTION.,#180,#182);
"#;

fn model(items: &str) -> String {
    format!("{HEADER}{items}{FOOTER}")
}

/// One router's run: the wall it meshes, and whether its element's CSG
/// budget is already spent when it starts.
#[derive(Clone, Copy)]
struct Job {
    wall: u32,
    tripped: bool,
}

const fn job(wall: u32) -> Job {
    Job { wall, tripped: false }
}

const fn tripped(wall: u32) -> Job {
    Job { wall, tripped: true }
}

/// The failures one router kept for its wall, by `counted`'s reasons.
fn process_wall(content: &str, job: Job, cache: &ItemDedupCache, barrier: Option<&Barrier>,
                counted: fn(&BoolFailureReason) -> bool) -> usize {
    process_wall_mesh(content, job, cache, barrier, counted).0
}

/// [`process_wall`], also returning whether the wall's mesh came out empty.
fn process_wall_mesh(content: &str, job: Job, cache: &ItemDedupCache, barrier: Option<&Barrier>,
                     counted: fn(&BoolFailureReason) -> bool) -> (usize, bool) {
    let index = ifc_lite_core::build_entity_index(content.as_bytes());
    let mut decoder = EntityDecoder::with_index(content.as_bytes(), index);
    let mut router = GeometryRouter::with_units(content.as_bytes(), &mut decoder);
    router.enable_content_dedup_shared(cache.clone());
    let entity = decoder.decode_by_id(job.wall).expect("decode twin wall");
    // A spent element budget, as `issue_7688_subtract_budget` spends it: the
    // scope is this thread's and ends with this run.
    let _element = job.tripped.then(|| {
        let scope = budget::enter_element();
        let cap = budget::element_cap().expect("the default element cap is bounded");
        for _ in 0..cap {
            budget::note_escalation();
        }
        assert!(budget::tripped(), "precondition: the element budget is spent");
        scope
    });
    if let Some(barrier) = barrier {
        barrier.wait();
    }
    let empty = router.process_element(&entity, &mut decoder).map_or(true, |mesh| mesh.positions.is_empty());
    (router.take_csg_failures().values().flatten().filter(|f| counted(&f.reason)).count(), empty)
}

fn is_tear(reason: &BoolFailureReason) -> bool {
    matches!(
        reason,
        BoolFailureReason::KernelError(_)
            | BoolFailureReason::OpenTopologyRejected
            | BoolFailureReason::NonManifoldRejected { .. }
    )
}

fn is_unsupported(reason: &BoolFailureReason) -> bool {
    matches!(reason, BoolFailureReason::UnsupportedOperand(_))
}

fn any_failure(_: &BoolFailureReason) -> bool {
    true
}

/// A torn union records under one reason or two depending on the gate
/// features (see `issue_4067_diagnostic_cache_repro::kernel_error_count`); a
/// router either kept its tear or did not.
fn kept(count: usize) -> usize {
    usize::from(count > 0)
}

fn raw(count: usize) -> usize {
    count
}

/// How a case counts: which failures, and how one router's count folds.
#[derive(Clone, Copy)]
struct Count {
    counted: fn(&BoolFailureReason) -> bool,
    per_router: fn(usize) -> usize,
}

const TEARS: Count = Count { counted: is_tear, per_router: kept };
const UNSUPPORTED: Count = Count { counted: is_unsupported, per_router: raw };
const ALL: Count = Count { counted: any_failure, per_router: raw };

/// `jobs` one after the other, in order, over one fresh cache.
fn sequential_total(content: &str, jobs: [Job; 2], count: Count) -> usize {
    let cache = GeometryRouter::new_dedup_cache();
    jobs.into_iter().map(|job| (count.per_router)(process_wall(content, job, &cache, None, count.counted))).sum()
}

/// Totals over `ITERATIONS` barrier-synchronised races of `jobs`, one fresh
/// cache each.
fn raced_totals(content: &str, jobs: [Job; 2], count: Count) -> Vec<usize> {
    const ITERATIONS: usize = 25;
    (0..ITERATIONS)
        .map(|_| {
            let cache = GeometryRouter::new_dedup_cache();
            let barrier = Barrier::new(2);
            std::thread::scope(|scope| {
                let handles = jobs.map(|job| {
                    let (cache, barrier) = (&cache, &barrier);
                    scope.spawn(move || (count.per_router)(process_wall(content, job, cache, Some(barrier), count.counted)))
                });
                handles.into_iter().map(|h| h.join().expect("twin thread panicked")).sum()
            })
        })
        .collect()
}

fn assert_races_match(content: &str, jobs: [Job; 2], count: Count, sequential: usize, what: &str) {
    let raced = raced_totals(content, jobs, count);
    assert!(
        raced.iter().all(|&total| total == sequential),
        "{what}: every raced iteration must total the sequential {sequential}: {raced:?}"
    );
}

#[test]
fn cached_twin_failures_do_not_depend_on_the_thread_count() {
    let content = &model(TORN_UNION);
    let twins = [job(10), job(20)];
    let sequential = sequential_total(content, twins, TEARS);
    assert_eq!(
        sequential, 2,
        "in sequence the second twin hits the cache and still reports"
    );
    assert_races_match(content, twins, TEARS, sequential, "raced cached twins");
}

/// One twin's element has spent its budget, so its non-empty result is not
/// cached. Both orders and the race must agree.
#[test]
fn a_tripped_twin_does_not_change_the_count() {
    let content = &model(UNSUPPORTED_CUTTER);
    let tripped_first = sequential_total(content, [tripped(10), job(20)], ALL);
    let tripped_last = sequential_total(content, [job(20), tripped(10)], ALL);
    assert_eq!(tripped_first, 2, "the second twin records its own");
    assert_eq!(tripped_last, tripped_first, "element order must not change the count");
    assert_races_match(content, [tripped(10), job(20)], ALL, tripped_first, "raced mixed twins");
}

/// The twin's result is non-empty untripped and EMPTY tripped. Tripped-first,
/// tripped-last and raced must agree.
#[test]
fn a_twin_emptied_by_its_tripped_budget_does_not_change_the_count() {
    let content = &model(NESTED_INTERSECTION);
    let fresh = GeometryRouter::new_dedup_cache;
    assert!(!process_wall_mesh(content, job(10), &fresh(), None, any_failure).1, "precondition: untripped, non-empty");
    assert!(process_wall_mesh(content, tripped(10), &fresh(), None, any_failure).1, "precondition: tripped, empty");
    let tripped_first = sequential_total(content, [tripped(10), job(20)], ALL);
    let tripped_last = sequential_total(content, [job(20), tripped(10)], ALL);
    assert_eq!(tripped_first, 2, "the untripped twin records its own");
    assert_eq!(tripped_last, tripped_first, "element order must not change the count");
    assert_races_match(content, [tripped(10), job(20)], ALL, tripped_first, "raced emptied twins");
}

#[test]
fn uncached_twin_failures_count_per_item_when_raced_too() {
    let content = &model(UNSUPPORTED_OPERAND);
    let twins = [job(10), job(20)];
    let sequential = sequential_total(content, twins, UNSUPPORTED);
    assert_eq!(sequential, 2, "each twin misses an uncached result and records its own failure");
    assert_races_match(content, twins, UNSUPPORTED, sequential, "raced uncached twins");
}

/// The SAME item in two products, each on its own router: one report each, in
/// sequence or raced. The torn union is a cache hit for the second product, the
/// unsupported operand is not.
#[test]
fn an_item_shared_by_two_products_counts_for_each() {
    for (items, count) in [(TORN_UNION, TEARS), (UNSUPPORTED_OPERAND, UNSUPPORTED)] {
        let content = &model(items);
        let same = [job(10), job(10)];
        let sequential = sequential_total(content, same, count);
        assert_eq!(sequential, 2, "each product reports the item");
        assert_races_match(
            content,
            same,
            count,
            sequential,
            "raced products of one item",
        );
    }
}

/// One product that reaches the same item twice before its drain, as a strategy
/// retry does, reports it once, whether the second walk hits the cache or not.
/// After the drain the router serves the next product, which reports again.
#[test]
fn an_item_met_twice_by_one_product_counts_once() {
    for (items, count) in [(TORN_UNION, TEARS), (UNSUPPORTED_OPERAND, UNSUPPORTED)] {
        let content = model(items);
        let index = ifc_lite_core::build_entity_index(content.as_bytes());
        let mut decoder = EntityDecoder::with_index(content.as_bytes(), index);
        let mut router = GeometryRouter::with_units(content.as_bytes(), &mut decoder);
        router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
        let wall = decoder.decode_by_id(10).unwrap();
        let mut drained = [0; 2];
        for total in &mut drained {
            let _ = router.process_element(&wall, &mut decoder);
            let once = router.csg_failure_total();
            let _ = router.process_element(&wall, &mut decoder);
            assert_eq!(
                router.csg_failure_total(),
                once,
                "the second walk adds no record"
            );
            let failures = router.take_csg_failures();
            let counted = failures
                .values()
                .flatten()
                .filter(|f| (count.counted)(&f.reason))
                .count();
            *total = (count.per_router)(counted);
        }
        assert_eq!(drained, [1, 1], "each product reports the item once");
    }
}

/// #14192: a parent product holds a report for #170. A nested product that
/// meets the item too reports it for itself and must not take the parent's
/// report away. An abandoned parent leaves its report for explicit diagnostics.
#[test]
fn a_nested_drain_cannot_take_a_parents_item_report() {
    for publish in [true, false] {
        let content = model(UNSUPPORTED_OPERAND);
        let index = ifc_lite_core::build_entity_index(content.as_bytes());
        let mut decoder = EntityDecoder::with_index(content.as_bytes(), index);
        let mut router = GeometryRouter::with_units(content.as_bytes(), &mut decoder);
        router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
        let wall = decoder.decode_by_id(10).unwrap();
        router.with_product_csg_scope(|| {
            let _ = router.process_element(&wall, &mut decoder);
            router.with_product_csg_scope(|| {
                let _ = router.process_element(&wall, &mut decoder);
                let nested = router.finish_product_csg_failures().unwrap();
                assert_eq!(nested.values().flatten().count(), 1);
            });
            // Cut-cache admission peeks here without draining the parent.
            assert_eq!(router.csg_failure_total(), 1);
            if publish {
                let reports = router.finish_product_csg_failures().unwrap();
                assert_eq!(
                    reports[&ifc_lite_geometry::UNATTRIBUTED_PRODUCT_ID].len(),
                    1
                );
            }
        });
        assert!(router.take_csg_failures_checked().unwrap().is_empty());
        assert_eq!(
            router.take_csg_failures().values().flatten().count(),
            usize::from(!publish)
        );
        assert!(router.take_csg_failures().is_empty());
    }
}
