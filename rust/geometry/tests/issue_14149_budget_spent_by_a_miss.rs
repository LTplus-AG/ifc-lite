// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14149: whether a twin's element trips can itself depend on scheduling,
//! so the diagnostic claim must not depend on the trip state at all.
//!
//! Twin walls #10 and #20 each carry two items, in order:
//!
//!  * `a`: a real `DIFFERENCE` of two overlapping boxes. Exact work, a
//!    non-empty result, no failure record; cached.
//!  * `b`: an `INTERSECTION` of a difference whose cutter is unsupported
//!    (`IFCSECTIONEDSPINE`, one `UnsupportedOperand`) with a touching box:
//!    more exact work, and an empty result.
//!
//! With an element cap between either item's own work and their sum, `b`
//! trips exactly when its wall's `a` MISSED the cache (a hit spends no
//! budget). Run in sequence the second wall hits `a`, so its `b` runs
//! untripped; raced, both miss and both trip. A claim that followed the trip
//! state (per item for an empty untripped result) totalled 2 in sequence and
//! 1 raced. `b`'s result is budget-dependent either way, so it keeps the
//! content claim: 1 in every order and race.
//!
//! The cap is process-global, so this case has its own test binary.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::budget;
use ifc_lite_geometry::{GeometryRouter, ItemDedupCache};
use std::sync::Barrier;

const TWINS: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('14149 budget spent by a miss'),'2;1');
FILE_NAME('t.ifc','2026-12-19T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6i',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('1Twin14149MissWall01',$,'Wall 1',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#30,#40));
#20=IFCWALL('2Twin14149MissWall02',$,'Wall 2',$,$,#21,#22,$,$);
#21=IFCLOCALPLACEMENT($,#5);
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#23=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#31,#41));
#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,1.0);
#15=IFCDIRECTION((0.,0.,1.));
#50=IFCEXTRUDEDAREASOLID(#14,#5,#15,1.0);
#51=IFCCARTESIANPOINT((0.5,0.,0.));
#52=IFCAXIS2PLACEMENT3D(#51,$,$);
#53=IFCEXTRUDEDAREASOLID(#14,#52,#15,1.0);
#30=IFCBOOLEANRESULT(.DIFFERENCE.,#50,#53);
#31=IFCBOOLEANRESULT(.DIFFERENCE.,#50,#53);
#16=IFCCOMPOSITECURVE((),$);
#17=IFCSECTIONEDSPINE(#16,(#14),(#5));
#60=IFCBOOLEANRESULT(.DIFFERENCE.,#50,#17);
#61=IFCCARTESIANPOINT((1.0,0.3,0.));
#62=IFCAXIS2PLACEMENT3D(#61,$,$);
#63=IFCEXTRUDEDAREASOLID(#14,#62,#15,1.0);
#40=IFCBOOLEANRESULT(.INTERSECTION.,#60,#63);
#41=IFCBOOLEANRESULT(.INTERSECTION.,#60,#63);
ENDSEC;
END-ISO-10303-21;
"#;

/// What one run of `wall` did in its own element scope: the failure records
/// its router kept, whether it tripped, and the element's exact work.
struct Run {
    failures: usize,
    tripped: bool,
    work: u64,
}

fn run(wall: u32, cache: &ItemDedupCache, barrier: Option<&Barrier>) -> Run {
    let index = ifc_lite_core::build_entity_index(TWINS.as_bytes());
    let mut decoder = EntityDecoder::with_index(TWINS.as_bytes(), index);
    let mut router = GeometryRouter::with_units(TWINS.as_bytes(), &mut decoder);
    router.enable_content_dedup_shared(cache.clone());
    let entity = decoder.decode_by_id(wall).expect("decode twin wall");
    if let Some(barrier) = barrier {
        barrier.wait();
    }
    let _element = budget::enter_element();
    let _ = router.process_element(&entity, &mut decoder);
    let (tripped, work) = (budget::tripped(), budget::element_count());
    Run { failures: router.take_csg_failures().values().flatten().count(), tripped, work }
}

/// One item's exact work, measured alone in an untripped element.
fn work_of(items: &str) -> u64 {
    let content = TWINS.replace("(#30,#40)", items);
    let index = ifc_lite_core::build_entity_index(content.as_bytes());
    let mut decoder = EntityDecoder::with_index(content.as_bytes(), index);
    let router = GeometryRouter::with_units(content.as_bytes(), &mut decoder);
    let entity = decoder.decode_by_id(10).expect("decode wall");
    let _element = budget::enter_element();
    let _ = router.process_element(&entity, &mut decoder);
    assert!(!budget::tripped(), "precondition: {items} alone stays within the default element cap");
    budget::element_count()
}

fn sequential_total(order: [u32; 2]) -> usize {
    let cache = GeometryRouter::new_dedup_cache();
    order.into_iter().map(|wall| run(wall, &cache, None).failures).sum()
}

#[test]
fn a_trip_caused_by_a_cache_miss_does_not_change_the_count() {
    let (work_a, work_b) = (work_of("(#30)"), work_of("(#40)"));
    assert!(work_a > 0 && work_b > 0, "precondition: both items do exact work ({work_a}, {work_b})");
    // Neither item trips alone; a missed `a` followed by `b` does.
    let cap = work_a.max(work_b) + 1;
    assert!(cap <= work_a + work_b, "precondition: a cap trips only the pair ({work_a} + {work_b})");
    budget::set_element_cap(Some(cap));

    let cold = GeometryRouter::new_dedup_cache();
    let missed = run(10, &cold, None);
    assert!(missed.tripped, "precondition: a missed `a` spends the budget `b` needs ({} of {cap})", missed.work);
    let hit = run(20, &cold, None);
    assert!(!hit.tripped, "precondition: a cache hit on `a` leaves `b` untripped ({} of {cap})", hit.work);

    let forward = sequential_total([10, 20]);
    let backward = sequential_total([20, 10]);
    assert_eq!(forward, 1, "one record for the twins' one budget-dependent `b` content");
    assert_eq!(backward, forward, "wall order must not change the count");
    let raced: Vec<usize> = (0..25)
        .map(|_| {
            let cache = GeometryRouter::new_dedup_cache();
            let barrier = Barrier::new(2);
            std::thread::scope(|scope| {
                let handles = [10, 20].map(|wall| {
                    let (cache, barrier) = (&cache, &barrier);
                    scope.spawn(move || run(wall, cache, Some(barrier)).failures)
                });
                handles.into_iter().map(|h| h.join().expect("twin thread panicked")).sum()
            })
        })
        .collect();
    assert!(raced.iter().all(|&total| total == forward), "every raced iteration must total {forward}: {raced:?}");
}
