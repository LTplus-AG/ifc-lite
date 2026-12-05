// SPDX-License-Identifier: MPL-2.0
//! `union` followed by `budget::tripped()` tells a budget trip from a legitimately
//! empty result (ifcx-param M0 deliverable 14, LTplus-AG/ifcx-param#3, PR #12755). `union` returns an
//! empty `Mesh` in both cases, so the latch is the only discriminator, and a caller
//! must read it right after the call. `tripped()` reports the element latch as well
//! as this boolean's own trip: once an element's budget is spent, it stays true for
//! every later boolean in that element until the next `begin_element()`. An empty
//! result with `tripped()` false is not proof the operands were empty: degenerate or
//! open operands can also union to nothing.
use crate::kernel::arrangement::box_mesh;
use crate::kernel::budget::{
    begin_element, count, element_count, env_cap, env_element_cap, incidence_work, tripped,
    TestProfile, DEFAULT_CAP, DEFAULT_ELEMENT_CAP,
};
use crate::kernel::mesh_bridge::{tris_to_mesh, union};
use crate::mesh::Mesh;

fn overlapping_boxes() -> (Mesh, Mesh) {
    (
        tris_to_mesh(&box_mesh([0.; 3], [1.; 3])),
        tris_to_mesh(&box_mesh([0.5, 0., 0.], [1.5, 1., 1.])),
    )
}

/// `IFC_LITE_CSG_BUDGET` and `IFC_LITE_CSG_ELEMENT_BUDGET` override the test profile,
/// so the cap-driven tests only hold when neither is set.
fn skip_if_env_overrides_caps() -> bool {
    let set = env_cap().is_some() || env_element_cap().is_some();
    if set {
        eprintln!("skipped: IFC_LITE_CSG_BUDGET or IFC_LITE_CSG_ELEMENT_BUDGET is set");
    }
    set
}

#[test]
fn legitimately_empty_union_is_not_a_trip() {
    // Empty operands do no exact-tier work, so this holds under any cap.
    let profile = TestProfile::new();
    profile.set_cap(Some(1));
    profile.set_element_cap(Some(1));
    begin_element();
    let result = union(&Mesh::new(), &Mesh::new());
    assert!(result.is_empty());
    assert!(!tripped(), "empty operands stay clear of even a cap of 1");
}

#[test]
fn normal_union_is_non_empty_and_not_a_trip() {
    if skip_if_env_overrides_caps() {
        return;
    }
    let profile = TestProfile::new();
    profile.set_cap(Some(DEFAULT_CAP));
    profile.set_element_cap(Some(DEFAULT_ELEMENT_CAP));
    begin_element();
    let (a, b) = overlapping_boxes();
    let result = union(&a, &b);
    assert!(!result.is_empty());
    assert!(!tripped());
}

#[test]
fn union_over_its_own_budget_returns_empty_and_reports_tripped() {
    if skip_if_env_overrides_caps() {
        return;
    }
    let profile = TestProfile::new();
    profile.set_cap(Some(1));
    profile.set_element_cap(Some(DEFAULT_ELEMENT_CAP));
    begin_element();
    let (a, b) = overlapping_boxes();
    let result = union(&a, &b);
    assert!(result.is_empty(), "a trip discards the partial arrangement");
    assert!(tripped());
    assert!(count() >= 1, "the per-boolean cap fired");
    assert!(
        element_count() < DEFAULT_ELEMENT_CAP,
        "the element cap did not"
    );
    assert!(
        !incidence_work::tripped(),
        "the incidence-work allowance did not"
    );
}

#[test]
fn spent_element_budget_trips_every_later_boolean_until_the_next_element() {
    if skip_if_env_overrides_caps() {
        return;
    }
    let profile = TestProfile::new();
    profile.set_cap(Some(DEFAULT_CAP));
    profile.set_element_cap(Some(1));
    begin_element();
    let (a, b) = overlapping_boxes();
    assert!(
        union(&a, &b).is_empty(),
        "the element cap of 1 trips the first boolean"
    );
    assert!(tripped());
    assert!(
        union(&a, &b).is_empty(),
        "a later real boolean in the spent element bails"
    );
    assert!(tripped());
    assert!(union(&Mesh::new(), &Mesh::new()).is_empty());
    assert!(
        tripped(),
        "the element latch stays set even for an empty union"
    );

    profile.set_element_cap(Some(DEFAULT_ELEMENT_CAP));
    begin_element();
    assert!(
        !union(&a, &b).is_empty(),
        "a new element starts with a fresh budget"
    );
    assert!(!tripped());
}
