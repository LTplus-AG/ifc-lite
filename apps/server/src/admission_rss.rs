// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The RSS the admission breaker reads: the server's and its parse workers'.

use super::Admission;
use std::sync::Arc;

/// Resident set size of this process in bytes, or 0 when unknown. The
/// sampler adds each running parse worker's (`parse_worker::running`): every
/// parse runs in one, so the breaker would otherwise see only the server.
///
/// Linux (`/proc/self/statm`) covers every production target (Docker,
/// Railway, the three release binaries). Other platforms return 0, which
/// leaves the RSS breaker inert on dev machines - the admission semaphores
/// still bound admissions there, not parses past their charges. Kept behind this helper so the source can be
/// swapped (e.g. for jemalloc stats) without touching call sites; the
/// allocator swap itself was deliberately skipped because the release matrix
/// includes a musl target where jemalloc is a known build risk.
pub fn resident_bytes_now() -> u64 {
    statm_bytes("/proc/self/statm").map_or(0, |(resident, _)| resident)
}

/// Anonymous resident bytes from a `statm` file: resident minus the
/// file-backed pages every worker shares with the server's binary. What a
/// worker's limit measures, in the worker and in the sampler. 0 when
/// unreadable or not Linux.
pub(crate) fn statm_anon_bytes(path: &str) -> u64 {
    statm_bytes(path).map_or(0, |(resident, shared)| resident.saturating_sub(shared))
}

/// Resident and shared (file-backed) bytes from a `statm` file; `None` when
/// unreadable or not Linux.
fn statm_bytes(path: &str) -> Option<(u64, u64)> {
    #[cfg(target_os = "linux")]
    {
        let statm = std::fs::read_to_string(path).ok()?;
        // Fields 1 and 2 (0-based) are resident and shared pages.
        let mut pages = statm.split_whitespace().skip(1).map(|v| v.parse::<u64>().ok());
        let (resident, shared) = (pages.next()??, pages.next()??);
        // The kernel's page size, not the architecture's: arm64 kernels can
        // use 16 or 64 KiB pages.
        // SAFETY: `sysconf` has no preconditions.
        let page = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).unwrap_or(4096);
        Some((resident * page, shared * page))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = path;
        None
    }
}

/// Background sampler: refreshes the shared RSS gauge every 500 ms so the
/// admission breaker reads a cheap atomic, never the filesystem, per request.
pub fn spawn_rss_sampler(admission: Arc<Admission>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(500));
        loop {
            tick.tick().await;
            admission.set_resident_bytes(resident_bytes_now());
            crate::parse_worker::running::sample(|pid| statm_anon_bytes(&format!("/proc/{pid}/statm")));
        }
    });
}
