// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether faces that meet store their shared corners at one position (#14824).
//!
//! Off by default. A shared corner is no more exact than each face's own: both are
//! within rounding of the true one. So the corners are shared only on request, for an
//! element that would otherwise be left with a gap of a rounding step.

use std::cell::Cell;

thread_local! {
    static ON: Cell<bool> = const { Cell::new(false) };
}

/// Restores the former setting, also on unwind.
struct Restore(bool);

impl Drop for Restore {
    fn drop(&mut self) {
        ON.with(|on| on.set(self.0));
    }
}

/// Run `work` on this thread with shared corners if `on`, else without. Every element
/// sets this for itself: a thread that waits can run another element in between.
pub fn with_shared_corners<T>(on: bool, work: impl FnOnce() -> T) -> T {
    let _restore = Restore(ON.with(|cell| cell.replace(on)));
    work()
}

pub(crate) fn enabled() -> bool {
    ON.with(Cell::get)
}

#[cfg(test)]
#[path = "shared_corners_tests.rs"]
mod tests;
