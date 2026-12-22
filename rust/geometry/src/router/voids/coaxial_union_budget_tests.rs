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
    let first = box_opening_y([-0.6, -0.2, -0.5], [0.1, 0.2, 0.5]);
    let second = box_opening_y([-0.1, -0.2, -0.3], [0.6, 0.2, 0.7]);
    let (mut host, mut consumed, mut mutated) = (host_wall(), vec![false; 2], false);
    let execution = Execution::new(GeometryRouter::new().tessellation_quality());
    budget::begin();
    (0..spend).for_each(|_| budget::note_escalation());
    set_enabled_override(Some(true));
    execution.coaxial_union_prepass(
        &mut host,
        &[&first, &second],
        &mut consumed,
        &mut mutated,
        &ClippingProcessor::new(),
    );
    set_enabled_override(None);
    (consumed, budget::count())
}

#[test]
fn issue_14136_no_union_starts_once_the_element_budget_is_spent() {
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
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000));
    profile.set_element_cap(Some(100_000));
    let _element = budget::enter_element();
    let (consumed, _) = prepass_after(1_000);
    assert_eq!(consumed, vec![true; 2], "the element still had budget");
}
