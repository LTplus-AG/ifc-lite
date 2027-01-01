// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for the exact-work budget of the coaxial opening union (#14136).

use super::*;
use crate::kernel::budget;

/// Two overlapping through-openings, run through the pass after `spend`
/// escalations of one boolean. Returns the consumed marks and the escalations
/// of the boolean last begun, which a new boolean resets.
fn prepass_after(spend: u64) -> (Vec<bool>, u64) {
    let (consumed, count, _) = prepass_recording(spend, 0.2);
    (consumed, count)
}

/// As above, the second opening ending at depth `back`, plus the failures the
/// pass left on record.
fn prepass_recording(spend: u64, back: f64) -> (Vec<bool>, u64, usize) {
    let first = box_opening_y([-0.6, -0.2, -0.5], [0.1, 0.2, 0.5]);
    let second = box_opening_y([-0.1, -0.2, -0.3], [0.6, back, 0.7]);
    let clipper = ClippingProcessor::new();
    let (mut host, mut consumed, mut mutated) = (host_wall(), vec![false; 2], false);
    let execution = Execution::new(GeometryRouter::new().tessellation_quality());
    budget::begin();
    (0..spend).for_each(|_| budget::note_escalation());
    set_enabled_override(Some(true));
    let unsplit = host.triangle_count();
    execution.coaxial_union_prepass(
        &mut host,
        &[&first, &second],
        &[],
        &mut consumed,
        &mut mutated,
        unsplit,
        &clipper,
    );
    set_enabled_override(None);
    (consumed, budget::count(), clipper.failure_count())
}

#[test]
fn issue_14136_no_union_starts_once_the_element_budget_is_spent() {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000));
    profile.set_element_cap(Some(100));
    let _element = budget::enter_element();
    assert_eq!(
        prepass_after(100),
        (vec![false; 2], 100),
        "no boolean began"
    );
}

#[test]
fn issue_14136_one_tripped_boolean_does_not_end_the_union_pass() {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000));
    profile.set_element_cap(Some(100_000));
    let _element = budget::enter_element();
    let (consumed, _) = prepass_after(1_000);
    assert_eq!(consumed, vec![true; 2], "the element still had budget");
}

/// `n` through openings in a row, 1.5 mm apart so they cluster but never merge,
/// every other one recessed so that the cluster needs two depth slabs.
fn row_of_openings(n: usize) -> Vec<UnionCand> {
    (0..n)
        .map(|i| {
            let x = i as f64 * 0.0515;
            let back = if i % 2 == 0 { 0.3 } else { 0.1 };
            let mesh = box_mesh([x, -0.2, 0.5], [x + 0.05, back, 0.55]);
            let (lo, hi) = ([x, -0.2, 0.5], [x + 0.05, back, 0.55]);
            UnionCand {
                idx: i,
                mesh,
                dir: Vector3::y(),
                kept: false,
                lo,
                hi,
            }
        })
        .collect()
}

#[test]
fn issue_14136_a_cluster_too_large_to_align_is_left_to_the_exact_path() {
    let host = box_mesh([-1.0, 0.0, 0.0], [24.0, 0.2, 1.0]);
    let router = GeometryRouter::new();
    let prisms = |n: usize| {
        let members: Vec<usize> = (0..n).collect();
        router.build_coaxial_prisms(&host, &row_of_openings(n), &members, &Vector3::y())
    };
    let (kept, multi_slab, ..) = prisms(8).expect("a small cluster is still fused");
    assert!(
        multi_slab && kept.len() == 12,
        "8 front and 4 back prisms, got {}",
        kept.len()
    );
    assert!(prisms(250).is_some(), "375 prisms are still fused");
    assert!(prisms(420).is_none(), "630 prisms are not built for a fuse");

    // Neither fuse starts a boolean for such a cluster: `begin` would reset the count.
    // The 420 openings themselves are over the limit too, so the 3D union does not start.
    let (cands, members) = (row_of_openings(420), (0..420).collect::<Vec<_>>());
    let (mut result, mut consumed, mut mutated) = (host.clone(), vec![false; 420], false);
    let execution = Execution::new(router.tessellation_quality());
    let clipper = ClippingProcessor::new();
    budget::begin();
    budget::note_escalation();
    let tri_before = result.triangle_count();
    execution.cut_overlapping_cluster(
        &mut result,
        &cands,
        &members,
        &mut consumed,
        &mut mutated,
        tri_before,
        &clipper,
    );
    assert_eq!(budget::count(), 1, "no boolean began");
    assert!(!mutated && !consumed.contains(&true));
}

/// The pass with a recessed second opening, so the prisms must be fused, and
/// `left` escalations of the element budget still to spend. Holds the lock: it
/// spends enough to raise the process-wide element peak that other tests read.
fn recessed_prepass_with(left: u64) -> (Vec<bool>, u64, usize) {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000_000));
    profile.set_element_cap(Some(100_000));
    let _element = budget::enter_element();
    prepass_recording(100_000 - left, 0.05)
}

#[test]
fn issue_14136_no_3d_union_starts_once_the_prisms_spent_the_element_budget() {
    let (consumed, last_boolean, _) = recessed_prepass_with(50);
    assert_eq!(consumed, vec![false; 2], "the prisms trip the element");
    assert!(
        last_boolean > 0,
        "no boolean began after the one that tripped"
    );
}

#[test]
fn issue_14136_a_refused_cluster_leaves_no_failure_on_record() {
    let (consumed, _, failures) = recessed_prepass_with(200);
    assert_eq!(
        (consumed, failures),
        (vec![false; 2], 0),
        "the exact cuts report instead"
    );
}
