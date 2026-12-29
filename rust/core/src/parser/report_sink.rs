// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one host-installed destination every scan diagnostic in this crate
//! writes to (issue #3395's oversized-id refusals, and the malformed-record
//! stop this module now shares the channel with). The unit readers report an
//! unknown SI prefix here too (#14565).
//!
//! One sink, not one per diagnostic kind: [`super::oversized_ids`] and
//! [`super::malformed_records`] both report a scan that came back short of
//! what the file declares, for a different reason each, but a host that
//! wants to see one wants to see the other the same way — installing two
//! sinks (or forgetting to install the second) would silently drop half the
//! warnings on whichever target adds a diagnostic later. `set_report_sink`
//! stays exported from [`super::oversized_ids`] (its original, still public
//! name) so no caller-visible API changes.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

/// Set once, because a swappable sink invites a reset race between two loads
/// on different threads and nothing here needs one.
pub(super) static REPORT_SINK: OnceLock<fn(&str)> = OnceLock::new();

/// Every diagnostic emitted so far in this process, from any thread.
static EMITTED: AtomicU64 = AtomicU64::new(0);

/// The number of diagnostics emitted so far in this process: scan reports and
/// unknown SI prefixes (#14565). A result cache must not store a pass that
/// emitted one: a replay never scans or reads units, so the host would silently
/// lose the "this file may be incomplete" or "this unit is a guess" warning.
pub fn scan_report_events() -> u64 {
    EMITTED.load(Ordering::SeqCst)
}

thread_local! {
    /// Set while [`hold_reports`] runs on this thread.
    static HELD: RefCell<Option<Vec<String>>> = const { RefCell::new(None) };
}

/// Run `read` and return the diagnostics of this thread instead of emitting them. For a read the caller may have to
/// repeat: it emits the ones of the accepted attempt with [`emit_report`](emit), so a load says each of them once.
pub fn hold_reports<T>(read: impl FnOnce() -> T) -> (T, Vec<String>) {
    /// Puts the outer state back, also when `read` panics.
    struct Restore(Option<Vec<String>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            HELD.set(self.0.take());
        }
    }
    let _restore = Restore(HELD.replace(Some(Vec::new())));
    let value = read();
    (value, HELD.take().unwrap_or_default())
}

/// Route a diagnostic `message` to the installed sink, or stderr by default.
pub fn emit(message: &str) {
    let held = HELD.with_borrow_mut(|held| held.as_mut().map(|held| held.push(message.to_owned())));
    if held.is_some() {
        return;
    }
    EMITTED.fetch_add(1, Ordering::SeqCst);
    match REPORT_SINK.get() {
        Some(sink) => sink(&format!("[ifc-lite] {message}")),
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        None => eprintln!("[ifc-lite] {message}"),
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        None => {}
    }
}
