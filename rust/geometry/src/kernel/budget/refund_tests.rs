// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::{
    element_count, element_peak, enter_element, note_escalation, op_sequence, reset_peak, tripped,
    ElementState, GLOBAL_CAP_LOCK,
};
use super::{element_tripped, refund_element, refunded, ELEM_CAP};

fn spend(n: u64) {
    (0..n).for_each(|_| note_escalation());
}

#[test]
fn a_refund_reopens_a_tripped_element_once() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let _scope = enter_element();
    ELEM_CAP.with(|c| c.set(100));
    spend(100);
    assert!(tripped());
    refund_element(80);
    assert_eq!(element_count(), 20);
    assert!(!tripped());

    // 20 of the one 100 allowance is left to return, whatever was refused.
    spend(80);
    refund_element(80);
    assert_eq!(element_count(), 80);
    spend(20);
    refund_element(100);
    assert_eq!(element_count(), 100);
    assert!(tripped(), "an element is bounded to two allowances");
}

#[test]
fn a_refund_never_exceeds_what_was_spent() {
    let _scope = enter_element();
    spend(5);
    refund_element(50);
    assert_eq!((element_count(), refunded()), (0, 5));
}

#[test]
fn nested_elements_and_polls_keep_their_own_refund() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let _outer = enter_element();
    spend(10);
    refund_element(4);
    {
        let _inner = enter_element();
        assert_eq!(refunded(), 0);
        spend(3);
        refund_element(3);
    }
    assert_eq!((element_count(), refunded()), (6, 4));

    let mut polled = ElementState::new();
    polled.with_scope(|| {
        spend(7);
        refund_element(7);
    });
    assert_eq!((element_count(), refunded()), (6, 4));
    polled.with_scope(|| assert_eq!((element_count(), refunded()), (0, 7)));
}

/// A caller that only asks this question must still read as budget-dependent.
#[test]
fn asking_for_the_element_trip_counts_as_a_budget_consultation() {
    let _scope = enter_element();
    let before = op_sequence();
    assert!(!element_tripped());
    assert_ne!(op_sequence(), before);
}

/// The peak calibrates the cap, so it reports work the element ran after a
/// refund on top of the work that was refunded.
#[test]
fn the_element_peak_counts_refunded_work() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let caller = enter_element();
    reset_peak();
    let element = enter_element();
    spend(5_000);
    refund_element(5_000);
    spend(4_000);
    assert_eq!((element_count(), element_peak()), (4_000, 9_000));
    drop(element);
    assert_eq!(element_peak(), 9_000, "folded when the scope closes");

    let mut polled = ElementState::new();
    polled.with_scope(|| {
        spend(6_000);
        refund_element(6_000);
        spend(5_000);
    });
    drop(caller);
    assert_eq!(element_peak(), 11_000, "folded when a poll ends");
}
