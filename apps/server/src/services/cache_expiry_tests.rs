// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `CACHE_MAX_AGE_DAYS`: expired rows are misses on read and are removed by
//! the sweep. Age is the index row's write time, so a test either stamps a
//! row with an old time (cacache's `WriteOpts::time`) or hands the sweep a
//! later "now"; nothing sleeps.

use super::*;
use std::path::{Path, PathBuf};

const DAY_MS: u128 = 24 * 60 * 60 * 1000;

async fn fresh(label: &str, max_age_days: u64) -> (DiskCache, PathBuf) {
    let dir = std::env::temp_dir().join(format!("ifc-lite-server-cache-expiry-{}-{label}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let cache = DiskCache::new(dir.to_str().unwrap()).await.with_max_age_days(max_age_days);
    (cache, dir)
}

/// Write `data` under `key` with its index row stamped at `time` (Unix ms),
/// the way an entry written that long ago looks on disk.
async fn write_at(dir: &Path, key: &str, data: &[u8], time: u128) {
    use futures::io::AsyncWriteExt;
    let mut writer = cacache::WriteOpts::new().size(data.len()).time(time).open(dir, key).await.unwrap();
    writer.write_all(data).await.unwrap();
    writer.commit().await.unwrap();
}

async fn has_row(dir: &Path, key: &str) -> bool {
    cacache::metadata(dir, key).await.unwrap().is_some()
}

async fn blob_present(dir: &Path, data: &[u8]) -> bool {
    cacache::exists(dir, &cacache::Integrity::from(data)).await
}

#[tokio::test]
async fn zero_days_turns_expiry_off() {
    let (cache, dir) = fresh("off", 0).await;
    assert!(cache.max_age_ms.is_none());
    write_at(&dir, "ancient", b"old", 1).await;

    assert!(cache.lookup("ancient").await.unwrap().is_some(), "expiry off, yet an old row was a miss");
    assert_eq!(cache.evict_expired().await.unwrap(), 0);
    assert!(has_row(&dir, "ancient").await);
    assert!(spawn_expiry_sweeper(std::sync::Arc::new(cache)).is_none(), "a sweeper was spawned with expiry off");
}

#[tokio::test]
async fn the_cutoff_is_exclusive_and_a_future_stamp_is_not_expired() {
    let (cache, _dir) = fresh("cutoff", 1).await;
    let now = 10 * DAY_MS;
    assert!(cache.is_expired_at(now - DAY_MS - 1, now));
    assert!(!cache.is_expired_at(now - DAY_MS, now), "exactly max-age old is not yet expired");
    assert!(!cache.is_expired_at(now + DAY_MS, now), "a row stamped after now (clock went back) expired");
}

#[tokio::test]
async fn an_expired_row_is_a_miss_on_read_and_a_younger_one_is_not() {
    let (cache, dir) = fresh("read", 1).await;
    let now = now_ms();
    write_at(&dir, "old", b"old bytes", now - 2 * DAY_MS).await;
    write_at(&dir, "young", b"young bytes", now - DAY_MS / 2).await;

    assert!(cache.lookup("old").await.unwrap().is_none(), "an entry past CACHE_MAX_AGE_DAYS was a hit");
    assert!(cache.read_usable("old").await.unwrap().is_none());
    assert_eq!(cache.read_usable("young").await.unwrap().as_deref(), Some(&b"young bytes"[..]));
    // A read leaves the row for the sweep (no exclusive lock on the read path).
    assert!(has_row(&dir, "old").await);

    // A re-parse overwrites it with a fresh write time, and it is a hit again.
    cache.set_bytes("old", b"old bytes").await.unwrap();
    assert_eq!(cache.read_usable("old").await.unwrap().as_deref(), Some(&b"old bytes"[..]));
}

#[tokio::test]
async fn the_sweep_removes_expired_rows_and_their_blobs_and_keeps_young_ones() {
    let (cache, dir) = fresh("sweep", 7).await;
    let now = now_ms();
    write_at(&dir, "a", b"expired a", now - 8 * DAY_MS).await;
    write_at(&dir, "b", b"expired b", now - 30 * DAY_MS).await;
    write_at(&dir, "c", b"young c", now - 6 * DAY_MS).await;

    assert_eq!(cache.evict_expired_at(now).await.unwrap(), 2);
    assert!(!has_row(&dir, "a").await && !has_row(&dir, "b").await, "an expired row survived the sweep");
    assert!(!blob_present(&dir, b"expired a").await, "an expired entry's blob was not reclaimed");
    assert!(!blob_present(&dir, b"expired b").await, "an expired entry's blob was not reclaimed");
    assert_eq!(cache.read_usable("c").await.unwrap().as_deref(), Some(&b"young c"[..]));

    assert_eq!(cache.evict_expired_at(now).await.unwrap(), 0, "a second sweep found more to remove");
}

/// The store is content-addressed: an expired row and a young one can share
/// a blob. The expired row goes; the blob, still referenced, stays.
#[tokio::test]
async fn the_sweep_keeps_a_blob_a_young_row_still_references() {
    let (cache, dir) = fresh("shared", 1).await;
    let now = now_ms();
    write_at(&dir, "old", b"same output", now - 3 * DAY_MS).await;
    write_at(&dir, "new", b"same output", now).await;

    assert_eq!(cache.evict_expired_at(now).await.unwrap(), 1);
    assert!(!has_row(&dir, "old").await);
    assert_eq!(cache.read_usable("new").await.unwrap().as_deref(), Some(&b"same output"[..]));
}

/// Entries written through the server's own write path age out once the
/// (injected) clock passes the configured age, and not before.
#[tokio::test]
async fn entries_written_now_expire_only_once_the_age_has_passed() {
    let (cache, dir) = fresh("clock", 1).await;
    cache.set_bytes("k1", b"one").await.unwrap();
    cache.set("k2", &"two").await.unwrap();
    let now = now_ms();

    assert_eq!(cache.evict_expired_at(now + DAY_MS / 2).await.unwrap(), 0);
    assert!(has_row(&dir, "k1").await && has_row(&dir, "k2").await);

    assert_eq!(cache.evict_expired_at(now + 2 * DAY_MS).await.unwrap(), 2);
    assert!(!has_row(&dir, "k1").await && !has_row(&dir, "k2").await);
}

#[tokio::test]
async fn sweeping_a_cache_nothing_was_written_to_is_a_no_op() {
    let (cache, _dir) = fresh("empty", 1).await;
    assert_eq!(cache.evict_expired().await.unwrap(), 0);
}

/// The sweeper's first pass runs at startup, not one interval later.
#[tokio::test]
async fn the_sweeper_runs_a_pass_at_startup() {
    let (cache, dir) = fresh("startup", 1).await;
    write_at(&dir, "old", b"startup old", now_ms() - 2 * DAY_MS).await;
    let handle = spawn_expiry_sweeper(std::sync::Arc::new(cache)).expect("expiry is on");

    let swept = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while has_row(&dir, "old").await {
            tokio::task::yield_now().await;
        }
    })
    .await;
    handle.abort();
    assert!(swept.is_ok(), "the startup sweep did not remove an expired row");
}
