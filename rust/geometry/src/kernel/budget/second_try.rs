// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The work allowance of cuts that are made a second time (#14572).
//!
//! The first cut stands on its own, so a second one must not use up the work the
//! element has left for its other openings. It is not free either: all second cuts
//! of an element together may do as much exact and incidence work as the element
//! itself, and compare [`MOST_PAIRS`] pairs of triangles.
//!
//! Chains that are cut again ([`recut_chain`]) have a second allowance of the same size,
//! one for all chains of an element. So a chain never takes work from the second cuts
//! after it, whether it succeeds or not (#16102). The cuts that fast loading holds back
//! have a third one ([`small_cuts`], #16101). The exact work of an element is bounded by
//! its first cuts, its second cuts, its chains and its small cuts, with a cap each, and by
//! the one refund each of them may get ([`refund`]).
use super::{begin, incidence_work, refund, restore_counters, snapshot_counters, tripped};
use std::cell::Cell;

/// The most pairs of triangles, host against cutters, before any is looked at. The
/// kernel lists the pairs whose boxes meet, at 16 bytes each: at most 64 MiB.
pub(crate) const MOST_PAIRS: usize = 1 << 22;

/// What is used of one allowance.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Used {
    exact: u64,
    incidence: u64,
    refunded: u64,
    pairs: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Allowance {
    Cuts,
    Chains,
    Small,
}

/// What the second cuts of the current element have used, and the allowance the
/// current cut runs on, if it is a second one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Spent {
    cuts: Used,
    chains: Used,
    small: Used,
    /// A small cut was refused.
    small_refused: bool,
    active: Option<Allowance>,
}

impl Spent {
    const NOTHING: Self = {
        let unused = Used { exact: 0, incidence: 0, refunded: 0, pairs: 0 };
        Self { cuts: unused, chains: unused, small: unused, small_refused: false, active: None }
    };

    fn of(&mut self, allowance: Allowance) -> &mut Used {
        match allowance {
            Allowance::Cuts => &mut self.cuts,
            Allowance::Chains => &mut self.chains,
            Allowance::Small => &mut self.small,
        }
    }
}

thread_local! {
    pub(super) static SPENT: Cell<Spent> = const { Cell::new(Spent::NOTHING) };
}

/// Restores the outer element's counters and persists what the allowance has left
/// when an outermost [`second_try`], a [`recut_chain`] or [`small_cuts`] return or unwind.
struct OuterGuard {
    allowance: Allowance,
    first: (u64, u64, incidence_work::Snapshot),
    first_refunded: u64,
    prev_spent: Spent,
    in_element: bool,
}

impl Drop for OuterGuard {
    fn drop(&mut self) {
        if self.in_element {
            let (_, exact, incidence) = snapshot_counters();
            let mut spent = SPENT.with(Cell::get);
            let used = spent.of(self.allowance);
            *used = Used { exact, incidence: incidence.element(), refunded: refund::refunded(), pairs: used.pairs };
            spent.active = None;
            SPENT.with(|s| s.set(spent));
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
    let mut current = SPENT.with(Cell::get);
    let Some(active) = current.active else {
        return outermost(Allowance::Cuts, pairs, work);
    };
    let used = current.of(active);
    used.pairs = used.pairs.saturating_add(pairs);
    if used.pairs > MOST_PAIRS {
        return None;
    }
    SPENT.with(|s| s.set(current));
    begin();
    if tripped() { None } else { work() }
}

/// Runs `work`, a whole chain of cuts made again, on the allowance for chains. `None`
/// where that is used up, and inside another second cut, whose allowance it would use.
///
/// In it, two segments that end in the same corner are not tested against each other and
/// cost no unit ([`shared_corners_free`]). A first cut charges them as ever, so that no
/// element gets a different result than before unless a cut of it was refused.
pub(crate) fn recut_chain<T>(work: impl FnOnce() -> Option<T>) -> Option<T> {
    if in_second_cut() {
        return None;
    }
    outermost(Allowance::Chains, 0, work)
}

/// Runs `work`, one or more small cuts of an item, on an allowance of their own. `None`
/// where that is used up, and inside another second cut. The counters of the element stay
/// as they are, so no other cut of it is refused for these.
pub(crate) fn small_cuts<T>(work: impl FnOnce() -> Option<T>) -> Option<T> {
    if in_second_cut() {
        return None;
    }
    let mut refused = true;
    let made = outermost(Allowance::Small, 0, || {
        let made = work();
        refused = tripped();
        made
    });
    // Outside an element each call has the whole allowance, and so has anyone else.
    if refused && snapshot_counters().2.in_element() {
        SPENT.with(|s| s.set(Spent { small_refused: true, ..s.get() }));
    }
    made
}

/// Whether a second cut is being made. A small cut inside it uses its allowance.
pub(crate) fn in_second_cut() -> bool {
    SPENT.with(Cell::get).active.is_some()
}

/// Whether a cut of this element was refused because others had used the work up. Another
/// element could make it, so it may not get this one's result.
pub(crate) fn cut_refused() -> bool {
    tripped() || SPENT.with(Cell::get).small_refused
}

/// Whether the current cut belongs to a [`recut_chain`].
pub(crate) fn shared_corners_free() -> bool {
    SPENT.with(Cell::get).active == Some(Allowance::Chains)
}

fn outermost<T>(allowance: Allowance, pairs: usize, work: impl FnOnce() -> Option<T>) -> Option<T> {
    let current = SPENT.with(Cell::get);
    let first = snapshot_counters();
    let first_refunded = refund::refunded();
    let in_element = first.2.in_element();
    let mut spent = if in_element { current } else { Spent::default() };
    spent.active = Some(allowance);
    let used = spent.of(allowance);
    used.pairs = used.pairs.saturating_add(pairs);
    if used.pairs > MOST_PAIRS {
        return None;
    }
    let used = *used;
    SPENT.with(|s| s.set(spent));
    restore_counters((0, used.exact, first.2.with_element(used.incidence)));
    refund::restore(used.refunded);
    let _guard = OuterGuard {
        allowance,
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
