// SPDX-License-Identifier: MPL-2.0
//! Request cancellation kept separate from resource-refusal state.
use std::cell::RefCell;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};

/// Tokens installed on any thread right now. While none is, every check and
/// every `None` install is one relaxed load: the hot kernel paths pay nothing.
static INSTALLED: AtomicUsize = AtomicUsize::new(0);

thread_local! {
    /// An HTTP deadline must stop this execution without turning an ordinary
    /// per-product refusal into a model-wide cancellation.
    static CURRENT: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

/// Internal kernels use this at existing bounded-work checkpoints so a request
/// deadline can stop work already inside one element, not only between batches.
#[inline]
pub(crate) fn requested() -> bool {
    INSTALLED.load(Ordering::Relaxed) != 0 && installed_and_raised()
}

#[cold]
#[inline(never)]
fn installed_and_raised() -> bool {
    CURRENT.with_borrow(|slot| {
        slot
            .as_ref()
            .is_some_and(|cancel| cancel.load(Ordering::Acquire))
    })
}

/// Install a request cancellation token, or none, for one synchronous execution.
///
/// Rayon workers must install the token explicitly, and `None` keeps a stolen
/// job from running under another request's token. The guard restores any
/// enclosing execution on normal return and unwind.
pub fn with_cancellation<T>(cancel: Option<Arc<AtomicBool>>, operation: impl FnOnce() -> T) -> T {
    // No token anywhere means none on this thread, so installing `None` is a no-op.
    if cancel.is_none() && INSTALLED.load(Ordering::Relaxed) == 0 {
        return operation();
    }
    struct Restore(Option<Arc<AtomicBool>>, bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            CURRENT.with(|slot| *slot.borrow_mut() = self.0.take());
            if self.1 {
                INSTALLED.fetch_sub(1, Ordering::Relaxed);
            }
        }
    }
    let installs = cancel.is_some();
    if installs {
        INSTALLED.fetch_add(1, Ordering::Relaxed);
    }
    let _restore =
        Restore(CURRENT.with(|slot| std::mem::replace(&mut *slot.borrow_mut(), cancel)), installs);
    operation()
}

/// [`super::check_current`] plus this thread's request token, for the cold side
/// of a product-level `is_stopped()` checkpoint: a job already meshing stops
/// there, while kernels that call `check_current` directly never pay for it.
#[cold]
#[inline(never)]
pub(crate) fn check_stopped() -> Result<(), super::ProgramStop> {
    super::check_current()?;
    if requested() {
        return Err(super::ProgramStop::Cancelled);
    }
    Ok(())
}
