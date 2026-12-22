// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The worker process: `ifc-lite-server --parse-worker`. Reads one job from
//! stdin, runs it under the memory limit, writes its frames to stdout, exits.

use super::protocol::{read_input, JobKind};
use super::{cap_alloc, run_reporting, WriteEmit, LIMIT_ENV};
use std::io::{self, BufWriter, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// The exit of a worker whose server stopped waiting for it.
pub(super) const EXIT_ABANDONED: i32 = 87;
/// No geometry may run without the large-stack pool.
pub(super) const EXIT_POOL_FAILED: i32 = 88;

/// Run the worker. Never returns to the server's `main`.
pub fn worker_main() -> ! {
    // First, so the job's own allocations are all counted.
    let limit = std::env::var(LIMIT_ENV)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    cap_alloc::set_limit(limit);
    prefer_this_process_for_the_oom_killer();
    watch_resident_set(limit);

    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()))
        .with_writer(io::stderr)
        .try_init();

    let mut stdin = io::stdin().lock();
    let (job, content) = match read_input(&mut stdin) {
        Ok(input) => input,
        Err(e) => {
            eprintln!("parse worker: unreadable job: {e}");
            std::process::exit(2);
        }
    };
    drop(stdin);

    let cancel = Arc::new(AtomicBool::new(false));
    watch_stdin(job.kind, Arc::clone(&cancel));

    if let Err(e) = ifc_lite_processing::geometry_pool_builder()
        .num_threads(job.worker_threads.max(1))
        .build_global()
    {
        // Continuing would let the first parallel iterator initialize
        // Rayon's default pool with stacks too small for deep CSG.
        eprintln!("parse worker: cannot initialize large-stack geometry pool: {e}");
        std::process::exit(EXIT_POOL_FAILED);
    }

    let emit = WriteEmit(Mutex::new(BufWriter::with_capacity(1 << 20, io::stdout())));
    // Unreported means the server stopped reading: abandoned, which keeps
    // the server's own error when it stopped us and fails the parse when not.
    let reported = run_reporting(&job, content, &emit, &cancel);
    std::process::exit(if reported { 0 } else { EXIT_ABANDONED });
}

/// The server holds the worker's stdin until the worker has exited, so its
/// end means the server is done with the job: it ended a stream (the client
/// went away), it dropped the request, or it is gone itself (its pipes close
/// even when it is killed). A full job's answer then has no reader, so it
/// exits at once. A stream stops meshing but may still owe the data model,
/// so it runs on until the server itself is gone (this process is handed to
/// another parent), however stuck the job is. On Windows, where a process is
/// not re-parented, a stream runs to its end.
fn watch_stdin(kind: JobKind, cancel: Arc<AtomicBool>) {
    #[cfg(unix)]
    let server = std::os::unix::process::parent_id();
    std::thread::spawn(move || {
        let _ = io::stdin().lock().read_to_end(&mut Vec::new());
        cancel.store(true, Ordering::Relaxed);
        if matches!(kind, JobKind::Stream | JobKind::StreamWithDataModel) {
            #[cfg(not(unix))]
            return;
            #[cfg(unix)]
            while std::os::unix::process::parent_id() == server {
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
        }
        cap_alloc::exit_now(EXIT_ABANDONED);
    });
}

/// The heap count misses what the process maps outside the allocator
/// (thread stacks, mmaps) and the allocator's own overhead. On Linux a
/// thread checks the anonymous resident set (resident minus file-backed
/// pages) every 20 ms and ends the worker the same way once it passes the
/// limit. Elsewhere only the heap count applies.
fn watch_resident_set(limit: u64) {
    #[cfg(target_os = "linux")]
    if limit != 0 {
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if crate::admission::rss::statm_anon_bytes("/proc/self/statm") > limit {
                cap_alloc::exceeded();
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = limit;
}

/// Ask the kernel to pick this worker, not the server, when the box itself
/// runs out of memory. Raising one's own score needs no privilege.
fn prefer_this_process_for_the_oom_killer() {
    #[cfg(target_os = "linux")]
    let _ = std::fs::write("/proc/self/oom_score_adj", "1000");
}
