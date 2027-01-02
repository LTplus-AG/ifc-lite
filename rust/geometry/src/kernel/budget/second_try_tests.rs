// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Second cuts share one allowance per element (#14572).
use super::super::*;
use super::MOST_PAIRS;

fn work(exact: usize) -> Option<bool> {
    (0..exact).for_each(|_| note_escalation());
    Some(tripped())
}

#[test]
fn second_cuts_of_an_element_share_one_allowance_14572() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    let _element = enter_element();
    begin();
    work(4);
    // Cheap first cuts do not refund the second ones.
    assert_eq!(second_try(1, || work(6)), Some(false));
    assert_eq!(second_try(1, || work(6)), Some(true));
    assert_eq!(second_try(1, || work(0)), None, "the allowance is used up");
    // The element's own count is what it was, and it can go on.
    assert_eq!((count(), element_count()), (4, 4));
    assert!(!tripped());
    {
        let _nested = enter_element();
        assert_eq!(second_try(1, || work(1)), Some(false), "a new element has its own");
    }
    assert_eq!(second_try(1, || work(0)), None, "and leaves the outer one as it was");
    let mut state = ElementState::new();
    state.with_scope(|| assert_eq!(second_try(1, || work(9)), Some(false)));
    state.with_scope(|| assert_eq!(second_try(1, || work(1)), Some(true), "kept between polls"));
}

#[test]
fn second_cuts_of_an_element_share_one_pair_limit_14572() {
    {
        let _element = enter_element();
        assert_eq!(second_try(MOST_PAIRS + 1, || work(0)), None);
        assert_eq!(second_try(MOST_PAIRS - 1, || work(0)), Some(false));
        assert_eq!(second_try(1, || work(0)), Some(false));
        assert_eq!(second_try(1, || work(0)), None);
    }
    // Incidence work has a limit of its own, also without a cap on exact work.
    let _element = enter_element();
    let spend = || incidence_work::spend(incidence_work::OP_LIMIT as usize).ok();
    assert_eq!((0..9).filter(|_| second_try(1, spend).is_some()).count(), 8);
    assert!(incidence_work::spend(1).is_ok());
}

#[test]
fn second_try_keeps_its_own_refund_allowance_14136() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    let _element = enter_element();
    begin();
    work(10);
    refund_element(10);
    assert_eq!(element_count(), 0);
    // The outer element has used its one refund allowance; second_try still has its own.
    let second = second_try(0, || {
        work(10);
        refund_element(10);
        Some(element_count())
    });
    assert_eq!(second, Some(0));
    // And a second refund inside second_try is still bounded to one allowance.
    let second_again = second_try(0, || {
        work(10);
        refund_element(10);
        Some(element_count())
    });
    assert_eq!(second_again, Some(10));
    // Outer element remains unaffected.
    assert_eq!(element_count(), 0);
}

#[test]
fn nested_second_try_shares_active_counters_and_pairs_14164() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    let _element = enter_element();
    begin();
    work(3);
    // Nested second_try shares the active second-try counters and pair limit
    // instead of resetting them or losing nested usage on outer exit.
    let outer = second_try(10, || {
        work(4);
        assert_eq!(second_try(5, || { work(4); Some(element_count()) }), Some(8));
        assert_eq!(element_count(), 8, "nested exit must not rewind outer second-try counters");
        assert_eq!(
            second_try(MOST_PAIRS - 14, || work(0)),
            None,
            "nested pairs add to the outer second-try pair total",
        );
        assert_eq!(second_try(MOST_PAIRS - 15, || work(2)), Some(true));
        assert_eq!(second_try(0, || work(0)), None, "tripped inside active second_try");
        Some(element_count())
    });
    assert_eq!(outer, Some(10));
    assert_eq!((count(), element_count()), (3, 3));
    assert!(!tripped());
    assert_eq!(second_try(0, || work(0)), None, "outer exit preserves nested exact work");

    // Outer exit also preserves pairs charged only by nested second_try calls.
    {
        let _fresh = enter_element();
        assert_eq!(
            second_try(10, || second_try(MOST_PAIRS - 10, || work(0))),
            Some(false),
        );
        assert_eq!(second_try(1, || work(0)), None, "outer exit preserves nested pairs");
    }

    // A nested element scope inside an active second_try gets its own fresh allowance.
    {
        let _fresh = enter_element();
        let nested_elem = second_try(MOST_PAIRS, || {
            let _stolen = enter_element();
            assert_eq!(second_try(1, || work(1)), Some(false));
            Some(())
        });
        assert_eq!(nested_elem, Some(()));
        assert_eq!(second_try(1, || work(0)), None);
    }
}

