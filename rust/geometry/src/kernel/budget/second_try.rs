// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The work allowance of cuts that are made a second time (#14572).
//!
//! The first cut stands on its own, so a second one must not use up the work the
//! element has left for its other openings. It is not free either: all second cuts
//! of an element together may do as much exact and incidence work as the element
//! itself, and compare [`MOST_PAIRS`] pairs of triangles.
use super::{begin, refund, restore_counters, snapshot_counters, tripped};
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
}

thread_local! {
    pub(super) static SPENT: Cell<Spent> = const { Cell::new(Spent { exact: 0, incidence: 0, refunded: 0, pairs: 0 }) };
}

/// Runs `work`, which compares up to `pairs` pairs, on the allowance above. `None`
/// where that is used up. The counters of the caller stay as they are. Outside an
/// element each call has an allowance of its own.
pub(crate) fn second_try<T>(pairs: usize, work: impl FnOnce() -> Option<T>) -> Option<T> {
    let first = snapshot_counters();
    let first_refunded = refund::refunded();
    let in_element = first.2.in_element();
    let mut spent = if in_element { SPENT.with(Cell::get) } else { Spent::default() };
    spent.pairs = spent.pairs.saturating_add(pairs);
    if spent.pairs > MOST_PAIRS {
        return None;
    }
    restore_counters((0, spent.exact, first.2.with_element(spent.incidence)));
    refund::restore(spent.refunded);
    begin();
    let out = if tripped() { None } else { work() };
    if in_element {
        let (_, exact, incidence) = snapshot_counters();
        SPENT.with(|s| s.set(Spent {
            exact,
            incidence: incidence.element(),
            refunded: refund::refunded(),
            pairs: spent.pairs,
        }));
    }
    restore_counters(first);
    refund::restore(first_refunded);
    out
}

#[cfg(test)]
#[path = "second_try_tests.rs"]
mod tests;
