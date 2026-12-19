// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Returning refused speculative work to the element budget (#14136).
//!
//! A speculative pass (the coaxial opening union) hands the openings of a
//! refused attempt to the exact path, which runs on the same element budget.
//! While refused attempts stayed charged they could use the whole allowance,
//! and every later cut of the element tripped at once into a #635 box.
//!
//! One element gets back at most one allowance in total, however many passes
//! it runs, so its exact work stays bounded by twice the element cap. The
//! amount is a count over the operands, so every target refunds the same.
//! The separate incidence-traversal guard is not refunded.

use super::{incidence_work, op_sequence, ELEM_CAP, ELEM_COUNT};
use std::cell::Cell;

thread_local! {
    /// Escalations already returned to the current element.
    static REFUNDED: Cell<u64> = const { Cell::new(0) };
}

pub(super) fn begin_element() {
    REFUNDED.with(|c| c.set(0));
}

pub(super) fn refunded() -> u64 {
    REFUNDED.with(Cell::get)
}

pub(super) fn restore(refunded: u64) {
    REFUNDED.with(|c| c.set(refunded));
}

/// Every escalation the current element ran, refunded or not: the total the
/// calibration peak reports. The cap compares the charged count alone.
pub(super) fn element_spent() -> u64 {
    ELEM_COUNT.with(Cell::get) + refunded()
}

/// Whether the ELEMENT is out of budget, so that no later boolean of it can
/// succeed. [`super::tripped`] is also true after one boolean reached its own
/// limit, which says nothing about the next one. Like `tripped`, every call
/// bumps [`op_sequence`]: the caller's result depends on the budget (#14149).
pub(crate) fn element_tripped() -> bool {
    op_sequence::bump();
    incidence_work::element_tripped() || ELEM_COUNT.with(Cell::get) >= ELEM_CAP.with(Cell::get)
}

/// Return `refused` escalations, spent by attempts that changed nothing, to
/// the current element, as far as its one refund allowance still reaches.
pub(crate) fn refund_element(refused: u64) {
    let count = ELEM_COUNT.with(Cell::get);
    let granted = refused.min(count).min(ELEM_CAP.with(Cell::get).saturating_sub(refunded()));
    if granted == 0 {
        return;
    }
    ELEM_COUNT.with(|c| c.set(count - granted));
    restore(refunded() + granted);
}

#[cfg(test)]
#[path = "refund_tests.rs"]
mod tests;
