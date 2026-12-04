// SPDX-License-Identifier: MPL-2.0
//! `union` followed by `budget::tripped()` tells a budget trip from a legitimately
//! empty result. `union` returns an empty `Mesh` in both cases, so the latch is the
//! only discriminator (a decoder-free evaluator must read it right after the call).
use crate::kernel::arrangement::box_mesh;
use crate::kernel::budget::{begin_element, tripped, TestProfile};
use crate::kernel::mesh_bridge::{tris_to_mesh, union};
use crate::mesh::Mesh;

fn overlapping_boxes() -> (Mesh, Mesh) {
    (
        tris_to_mesh(&box_mesh([0.; 3], [1.; 3])),
        tris_to_mesh(&box_mesh([0.5, 0., 0.], [1.5, 1., 1.])),
    )
}

#[test]
fn legitimately_empty_union_is_not_a_trip() {
    let profile = TestProfile::new();
    profile.set_cap(Some(1));
    profile.set_element_cap(Some(1));
    begin_element();
    let result = union(&Mesh::new(), &Mesh::new());
    assert!(result.is_empty());
    assert!(!tripped(), "empty operands do no exact-tier work, so even a cap of 1 stays clear");
}

#[test]
fn normal_union_is_non_empty_and_not_a_trip() {
    let profile = TestProfile::new();
    profile.set_cap(Some(500_000));
    profile.set_element_cap(Some(500_000));
    begin_element();
    let (a, b) = overlapping_boxes();
    let result = union(&a, &b);
    assert!(!result.is_empty());
    assert!(!tripped());
}

#[test]
fn union_over_budget_returns_empty_and_reports_tripped() {
    let profile = TestProfile::new();
    profile.set_cap(Some(1));
    profile.set_element_cap(Some(1));
    begin_element();
    let (a, b) = overlapping_boxes();
    let result = union(&a, &b);
    assert!(result.is_empty(), "a trip discards the partial arrangement");
    assert!(tripped(), "the latch is what separates this from a real empty union");
}
