// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Request admission control: bounded parse concurrency + a byte-weighted
//! memory budget + a coarse RSS circuit breaker.
//!
//! Every parse handler acquires an [`AdmissionGuard`] BEFORE buffering the
//! upload. Without this, N concurrent large uploads each buffer the full file
//! and spawn blocking decode/mesh work whose working set is a multiple of the
//! file size; nothing bounds N, so the container is OOM-killed (a full outage
//! on the single-replica deployment). The byte-weighted semaphore is the
//! load-bearing bound: total admitted upload bytes can never exceed the
//! configured budget. The CPU semaphore keeps the blocking pool from
//! thrashing, and the RSS breaker sheds load before the kernel does.
//!
//! Explicit semaphores were chosen over `tower::limit::GlobalConcurrencyLimit`:
//! the tower layer makes over-limit requests wait unboundedly with no 503/
//! `Retry-After`, wraps cheap GET routes too, and cannot express a byte budget.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::error::ApiError;

/// Tuning knobs, derived from [`crate::config::Config`] at startup.
#[derive(Debug, Clone)]
pub struct AdmissionCfg {
    /// Parse jobs allowed to run at once (CPU gate).
    pub max_concurrent_parses: usize,
    /// Total upload bytes allowed to be admitted at once. `0` disables the
    /// memory gate (the CPU gate still applies).
    pub mem_budget_bytes: u64,
    /// Requests allowed to WAIT for a permit before immediate rejection.
    pub queue_depth: usize,
    /// Longest a queued request waits for a permit before rejection.
    pub queue_timeout: std::time::Duration,
    /// RSS high-water percentage of `mem_budget_bytes` above which new parse
    /// jobs are shed outright (the circuit breaker). Inert when the budget or
    /// the sampled RSS is 0.
    pub shed_pct: u8,
}

/// One memory-budget permit spans this many upload bytes, so the semaphore's
/// permit count stays far below `Semaphore::MAX_PERMITS` even for multi-GB
/// budgets.
const BYTES_PER_PERMIT: u64 = 1024 * 1024;

/// Shared admission state (one per process, in `AppState`).
pub struct Admission {
    cpu: Arc<Semaphore>,
    /// `None` when the memory gate is disabled (`mem_budget_bytes == 0`).
    mem: Option<Arc<Semaphore>>,
    queued: AtomicUsize,
    in_flight: AtomicUsize,
    rejected_overload: AtomicU64,
    rejected_queue_full: AtomicU64,
    rejected_shed: AtomicU64,
    /// Resident set size sampled by the background loop (bytes). Tests write
    /// this directly; production writes come from [`spawn_rss_sampler`].
    resident_bytes: AtomicU64,
    cfg: AdmissionCfg,
}

/// A place in the bounded wait queue, given back on drop.
struct QueuedCount<'a>(&'a AtomicUsize);

impl Drop for QueuedCount<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// RAII permit pair; drops release the slots.
#[derive(Debug)]
pub struct AdmissionGuard {
    _cpu: OwnedSemaphorePermit,
    /// `Option` twice over: `None` when the memory gate is disabled, and
    /// taken by [`Self::into_resident`].
    mem: Option<OwnedSemaphorePermit>,
    admission: Arc<Admission>,
}

/// A parse's charge beside its model, and its worker's cap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParseLimit { pub charge: u64, pub cap: u64 }

/// The byte reservation of a finished job whose result is still in memory
/// (#7676, SERVER-7): a response body a client has not drained yet. Holds no
/// CPU slot, because draining computes nothing, but keeps the bytes charged
/// against the budget until the body is dropped, because a slow reader keeps
/// every one of them resident for up to the write-idle timeout.
///
/// Clones share the one reservation, released when the last is dropped: a
/// background cache write of the same bytes holds one (#13710).
#[derive(Debug, Clone)]
pub struct ResidentBytes {
    _mem: Option<Arc<OwnedSemaphorePermit>>,
}

// `AdmissionGuard`'s sizing and hand-off methods (`shrink_to`, `reserved`,
// `grow_to`, `into_resident`).
#[path = "admission_guard.rs"]
mod guard;

impl std::fmt::Debug for Admission {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Admission")
            .field("cfg", &self.cfg)
            .field("in_flight", &self.in_flight.load(Ordering::Relaxed))
            .field("queued", &self.queued.load(Ordering::Relaxed))
            .finish()
    }
}

