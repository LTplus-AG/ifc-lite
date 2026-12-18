// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A per-thread count of budget consultations (#14149): bumped by every
//! [`super::begin`], [`super::tripped`] and [`super::element_tripped`], so a
//! caller that reads it before and after some work learns whether that work could have depended
//! on the exact-work budget. Unchanged means no budget-governed boolean ran
//! and no code path asked whether the budget had tripped, so the result
//! would be the same in every trip state.
//!
//! It is saved and restored with the other counters: [`super::ElementState`]
//! carries it across execution polls, so the before/after reads compare one
//! element's own sequence even when its polls move between threads, and
//! [`super::ElementScope`] restores it, so an element job a blocked rayon
//! worker steals onto the same thread does not count as the outer item's.
use std::cell::Cell;

thread_local! {
    static SEQUENCE: Cell<u64> = const { Cell::new(0) };
}

#[inline]
pub(super) fn bump() {
    SEQUENCE.with(|s| s.set(s.get().wrapping_add(1)));
}

/// The current thread's (or execution poll's) consultation count. Only
/// equality between two reads is meaningful.
#[inline]
pub(crate) fn op_sequence() -> u64 {
    SEQUENCE.with(Cell::get)
}

pub(super) fn set(value: u64) {
    SEQUENCE.with(|s| s.set(value));
}