/// Whatever a chain uses, the other second cuts of the element have what they always had.
#[test]
fn chains_have_an_allowance_of_their_own_16102() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    {
        let _element = enter_element();
        begin();
        work(4);
        // A chain that succeeds, and one that fails at the limit.
        assert_eq!(recut_chain(|| work(6)), Some(false));
        assert_eq!(recut_chain(|| { work(6); None::<()> }), None);
        assert_eq!(recut_chain(|| work(0)), None, "all chains of an element share one allowance");
        assert_eq!((count(), element_count()), (4, 4));
        assert_eq!(second_try(MOST_PAIRS, || work(9)), Some(false), "the second cuts still have all of theirs");
        assert_eq!(second_try(0, || work(1)), Some(true));
    }
    {
        let _element = enter_element();
        assert_eq!(second_try(0, || work(10)), Some(true));
        assert_eq!(second_try(0, || work(0)), None);
        assert_eq!(recut_chain(|| work(9)), Some(false), "nor do they take anything from a chain");
    }
    let mut state = ElementState::new();
    state.with_scope(|| assert_eq!(recut_chain(|| work(10)), Some(true)));
    state.with_scope(|| {
        assert_eq!(recut_chain(|| work(0)), None, "kept between polls");
        assert_eq!(second_try(0, || work(9)), Some(false));
    });
}

/// A second cut inside a chain is paid by the chain. A chain inside a second cut is not
/// cut again: it would take the work from that cut.
#[test]
fn a_chain_and_a_second_cut_inside_each_other_16102() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    let _element = enter_element();
    let chain = recut_chain(|| {
        assert!(shared_corners_free());
        assert_eq!(second_try(MOST_PAIRS, || work(6)), Some(false));
        assert_eq!(second_try(1, || work(0)), None, "the pairs of a chain are bounded too");
        Some(element_count())
    });
    assert_eq!(chain, Some(6));
    assert!(!shared_corners_free());
    let cut = second_try(MOST_PAIRS, || {
        assert!(!shared_corners_free());
        assert_eq!(recut_chain(|| work(0)), None);
        work(9)
    });
    assert_eq!(cut, Some(false));
}

/// Small cuts have a third allowance. None of it is taken from the element or from its
/// second cuts, and a refused one is known, so that the result is not shared (#16101).
#[test]
fn small_cuts_have_an_allowance_of_their_own_16101() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(10));
    let _element = enter_element();
    begin();
    work(4);
    assert_eq!(small_cuts(|| work(6)), Some(false));
    assert!(!cut_refused());
    assert_eq!(second_try(1, || small_cuts(|| work(0))), None, "not inside a second cut");
    assert!(!cut_refused(), "such a cut is made on the allowance around it");
    assert_eq!(small_cuts(|| work(6)), Some(true));
    assert!(cut_refused());
    assert_eq!(small_cuts(|| work(0)), None, "the allowance is used up");
    assert_eq!((count(), element_count(), tripped()), (4, 4, false));
    assert_eq!((second_try(1, || work(6)), recut_chain(|| work(6))), (Some(false), Some(false)));
    {
        let _nested = enter_element();
        assert!(!cut_refused(), "a new element has its own");
    }
    assert!(cut_refused());
}

/// A cut that is not small is charged to the element, and to the second cut it is in.
#[test]
fn a_cut_that_is_not_small_is_charged_as_any_other_16101() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(100));
    profile.set_element_cap(Some(100));
    let _element = enter_element();
    begin();
    assert_eq!(small_cuts_if(false, || work(3)), Some(false));
    assert_eq!((count(), element_count()), (3, 3));
    assert_eq!(small_cuts_if(true, || { work(5); Some(element_count()) }), Some(5));
    assert_eq!((count(), element_count()), (3, 3));
    assert_eq!(second_try(1, || small_cuts_if(false, || { work(2); Some(element_count()) })), Some(2));
    assert_eq!(small_cuts_if(true, || Some(element_count())), Some(5), "none of it was taken");
}
