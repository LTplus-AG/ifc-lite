// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14149: the CSG failure count of structurally identical twin items (two
//! entity ids, one content) must not depend on the thread count.
//!
//! `publish_item_cache` claims each new diagnostic in the shared cache's
//! `diagnostic_claimed` set. Two twin shapes, two answers:
//!
//!  * A NON-EMPTY failing result (a torn union) is cached. Run in sequence,
//!    the second twin HITS and records nothing: total 1. Raced, both miss;
//!    claimed per item they would keep 2 (N at N threads), so a cacheable
//!    result is claimed by content alone, and the race also totals 1.
//!  * An EMPTY failing result (an unsupported boolean operand) is never
//!    cached. Each twin misses and records, in sequence or raced: total 2.
//!    Claimed by content alone, the second twin's record was retracted.
//!
//! Each case runs twin walls #10 and #20 through two routers sharing one
//! `ItemDedupCache`, first one after the other, then barrier-raced, and
//! asserts every raced iteration equals the sequential total.

use ifc_lite_core::EntityDecoder;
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

/// A difference whose first operand (`IFCSECTIONEDSPINE`) the boolean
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

fn model(items: &str) -> String {
    format!("{HEADER}{items}{FOOTER}")
}

/// The failures one router kept for its wall, by `counted`'s reasons. A tear
/// is counted once per router whatever the gate features record for it (see
/// `issue_4067_diagnostic_cache_repro::kernel_error_count`).
fn process_wall(content: &str, wall: u32, cache: &ItemDedupCache, barrier: Option<&Barrier>,
                counted: fn(&BoolFailureReason) -> bool) -> usize {
    let index = ifc_lite_core::build_entity_index(content.as_bytes());
    let mut decoder = EntityDecoder::with_index(content.as_bytes(), index);
    let mut router = GeometryRouter::with_units(content.as_bytes(), &mut decoder);
    router.enable_content_dedup_shared(cache.clone());
    let entity = decoder.decode_by_id(wall).expect("decode twin wall");
    if let Some(barrier) = barrier {
        barrier.wait();
    }
    let _ = router.process_element(&entity, &mut decoder);
    router.take_csg_failures().values().flatten().filter(|f| counted(&f.reason)).count()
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

fn sequential_total(content: &str, counted: fn(&BoolFailureReason) -> bool, per_router: fn(usize) -> usize) -> usize {
    let cache = GeometryRouter::new_dedup_cache();
    [10, 20].into_iter().map(|wall| per_router(process_wall(content, wall, &cache, None, counted))).sum()
}

/// Raced totals over `ITERATIONS` barrier-synchronised runs, one fresh cache each.
fn raced_totals(content: &str, counted: fn(&BoolFailureReason) -> bool, per_router: fn(usize) -> usize) -> Vec<usize> {
    const ITERATIONS: usize = 25;
    (0..ITERATIONS)
        .map(|_| {
            let cache = GeometryRouter::new_dedup_cache();
            let barrier = Barrier::new(2);
            std::thread::scope(|scope| {
                let handles = [10, 20].map(|wall| {
                    let (cache, barrier) = (&cache, &barrier);
                    scope.spawn(move || per_router(process_wall(content, wall, cache, Some(barrier), counted)))
                });
                handles.into_iter().map(|h| h.join().expect("twin thread panicked")).sum()
            })
        })
        .collect()
}

/// A torn union records under one reason or two depending on the gate
/// features; a router either kept its tear or did not.
fn kept(count: usize) -> usize {
    usize::from(count > 0)
}

fn raw(count: usize) -> usize {
    count
}

#[test]
fn cached_twin_failures_do_not_depend_on_the_thread_count() {
    let content = &model(TORN_UNION);
    let sequential = sequential_total(content, is_tear, kept);
    assert_eq!(sequential, 1, "in sequence the second twin hits the cache and records nothing");
    let raced = raced_totals(content, is_tear, kept);
    assert!(
        raced.iter().all(|&total| total == sequential),
        "raced cached twins must total the sequential {sequential} in every iteration: {raced:?}"
    );
}

#[test]
fn uncached_twin_failures_count_per_item_when_raced_too() {
    let content = &model(UNSUPPORTED_OPERAND);
    let sequential = sequential_total(content, is_unsupported, raw);
    assert_eq!(sequential, 2, "each twin misses an uncached result and records its own failure");
    let raced = raced_totals(content, is_unsupported, raw);
    assert!(
        raced.iter().all(|&total| total == sequential),
        "raced uncached twins must total the sequential {sequential} in every iteration: {raced:?}"
    );
}
