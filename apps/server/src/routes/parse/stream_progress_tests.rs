// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the progress-checkpoint sidecar (issue #3897).

use super::*;

/// The recorder must attach each checkpoint to the batch it accounts for.
/// The live pipeline emits Batch then the Progress that covers it, and also
/// emits Progress with NO batch before it — the leading `processed: 0`, and
/// any chunk that produced no meshes. Only the post-batch values become
/// checkpoints; the others must not shift the batch alignment by one.
#[test]
fn only_progress_events_that_follow_a_batch_become_checkpoints() {
    let mut recorder = StreamProgressRecorder::default();
    recorder.on_progress(0, 40); // leading progress, no batch yet
    recorder.on_batch();
    recorder.on_progress(12, 40);
    recorder.on_progress(19, 40); // a chunk that emitted no meshes
    recorder.on_batch();
    recorder.on_progress(40, 40);

    let progress = recorder.take();
    assert_eq!(progress.total_jobs, 40);
    assert_eq!(progress.after_batch, vec![12, 40]);
}

/// #13710: a pipeline batch cut into several frames is several `Batch`
/// events before one `Progress`. Each needs a checkpoint, or the cache's row
/// groups and the checkpoints stop lining up and a cache hit drops them.
#[test]
fn every_frame_of_a_cut_batch_gets_a_checkpoint() {
    let mut recorder = StreamProgressRecorder::default();
    recorder.on_progress(0, 10);
    recorder.on_batch();
    recorder.on_batch();
    recorder.on_batch();
    recorder.on_progress(4, 10);
    recorder.on_batch();
    recorder.on_progress(10, 10);
    assert_eq!(recorder.take().after_batch, vec![4, 4, 4, 10]);
}

/// `take` must leave the recorder empty, so a second Complete on the same
/// stream cannot re-cache the first one's checkpoints.
#[test]
fn take_empties_the_recorder() {
    let mut recorder = StreamProgressRecorder::default();
    recorder.on_batch();
    recorder.on_progress(3, 3);
    assert_eq!(recorder.take().after_batch, vec![3]);
    assert!(recorder.take().after_batch.is_empty());
}

/// A sidecar that no longer deserializes must read as absent (the caller then
/// falls back to mesh units), never as an error or a partial value.
#[tokio::test]
async fn a_corrupt_sidecar_reads_as_absent() {
    let dir = std::env::temp_dir().join(format!(
        "ifc-lite-server-test-stream-progress-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let cache = DiskCache::new(dir.to_str().unwrap()).await;

    assert!(load_stream_progress(&cache, "never-written").await.unwrap().is_none());

    cache
        .set_bytes(&stream_progress_cache_key("corrupt"), b"{not json")
        .await
        .unwrap();
    assert!(load_stream_progress(&cache, "corrupt").await.unwrap().is_none());

    let progress = StreamProgress {
        total_jobs: 7,
        after_batch: vec![3, 7],
    };
    cache_stream_progress(&cache, "good", &progress).await;
    let read_back = load_stream_progress(&cache, "good").await.unwrap().unwrap();
    assert_eq!(read_back.total_jobs, 7);
    assert_eq!(read_back.after_batch, vec![3, 7]);
}

/// #14048: `POST /parse/parquet` writes geometry but no checkpoints, so ones
/// recorded before the geometry fixes would sit beside new meshes. The old keys
/// are written out: they must not follow the constant.
#[tokio::test]
async fn issue_14048_checkpoints_from_before_the_geometry_fixes_are_not_read() {
    let dir = std::env::temp_dir().join(format!(
        "ifc-lite-server-test-stream-progress-14048-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let cache = DiskCache::new(dir.to_str().unwrap()).await;
    let old = serde_json::to_vec(&StreamProgress { total_jobs: 7, after_batch: vec![7] }).unwrap();

    for retired in [
        "-parquet-progress-v1",
        "-parquet-progress-v2",
        "-parquet-progress-v3",
        "-parquet-progress-v4",
        "-parquet-progress-v5",
        "-parquet-progress-v6",
        "-parquet-progress-v7",
        "-parquet-progress-v8",
        "-parquet-progress-v9",
        "-parquet-progress-v10",
        "-parquet-progress-v11",
        "-parquet-progress-v12",
        "-parquet-progress-v13",
    ] {
        cache.set_bytes(&format!("key{retired}"), &old).await.unwrap();
    }
    assert!(load_stream_progress(&cache, "key").await.unwrap().is_none());

    // Control: the same bytes under the current key are read.
    cache.set_bytes(&stream_progress_cache_key("key"), &old).await.unwrap();
    assert!(load_stream_progress(&cache, "key").await.unwrap().is_some());
}
