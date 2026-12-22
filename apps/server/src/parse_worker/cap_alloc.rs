// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The parse worker's hard memory limit: a global allocator that counts live
//! heap bytes and ends the process with [`EXIT_MEMORY_LIMIT`] the moment they
//! pass the limit.
//!
//! Inert in the serving process: with no limit set it forwards every call
//! untouched and counts nothing. Only a worker sets one (see `child.rs`), so
//! the serving process never pays for the counting.
//!
//! The count is per thread and folded into the shared total every
//! [`FLUSH_BYTES`], so the many rayon workers of a parse do not contend on one
//! cache line per allocation. The total can therefore lag by at most
//! `threads x FLUSH_BYTES`, a few MiB, which is far below any useful limit.
//!
//! Why an allocator and not `setrlimit`: an address-space limit counts
//! mimalloc's arena reservations and the geometry pool's large thread stacks,
//! which are virtual, not resident, and it does not exist on Windows. Live heap
//! bytes are what a parse's working set is made of, on every platform.

use std::alloc::{GlobalAlloc, Layout};
use std::cell::Cell;
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};

/// Exit status of a worker that hit its memory limit. The parent maps it to
/// `413 PARSE_MEMORY_LIMIT`.
pub const EXIT_MEMORY_LIMIT: i32 = 86;

/// Per-thread drift folded into the shared total.
const FLUSH_BYTES: isize = 1 << 20;

/// Live-byte limit; `0` means no limit and no counting.
static LIMIT: AtomicU64 = AtomicU64::new(0);
/// Shared live-byte total (sum of the flushed per-thread counts).
static LIVE: AtomicIsize = AtomicIsize::new(0);

thread_local! {
    /// This thread's unflushed count, under [`FLUSH_BYTES`] either way.
    /// Const-initialised and drop-free, so reading it never allocates (an
    /// allocator must not), and so it is not flushed when the thread exits: a
    /// thread a job starts calls [`flush_thread`] before it ends. Rayon's
    /// threads live as long as the worker.
    static LOCAL: Cell<isize> = const { Cell::new(0) };
}

/// Fold this thread's unflushed count into the shared total, checking the
/// limit. Call at the end of a thread a job spawns.
pub fn flush_thread() {
    let pending = LOCAL.try_with(|local| local.replace(0)).unwrap_or(0);
    if pending != 0 && counting() {
        count_shared(pending);
    }
}

/// Wraps the process allocator `A` with the optional live-byte limit.
pub struct CappedAlloc<A>(pub A);

/// Start enforcing `bytes` of live heap. Call once, first thing in a worker.
pub fn set_limit(bytes: u64) {
    LIMIT.store(bytes, Ordering::Relaxed);
}

fn limit() -> u64 {
    LIMIT.load(Ordering::Relaxed)
}

/// Count `delta` bytes on this thread, flushing to the shared total when the
/// drift is large. A flush that lands above the limit ends the process.
///
/// The sums wrap instead of overflowing: a request too large to serve fails in
/// the inner allocator, and uncounting it wraps back.
#[inline]
fn count(delta: isize) {
    let flushed = LOCAL
        .try_with(|local| {
            let pending = local.get().wrapping_add(delta);
            if pending.unsigned_abs() < FLUSH_BYTES.unsigned_abs() {
                local.set(pending);
                None
            } else {
                local.set(0);
                Some(pending)
            }
        })
        // Thread teardown: no local slot, count straight into the total.
        .unwrap_or(Some(delta));
    if let Some(pending) = flushed {
        count_shared(pending);
    }
}

fn count_shared(pending: isize) {
    let total = LIVE.fetch_add(pending, Ordering::Relaxed).wrapping_add(pending);
    if pending > 0 && total > 0 && total as u64 > limit() {
        exceeded();
    }
}

/// End the worker as over its limit, at once: nothing is written (a full
/// stderr would block it with the limit no longer counted). The server logs
/// the exit (`exit::exit_error`).
#[cold]
pub(super) fn exceeded() {
    exit_now(EXIT_MEMORY_LIMIT);
}

/// End the process now: `_exit`, not `exit`, so no atexit handler or
/// destructor runs (and allocates) while other threads go on uncounted.
pub(super) fn exit_now(code: i32) -> ! {
    // SAFETY: `_exit` takes no pointers and does not return.
    unsafe { libc::_exit(code) }
}

