// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The parse workers alive right now and their last sampled RSS, so the RSS
//! breaker (`Admission::resident_bytes`) counts their memory with the
//! server's, and stops counting a worker the moment it is gone.

use super::cap_alloc::EXIT_MEMORY_LIMIT;
use super::child::EXIT_ABANDONED;
use crate::error::ApiError;
use std::process::ExitStatus;
use std::sync::Mutex;

const MIB: u64 = 1024 * 1024;
use tokio::process::Child;

/// Running workers and their last sampled RSS.
pub(crate) struct Registry(Mutex<Vec<(u32, u64)>>);

/// The server's workers. Tests use their own [`Registry`]: this one feeds
/// `Admission::resident_bytes`, which the admission tests read.
static WORKERS: Registry = Registry::new();

impl Registry {
    pub(crate) const fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<(u32, u64)>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Refresh every running worker's RSS with `read(pid)`.
    pub(crate) fn sample(&self, read: impl Fn(u32) -> u64) {
        let pids: Vec<u32> = self.lock().iter().map(|(pid, _)| *pid).collect();
        let sampled: Vec<(u32, u64)> = pids.into_iter().map(|pid| (pid, read(pid))).collect();
        for (pid, bytes) in sampled {
            if let Some(entry) = self.lock().iter_mut().find(|(p, _)| *p == pid) {
                entry.1 = bytes;
            }
        }
    }

    /// The running workers' RSS at their last sample.
    pub(crate) fn sampled_bytes(&self) -> u64 {
        self.lock().iter().map(|(_, bytes)| bytes).sum()
    }
}

/// A worker process, listed in its [`Registry`] until it is dropped (after it
/// has been waited for, on every path).
pub(crate) struct WorkerChild {
    child: Child,
    pid: Option<u32>,
    registry: &'static Registry,
}

impl std::ops::Deref for WorkerChild {
    type Target = Child;
    fn deref(&self) -> &Child {
        &self.child
    }
}

impl std::ops::DerefMut for WorkerChild {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.child
    }
}

impl WorkerChild {
    pub(crate) fn new(child: Child) -> Self {
        Self::listed_in(child, &WORKERS)
    }

    fn listed_in(child: Child, registry: &'static Registry) -> Self {
        let pid = child.id();
        if let Some(pid) = pid {
            registry.lock().push((pid, 0));
        }
        Self { child, pid, registry }
    }
}

impl Drop for WorkerChild {
    fn drop(&mut self) {
        if let Some(pid) = self.pid {
            self.registry.lock().retain(|(p, _)| *p != pid);
        }
    }
}

/// Refresh the server's workers' RSS with `read(pid)`.
pub(crate) fn sample(read: impl Fn(u32) -> u64) {
    WORKERS.sample(read);
}

/// The server's workers' RSS at their last sample.
pub(crate) fn sampled_bytes() -> u64 {
    WORKERS.sampled_bytes()
}

/// A worker's sampled RSS counts while it runs and stops counting the moment
/// it is gone, not at the next sample: the request after a worker that hit
/// its limit must not be shed for memory that is already free.
#[cfg(all(test, unix))]
#[tokio::test]
async fn a_worker_leaves_the_sum_when_it_is_dropped() {
    static REGISTRY: Registry = Registry::new();
    let child = tokio::process::Command::new("true").spawn().expect("spawn `true`");
    let mut worker = WorkerChild::listed_in(child, &REGISTRY);
    REGISTRY.sample(|_| 7 << 30);
    assert_eq!(REGISTRY.sampled_bytes(), 7 << 30, "a running worker's sample counts");
    worker.wait().await.expect("wait");
    drop(worker);
    assert_eq!(REGISTRY.sampled_bytes(), 0, "an exited worker still counted");
}
/// How the worker ended, as the request's error; `None` for a clean exit.
pub(super) fn exit_error(status: ExitStatus, limit: u64, stopped: bool) -> Option<ApiError> {
    // Abandoned: it saw its input end. Clean only when the server ended it.
    if status.success() || (stopped && status.code() == Some(EXIT_ABANDONED)) {
        return None;
    }
    if status.code() == Some(EXIT_MEMORY_LIMIT) {
        tracing::warn!(limit, "Parse worker passed its memory limit");
        return Some(ApiError::ParseMemoryLimit {
            limit_mb: limit.div_ceil(MIB),
        });
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt as _;
        if let Some(signal) = status.signal() {
            let hint = if signal == 9 {
                " (the system ran out of memory, or the worker was stopped)"
            } else {
                ""
            };
            return Some(ApiError::ParseWorkerDied(format!(
                "killed by signal {signal}{hint}"
            )));
        }
    }
    Some(ApiError::ParseWorkerDied(format!("exited with {status}")))
}

