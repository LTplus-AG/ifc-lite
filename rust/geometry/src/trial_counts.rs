// SPDX-License-Identifier: MPL-2.0
//! Process-wide counts of known fallbacks.
//!
//! A shell may be lowered on trial and then again another way (#14983). What a
//! trial counts is held back on its thread and added only if its result is kept.
//! The totals are relaxed: a stale read mis-reports a count, never geometry.
use std::cell::Cell;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Copy)]
pub(crate) enum Fallback {
    /// A CDT constraint that no flip could recover.
    Stuck,
    /// A CDT constraint given up after too many flips.
    Exhausted,
    /// A bounded B-spline face drawn untrimmed.
    Untrimmed,
    /// A cylindrical face with a corner too far off it to be followed.
    CornerOff,
}

const WAYS: usize = 4;

type Counts = [u64; WAYS];

static TOTALS: [AtomicU64; WAYS] = [const { AtomicU64::new(0) }; WAYS];

thread_local! {
    static TRIAL: Cell<Option<Counts>> = const { Cell::new(None) };
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add(more: Counts) {
    if let Some(mut held) = TRIAL.get() {
        for (held, more) in held.iter_mut().zip(more) {
            *held += more;
        }
        TRIAL.set(Some(held));
        return;
    }
    for (total, more) in TOTALS.iter().zip(more) {
        total.fetch_add(more, Ordering::Relaxed);
    }
}

pub(crate) fn note(what: Fallback) {
    let mut one = [0; WAYS];
    one[what as usize] = 1;
    add(one);
}

/// Read and reset the total of `what`.
pub(crate) fn take(what: Fallback) -> u64 {
    TOTALS[what as usize].swap(0, Ordering::Relaxed)
}

/// What this thread holds back; the totals belong to every test of the process.
#[cfg(test)]
pub(crate) fn held() -> Option<Counts> {
    TRIAL.get()
}

/// Holds back what this thread counts until it is dropped or discarded. Holds
/// what an enclosing trial has counted so far.
pub(crate) struct Trial(Option<Counts>);

impl Trial {
    pub(crate) fn start() -> Self {
        Self(TRIAL.replace(Some([0; WAYS])))
    }

    /// Forget what was counted since the start.
    pub(crate) fn discard(self) {
        TRIAL.set(None);
    }
}

impl Drop for Trial {
    fn drop(&mut self) {
        let counted = TRIAL.replace(self.0);
        add(counted.unwrap_or_default());
    }
}

#[cfg(test)]
#[path = "trial_counts_tests.rs"]
mod tests;