impl Drop for AdmissionGuard {
    fn drop(&mut self) {
        self.admission.in_flight.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Admission {
    pub fn new(cfg: AdmissionCfg) -> Self {
        let mem = (cfg.mem_budget_bytes > 0).then(|| {
            let permits = (cfg.mem_budget_bytes / BYTES_PER_PERMIT).max(1) as usize;
            Arc::new(Semaphore::new(permits))
        });
        Self {
            cpu: Arc::new(Semaphore::new(cfg.max_concurrent_parses.max(1))),
            mem,
            queued: AtomicUsize::new(0),
            in_flight: AtomicUsize::new(0),
            rejected_overload: AtomicU64::new(0),
            rejected_queue_full: AtomicU64::new(0),
            rejected_shed: AtomicU64::new(0),
            resident_bytes: AtomicU64::new(0),
            cfg,
        }
    }

    /// Admit one parse job that will hold up to `reserve_bytes`.
    ///
    /// Multipart rarely declares a length up front, so upload routes reserve
    /// their whole upload ceiling (`MAX_FILE_SIZE_MB`) while the body
    /// arrives, then resize the charge to the parse's own once its size is
    /// known (`upload::charge_parse`). Cache reads reserve the stored entry's
    /// size, which the index knows up front; one above the whole budget runs
    /// alone (see [`Self::permits_clamped`]). An upload's reservation never
    /// exceeds the budget, and its parse charge is refused rather than
    /// clamped (`AdmissionGuard::resize_to`).
    pub async fn acquire(self: &Arc<Self>, reserve_bytes: u64) -> Result<AdmissionGuard, ApiError> {
        // 1. RSS circuit breaker: shed before the kernel OOM-killer does.
        self.check_shed()?;
        let memory_permits = self.permits_clamped(reserve_bytes);

        // 2. CPU slot: non-blocking first - a free slot admits regardless of
        // queue configuration. Only WAITERS are subject to the bounded queue:
        // reject outright when enough requests are already waiting, otherwise
        // wait for a slot up to the queue timeout.
        let cpu = match Arc::clone(&self.cpu).try_acquire_owned() {
            Ok(permit) => permit,
            Err(_) => {
                let _queued = self.enter_queue()?;
                match tokio::time::timeout(
                    self.cfg.queue_timeout,
                    Arc::clone(&self.cpu).acquire_owned(),
                )
                .await
                {
                    Ok(Ok(permit)) => permit,
                    _ => return Err(self.overloaded()),
                }
            }
        };

        // 3. Byte-weighted memory permits (bounded wait).
        //
        // Ordering is deliberate: CPU first, THEN memory. Memory-first would
        // let up to queue_depth waiters pin budget BYTES while queueing for a
        // CPU slot - the scarcer resource held longest. CPU-first bounds the
        // number of memory waiters to max_concurrent_parses, and a CPU permit
        // held briefly while memory times out costs only that waiter's slot.
        let mem = if let Some(mem) = &self.mem {
            match tokio::time::timeout(
                self.cfg.queue_timeout,
                Arc::clone(mem).acquire_many_owned(memory_permits),
            )
            .await
            {
                Ok(Ok(permit)) => Some(permit),
                _ => return Err(self.overloaded()),
            }
        } else {
            None
        };

        self.in_flight.fetch_add(1, Ordering::Relaxed);
        Ok(AdmissionGuard { _cpu: cpu, mem, admission: Arc::clone(self) })
    }

    /// Admit a job that computes nothing but holds `bytes` in memory until
    /// its response is drained (#7676, SERVER-6): a cache read handing a
    /// stored entry to a client.
    ///
    /// Charged against the byte budget only. A read must not queue behind a
    /// minutes-long parse for a CPU slot it never uses (on a one-slot host
    /// every data-model fetch after a parse would wait out the queue and
    /// 503), and the bytes are what it actually costs. A waiter counts
    /// against the same bounded queue a parse does, and the RSS breaker
    /// applies. With the byte gate disabled (`IFC_MEM_BUDGET_MB=0`) nothing
    /// bounds resident bytes, for reads as for every other route.
    pub async fn acquire_resident(self: &Arc<Self>, bytes: u64) -> Result<ResidentBytes, ApiError> {
        self.check_shed()?;
        let Some(mem) = &self.mem else {
            return Ok(ResidentBytes { _mem: None });
        };
        let want = self.permits_clamped(bytes);
        if let Ok(permit) = Arc::clone(mem).try_acquire_many_owned(want) {
            return Ok(ResidentBytes { _mem: Some(Arc::new(permit)) });
        }
        let _queued = self.enter_queue()?;
        match tokio::time::timeout(self.cfg.queue_timeout, Arc::clone(mem).acquire_many_owned(want)).await {
            Ok(Ok(permit)) => Ok(ResidentBytes { _mem: Some(Arc::new(permit)) }),
            _ => Err(self.overloaded()),
        }
    }

    /// `permits` more byte permits for a job that already holds some: a
    /// try first, then a bounded, queued wait. `None` with the gate disabled.
    async fn acquire_more(self: &Arc<Self>, permits: u32) -> Result<Option<OwnedSemaphorePermit>, ApiError> {
        let Some(mem) = &self.mem else {
            return Ok(None);
        };
        if let Ok(permit) = Arc::clone(mem).try_acquire_many_owned(permits) {
            return Ok(Some(permit));
        }
        let _queued = self.enter_queue()?;
        match tokio::time::timeout(self.cfg.queue_timeout, Arc::clone(mem).acquire_many_owned(permits)).await {
            Ok(Ok(permit)) => Ok(Some(permit)),
            _ => Err(self.overloaded()),
        }
    }

    /// The RSS circuit breaker: shed before the kernel OOM-killer does.
    fn check_shed(&self) -> Result<(), ApiError> {
        if self.is_shedding() {
            self.rejected_shed.fetch_add(1, Ordering::Relaxed);
            return Err(ApiError::Overloaded {
                retry_after_secs: self.cfg.queue_timeout.as_secs().max(1) * 2,
            });
        }
        Ok(())
    }

    /// Take a place in the bounded wait queue, or refuse when it is full.
    /// The place is given back when the returned value drops.
    fn enter_queue(&self) -> Result<QueuedCount<'_>, ApiError> {
        // Reserve the queue slot atomically (CAS): a load-then-add would let
        // concurrent waiters race past the depth check.
        let mut cur = self.queued.load(Ordering::Relaxed);
        loop {
            if cur >= self.cfg.queue_depth {
                self.rejected_queue_full.fetch_add(1, Ordering::Relaxed);
                return Err(ApiError::Overloaded {
                    retry_after_secs: self.cfg.queue_timeout.as_secs().max(1),
                });
            }
            match self.queued.compare_exchange_weak(cur, cur + 1, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => return Ok(QueuedCount(&self.queued)),
                Err(actual) => cur = actual,
            }
        }
    }

    /// A waiter that timed out.
    fn overloaded(&self) -> ApiError {
        self.rejected_overload.fetch_add(1, Ordering::Relaxed);
        ApiError::Overloaded {
            retry_after_secs: self.cfg.queue_timeout.as_secs().max(1),
        }
    }

    /// Memory permits for `bytes`. More than the whole budget can never be
    /// held, so it is refused rather than clamped (which would admit the job
    /// charged less than it holds).
    fn permits_for(&self, bytes: u64) -> Result<u32, ApiError> {
        let budget_permits = (self.cfg.mem_budget_bytes / BYTES_PER_PERMIT).max(1);
        let want = bytes.div_ceil(BYTES_PER_PERMIT).max(1);
        if self.mem.is_some() && want > budget_permits {
            return Err(ApiError::OverMemoryBudget {
                needed_mb: want,
                budget_mb: self.cfg.mem_budget_bytes / BYTES_PER_PERMIT,
            });
        }
        Ok(u32::try_from(want.min(budget_permits)).unwrap_or(u32::MAX))
    }

    /// Memory permits for a cache read of `bytes`, at most the whole budget:
    /// a read larger than that runs alone. Its charge is an estimate (stored
    /// size times the copies a decode makes) of an entry a parse within the
    /// budget wrote, so refusing it would refuse that entry forever.
    fn permits_clamped(&self, bytes: u64) -> u32 {
        let budget_permits = (self.cfg.mem_budget_bytes / BYTES_PER_PERMIT).max(1);
        let permits = bytes.div_ceil(BYTES_PER_PERMIT).clamp(1, budget_permits);
        u32::try_from(permits).unwrap_or(u32::MAX)
    }

    /// A `model_bytes` parse's charge beside its model (`factor` times it, at
    /// least `floor`, at most the budget's room beside the model, which may
    /// be under the floor) and its worker's cap: all of that room. A peak
    /// depends on the geometry (curved solids pass 100x), so a fixed multiple
    /// would refuse valid models; the RSS breaker sheds new work while
    /// parses run past their charges. Only a model that fills the budget is
    /// refused. Both `0` with the byte gate disabled.
    pub fn parse_limit(&self, model_bytes: u64, factor: u64, floor: u64) -> Result<ParseLimit, ApiError> {
        if self.mem.is_none() {
            return Ok(ParseLimit { charge: 0, cap: 0 });
        }
        let model = model_bytes.div_ceil(BYTES_PER_PERMIT).saturating_mul(BYTES_PER_PERMIT);
        let room = (self.cfg.mem_budget_bytes / BYTES_PER_PERMIT * BYTES_PER_PERMIT).saturating_sub(model);
        if room == 0 {
            return Err(ApiError::OverMemoryBudget {
                needed_mb: model.saturating_add(BYTES_PER_PERMIT).div_ceil(BYTES_PER_PERMIT),
                budget_mb: self.cfg.mem_budget_bytes / BYTES_PER_PERMIT,
            });
        }
        Ok(ParseLimit {
            charge: model_bytes.saturating_mul(factor).max(floor).min(room),
            cap: room,
        })
    }

    /// Current sampled resident set size in bytes (0 = unknown/not sampled):
    /// the server's, plus each running parse worker's last sample. A worker
    /// leaves the sum as soon as it has exited, not at the next sample.
    pub fn resident_bytes(&self) -> u64 {
        self.resident_bytes.load(Ordering::Relaxed) + crate::parse_worker::running::sampled_bytes()
    }

    /// True when the RSS breaker would currently shed new work (readiness).
    pub fn is_shedding(&self) -> bool {
        if self.cfg.mem_budget_bytes == 0 || self.cfg.shed_pct == 0 {
            return false;
        }
        let rss = self.resident_bytes();
        rss > 0 && rss >= self.cfg.mem_budget_bytes / 100 * self.cfg.shed_pct as u64
    }

    /// Prometheus text exposition of the admission gauges/counters.
    pub fn metrics_text(&self) -> String {
        format!(
            "# TYPE ifc_server_resident_bytes gauge\n\
             ifc_server_resident_bytes {}\n\
             # TYPE ifc_server_mem_budget_bytes gauge\n\
             ifc_server_mem_budget_bytes {}\n\
             # TYPE ifc_server_admission_in_flight gauge\n\
             ifc_server_admission_in_flight {}\n\
             # TYPE ifc_server_admission_queued gauge\n\
             ifc_server_admission_queued {}\n\
             # TYPE ifc_server_admission_rejected_total counter\n\
             ifc_server_admission_rejected_total{{reason=\"overloaded\"}} {}\n\
             ifc_server_admission_rejected_total{{reason=\"queue_full\"}} {}\n\
             ifc_server_admission_rejected_total{{reason=\"rss_shed\"}} {}\n",
            self.resident_bytes(),
            self.cfg.mem_budget_bytes,
            self.in_flight.load(Ordering::Relaxed),
            self.queued.load(Ordering::Relaxed),
            self.rejected_overload.load(Ordering::Relaxed),
            self.rejected_queue_full.load(Ordering::Relaxed),
            self.rejected_shed.load(Ordering::Relaxed),
        )
    }

    /// Test/simulation hook: set the sampled RSS directly.
    pub fn set_resident_bytes(&self, bytes: u64) {
        self.resident_bytes.store(bytes, Ordering::Relaxed);
    }
}

// RSS sampling (the breaker's input) lives in a sibling, kept out of this
// module to stay under the module-size budget.
#[path = "admission_rss.rs"]
pub(crate) mod rss;
pub use rss::spawn_rss_sampler;

// The unit tests live in the ratchet-exempt sibling file `admission_tests.rs`
// (kept out of this module to stay under the module-size budget). `#[path]`
// points at the sibling while it remains a child module, so `use super::*`
// still reaches this file's private helpers.
#[cfg(test)]
#[path = "admission_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "admission_resize_tests.rs"]
mod resize_tests;