#[inline]
fn counting() -> bool {
    limit() != 0
}

/// Counted before the inner call, so an allocation past the limit ends the
/// process before it lands; one that then fails is uncounted again.
#[inline]
fn uncount_failed(ptr: *mut u8, size: usize) -> *mut u8 {
    if ptr.is_null() && counting() {
        count(-(size as isize));
    }
    ptr
}

// SAFETY: every call forwards to `A` with the caller's layout and pointer
// unchanged; the wrapper only adds bookkeeping that never allocates.
unsafe impl<A: GlobalAlloc> GlobalAlloc for CappedAlloc<A> {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if counting() {
            count(layout.size() as isize);
        }
        uncount_failed(unsafe { self.0.alloc(layout) }, layout.size())
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if counting() {
            count(layout.size() as isize);
        }
        uncount_failed(unsafe { self.0.alloc_zeroed(layout) }, layout.size())
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if counting() {
            count(-(layout.size() as isize));
        }
        unsafe { self.0.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let grown = new_size as isize - layout.size() as isize;
        if counting() {
            count(grown);
        }
        let moved = unsafe { self.0.realloc(ptr, layout, new_size) };
        if moved.is_null() && counting() {
            // The old block stays live at its old size.
            count(-grown);
        }
        moved
    }
}

// Native global allocator (#1623): the platform system heap's global lock was
// ~70% of native geometry self-time and capped rayon scaling to ~1.8x on
// IfcMappedItem-heavy models; mimalloc's per-thread heaps lifted an all-cores
// geometry pass on a 462MB metering-station model 35s -> 16.7s (2.1x). See the
// `mimalloc` feature.
//
// Wrapped in the parse worker's memory limit, which only a worker turns on
// (see `set_limit`): in the serving process it forwards every
// call untouched.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: CappedAlloc<mimalloc::MiMalloc> =
    CappedAlloc(mimalloc::MiMalloc);
#[cfg(not(feature = "mimalloc"))]
#[global_allocator]
static GLOBAL: CappedAlloc<std::alloc::System> =
    CappedAlloc(std::alloc::System);

/// The operator's purge delay, which wins over [`purge_eagerly`].
pub const PURGE_DELAY_ENV: &str = "MIMALLOC_PURGE_DELAY";

/// `mi_option_purge_delay` in mimalloc's `mi_option_t` (v2 and v3).
#[cfg(feature = "mimalloc")]
const MI_OPTION_PURGE_DELAY: std::ffi::c_int = 15;

#[cfg(feature = "mimalloc")]
extern "C" {
    #[cfg(test)]
    fn mi_option_get(option: std::ffi::c_int) -> std::ffi::c_long;
    fn mi_option_set(option: std::ffi::c_int, value: std::ffi::c_long);
}

/// Hand freed pages back to the OS at once. mimalloc otherwise purges them a
/// second later (v3), and only on a later call from the same thread, so a
/// thread that turned one
/// large frame into an event, or a parse thread gone idle, kept those pages
/// resident: measured on Linux at 1 GiB, a parquet stream's server peaked at
/// 260 MiB instead of 115, and its worker passed its limit (#13710 round 11).
/// It costs full parses some speed, so only a process under a memory budget
/// or limit turns it on, and an explicit `MIMALLOC_PURGE_DELAY` wins.
pub fn purge_eagerly() {
    if std::env::var_os(PURGE_DELAY_ENV).is_some() {
        return;
    }
    #[cfg(feature = "mimalloc")]
    // SAFETY: setting an option is thread-safe and takes effect from the
    // next purge; any value is valid.
    unsafe {
        mi_option_set(MI_OPTION_PURGE_DELAY, 0);
    }
}

/// The current purge delay, in ms (`None` without mimalloc).
#[cfg(test)]
pub fn purge_delay() -> Option<i64> {
    #[cfg(feature = "mimalloc")]
    // SAFETY: reading an option is thread-safe.
    return Some(unsafe { mi_option_get(MI_OPTION_PURGE_DELAY) } as i64);
    #[cfg(not(feature = "mimalloc"))]
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// No limit is set in the test process, so only this test counts.
    #[test]
    fn the_live_byte_count_wraps_and_comes_back_to_zero() {
        count(1);
        count(isize::MAX);
        count(-isize::MAX);
        count(-1);
        assert_eq!(LIVE.load(Ordering::Relaxed) + LOCAL.with(Cell::get), 0);
    }
}
