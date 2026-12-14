// SPDX-License-Identifier: MPL-2.0
//! Request cancellation kept separate from resource-refusal state.
use std::cell::RefCell;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

thread_local! {
    /// An HTTP deadline must stop this execution without turning an ordinary
    /// per-product refusal into a model-wide cancellation.
    static CURRENT: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

/// Internal kernels use this at existing bounded-work checkpoints so a request
/// deadline can stop work already inside one element, not only between batches.
#[inline]
pub(crate) fn requested() -> bool {
    CURRENT.with_borrow(|slot| {
        slot
            .as_ref()
            .is_some_and(|cancel| cancel.load(Ordering::Acquire))
    })
}

/// Install a request cancellation token for one synchronous execution.
///
/// Rayon workers must install the token explicitly; the guard restores any
/// enclosing execution on normal return and unwind.
pub fn with_cancellation<T>(cancel: Arc<AtomicBool>, operation: impl FnOnce() -> T) -> T {
    struct Restore(Option<Arc<AtomicBool>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            CURRENT.with(|slot| *slot.borrow_mut() = self.0.take());
        }
    }
    let _restore = Restore(CURRENT.with(|slot| slot.borrow_mut().replace(cancel)));
    operation()
}
