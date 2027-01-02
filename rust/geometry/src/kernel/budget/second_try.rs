// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The work allowance of cuts that are made a second time (#14572).
//!
//! The first cut stands on its own, so a second one must not use up the work the
//! element has left for its other openings. It is not free either: all second cuts
//! of an element together may do as much exact and incidence work as the element
//! itself, and compare [`MOST_PAIRS`] pairs of triangles.
use super::{begin, incidence_work, refund, restore_counters, snapshot_counters, tripped};
use std::cell::Cell;

/// The most pairs of triangles, host against cutters, before any is looked at. The
/// kernel lists the pairs whose boxes meet, at 16 bytes each: at most 64 MiB.
pub(crate) const MOST_PAIRS: usize = 1 << 22;

/// What the second cuts of the current element have used.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Spent {
    exact: u64,
    incidence: u64,
    refunded: u64,
    pairs: usize,
    active: bool,
}

thread_local! {
    pub(super) static SPENT: Cell<Spent> = const {
        Cell::new(Spent { exact: 0, incidence: 0, refunded: 0, pairs: 0, active: false })
    };
}

/// Restores the outer element's counters and persists the active second-try
/// allowance when an outermost [`second_try`] returns or unwinds.
struct OuterGuard {
    first: (u64, u64, incidence_work::Snapshot),
    first_refunded: u64,
    prev_spent: Spent,
    in_element: bool,
}

impl Drop for OuterGuard {
    fn drop(&mut self) {
        if self.in_element {
            let (_, exact, incidence) = snapshot_counters();
            let pairs = SPENT.with(Cell::get).pairs;
            SPENT.with(|s| {
                s.set(Spent {
                    exact,
                    incidence: incidence.element(),
                    refunded: refund::refunded(),
                    pairs,
                    active: false,
                });
            });
        } else {
            SPENT.with(|s| s.set(self.prev_spent));
        }
        restore_counters(self.first);
        refund::restore(self.first_refunded);
    }
}

/// Runs `work`, which compares up to `pairs` pairs, on the allowance above. `None`
/// where that is used up. The counters of the caller stay as they are. Outside an
/// element each call has an allowance of its own. Nested calls share the active
/// second-try counters without resetting them.
pub(crate) fn second_try<T>(pairs: usize, work: impl FnOnce() -> Option<T>) -> Option<T> {
    let current = SPENT.with(Cell::get);
    if current.active {
        let next_pairs = current.pairs.saturating_add(pairs);
        if next_pairs > MOST_PAIRS {
            return None;
        }
        SPENT.with(|s| s.set(Spent { pairs: next_pairs, ..current }));
        begin();
        return if tripped() { None } else { work() };
    }

    let first = snapshot_counters();
    let first_refunded = refund::refunded();
    let in_element = first.2.in_element();
    let mut spent = if in_element { current } else { Spent::default() };
    let next_pairs = spent.pairs.saturating_add(pairs);
    if next_pairs > MOST_PAIRS {
        return None;
    }
    spent.pairs = next_pairs;
    spent.active = true;
    SPENT.with(|s| s.set(spent));
    restore_counters((0, spent.exact, first.2.with_element(spent.incidence)));
    refund::restore(spent.refunded);
    let _guard = OuterGuard {
        first,
        first_refunded,
        prev_spent: current,
        in_element,
    };
    begin();
    if tripped() { None } else { work() }
}

#[cfg(test)]
#[path = "second_try_tests.rs"]
mod tests;
