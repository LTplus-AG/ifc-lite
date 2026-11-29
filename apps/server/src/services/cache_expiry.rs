// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Age-based cache expiry (`CACHE_MAX_AGE_DAYS`).
//!
//! An entry's age is its index row's write time, the one `set_bytes` stamps
//! and a re-parse refreshes. Two halves:
//!
//! - **Reads.** [`DiskCache::lookup`] answers an expired row as a miss, so a
//!   route holding the upload re-parses and overwrites it (a fresh write
//!   time), and a read-only route answers its miss status. The row itself is
//!   left for the sweep: removing it here would cost every reader the
//!   exclusive lock.
//! - **The sweep.** [`spawn_expiry_sweeper`] runs [`DiskCache::evict_expired`]
//!   at startup and then every [`SWEEP_INTERVAL`]. It removes expired rows
//!   and reclaims their content blobs by the same rule as
//!   `DELETE /api/v1/cache/{key}` (`remove_matching_and_reclaim`): a blob
//!   another, younger row still references stays.
//!
//! `CACHE_MAX_AGE_DAYS=0` turns both off: entries are kept until deleted.

use super::cache::DiskCache;
use super::cache_remove::{classify_index_walk_error, remove_matching_and_reclaim};
use crate::error::ApiError;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::OwnedSemaphorePermit;

/// How often the expiry sweep runs after its startup pass. Ages are counted
/// in days, so an hour is at most a 1/24 overshoot at the shortest setting.
pub const SWEEP_INTERVAL: Duration = Duration::from_secs(60 * 60);

/// Wall-clock Unix milliseconds, the unit cacache stamps index rows in.
pub(crate) fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis())
}

impl DiskCache {
    /// Rows written strictly before this time are expired at `now_ms`;
    /// `None` when expiry is off.
    fn expiry_cutoff(&self, now_ms: u128) -> Option<u128> {
        self.max_age_ms.map(|age| now_ms.saturating_sub(age))
    }

    /// Whether a row written at `written` has expired at `now_ms`. A row
    /// stamped in the future (a clock that went back) has not.
    pub(crate) fn is_expired_at(&self, written: u128, now_ms: u128) -> bool {
        self.expiry_cutoff(now_ms).is_some_and(|cutoff| written < cutoff)
    }

    /// [`Self::evict_expired_at`] now.
    pub async fn evict_expired(&self) -> Result<usize, ApiError> {
        self.evict_expired_at(now_ms()).await
    }

    /// Remove every row that has expired at `now_ms` and reclaim the content
    /// blobs nothing else references. Returns the number of rows removed; `0`
    /// when expiry is off or nothing has expired.
    ///
    /// Takes the same two gates as `remove_by_key_prefix`, but waits for the
    /// index-walk permit instead of shedding: this is background work, and
    /// a `DELETE` arriving mid-sweep is the one that is shed (503 with
    /// `Retry-After`). A first, read-only walk runs with no lock held and
    /// stops at the first expired row; only if it finds one does the sweep
    /// take `write_gc_lock.write()` (pausing cache writes) for the walk that
    /// removes and reclaims. That walk re-checks every row's time under the
    /// lock, so a row rewritten since the first walk is kept.
    pub(crate) async fn evict_expired_at(&self, now_ms: u128) -> Result<usize, ApiError> {
        let Some(cutoff) = self.expiry_cutoff(now_ms) else {
            return Ok(0);
        };
        let walk_permit = Arc::clone(&self.index_walk)
            .acquire_owned()
            .await
            .map_err(|e| ApiError::Cache(format!("cache index-walk gate closed: {e}")))?;
        let cache_dir = self.cache_dir.clone();
        // The permit rides in and out of each blocking closure, as in
        // `remove_by_key_prefix`, so it covers the blocking work itself.
        let (any_expired, walk_permit): (bool, OwnedSemaphorePermit) = tokio::task::spawn_blocking(move || {
            for entry in cacache::list_sync(&cache_dir) {
                let meta = match entry {
                    Ok(meta) => meta,
                    Err(e) => match classify_index_walk_error(&cache_dir, e) {
                        Some(err) => return Err(err),
                        None => break,
                    },
                };
                if meta.time < cutoff {
                    return Ok((true, walk_permit));
                }
            }
            Ok::<_, ApiError>((false, walk_permit))
        })
        .await??;
        if !any_expired {
            return Ok(0);
        }
        let guard = Arc::clone(&self.write_gc_lock).write_owned().await;
        let cache_dir = self.cache_dir.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = guard;
            let _walk_permit = walk_permit;
            remove_matching_and_reclaim(&cache_dir, |meta| meta.time < cutoff, Vec::new())
        })
        .await?
    }
}

/// Start the expiry sweep: once now, then every [`SWEEP_INTERVAL`]. `None`
/// (nothing spawned) when `CACHE_MAX_AGE_DAYS=0`.
pub fn spawn_expiry_sweeper(cache: Arc<DiskCache>) -> Option<tokio::task::JoinHandle<()>> {
    let max_age_ms = cache.max_age_ms?;
    tracing::info!(
        max_age_days = max_age_ms / (24 * 60 * 60 * 1000),
        interval_secs = SWEEP_INTERVAL.as_secs(),
        "Cache expiry sweep active"
    );
    Some(tokio::spawn(async move {
        let mut tick = tokio::time::interval(SWEEP_INTERVAL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            // The first tick completes at once: the startup sweep.
            tick.tick().await;
            match cache.evict_expired().await {
                Ok(0) => tracing::debug!("Cache expiry sweep: nothing expired"),
                Ok(removed) => tracing::info!(removed, "Cache expiry sweep removed expired entries"),
                Err(e) => tracing::warn!(error = %e, "Cache expiry sweep failed; retrying next interval"),
            }
        }
    }))
}

#[cfg(test)]
#[path = "cache_expiry_tests.rs"]
mod cache_expiry_tests;
