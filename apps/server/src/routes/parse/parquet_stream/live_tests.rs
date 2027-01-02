// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed parse's background cache writes keep its admission.

use super::*;
use crate::services::parquet_replay_batches::split_into_batches;
use std::time::Duration;

/// #13710 review (Astra 3, then Astra on 5bbd0bb7e0): the geometry and
/// symbolic writes spawned at `Complete` keep the bytes they hold charged,
/// so the admission outlives the stream until both have ended.
#[tokio::test]
async fn the_background_cache_writes_hold_the_admission_until_they_end() {
    let state = crate::parity_tests::test_state("live-cache-holds").await;
    let admission = Arc::new(state.admission.acquire(0).await.unwrap());
    let weak = Arc::downgrade(&admission);
    let mut live = LiveStreamState::new(
        "live-cache-holds".into(),
        ParquetLayout::default(),
        StreamShapes::default(),
        state.cache.clone(),
        state.data_model_in_flight.begin("live-cache-holds-symbolic".into()),
        admission,
        0,
    );
    let wall = MeshData::new(
        7,
        "IfcWall".into(),
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        vec![0, 1, 2],
        [0.5, 0.5, 0.5, 1.0],
    );
    // A garbage collection holds every write, as in the review's repro.
    let paused = state.cache.pause_writes_for_tests().await;
    let events = [
        StreamEvent::Batch {
            meshes: vec![wall],
            batch_number: 1,
            baked_basis: None,
        },
        StreamEvent::Complete {
            stats: Default::default(),
            metadata: Default::default(),
            mesh_coordinate_space: None,
            site_transform: None,
            building_transform: None,
            symbolic_data: Default::default(),
        },
    ];
    for event in events {
        let _sse = live.handle_event(event);
    }
    drop(live);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        weak.strong_count(),
        2,
        "the geometry and symbolic writes, both waiting, each hold the admission"
    );
    drop(paused);
    assert!(
        crate::parity_tests::released(&weak, Duration::from_secs(5)).await,
        "the cache writes never released it"
    );
}

/// Stream `batches` through a parquet stream made with `limit`, calling
/// `each` after every batch, and return the length of the geometry it
/// cached, if any. The admission is charged far more than `limit`, so a fill
/// sized from the charge instead of the limit would show.
async fn stream_through(
    key: &str,
    limit: u64,
    batches: impl IntoIterator<Item = Vec<MeshData>>,
    mut each: impl FnMut(&LiveStreamState),
) -> Option<usize> {
    let state = crate::parity_tests::test_state(key).await;
    let mut live = LiveStreamState::new(
        key.to_string(),
        ParquetLayout::default(),
        StreamShapes::default(),
        state.cache.clone(),
        state.data_model_in_flight.begin(format!("{key}-symbolic")),
        Arc::new(state.admission.acquire(2 << 30).await.unwrap()),
        limit,
    );
    for (i, meshes) in batches.into_iter().enumerate() {
        let batch = StreamEvent::Batch { meshes, batch_number: i + 1, baked_basis: None };
        let _sse = live.handle_event(batch).expect("the client's batch");
        each(&live);
    }
    let _sse = live.handle_event(StreamEvent::Complete {
        stats: Default::default(),
        metadata: Default::default(),
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        symbolic_data: Default::default(),
    });
    let geometry = parquet_geometry_key(key, ParquetLayout::default());
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while std::time::Instant::now() < deadline {
        // Taken before the lookup, so a write that lands between the two is seen.
        let done = Arc::strong_count(&live.cache_writer) == 1 && live.cache_writer.lock().unwrap().is_none();
        if let Some(blob) = state.cache.lookup(&geometry).await.unwrap() {
            return Some(blob.size() as usize);
        }
        if done {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    None
}

/// A surface of `vertices` varied floats, so its tables do not compress away.
fn surface(id: u32, vertices: usize) -> MeshData {
    let floats = || (0..3 * vertices).map(|i| ((i + id as usize) as f32 * 0.37).sin()).collect::<Vec<_>>();
    MeshData::new(id, "IfcSlab".into(), floats(), floats(), (0..3 * vertices as u32).rev().collect(), [0.5; 4])
}

/// #13710 round 10 (Opus), rounds 11-12: the geometry cache fill lives in
/// the server, outside the worker's limit, and grows with the model. Past its
/// share of the stream's limit (`stream_limits`, from the limit the state is
/// made with, not the admission's charge) it is dropped; the client still
/// gets every batch.
#[tokio::test]
async fn a_cache_fill_past_its_share_is_skipped_and_the_stream_goes_on() {
    // About 28 MiB in all. A 100 MiB limit leaves the fill 12.5 MiB, 1 GiB
    // about 77 MiB.
    for (limit, cached) in [(100u64 << 20, false), (1 << 30, true)] {
        let batches = (1..=2).map(|id| vec![surface(id, 400_000)]);
        let found = stream_through(&format!("live-cache-cap-{limit}"), limit, batches, |_| {}).await;
        assert_eq!(found.is_some(), cached, "limit {limit}: cached {found:?}");
    }
}

/// #13710 round 12 (Astra): one large write took the fill past its share
/// before the check after the batch (16 to 19 MiB at a 200 MiB limit). The
/// budget is taken before each chunk is allocated, so it never passes.
#[tokio::test]
async fn a_large_batch_never_takes_the_fill_past_its_share() {
    let limit = 200u64 << 20;
    let fill = crate::parse_worker::stream_limits(limit).fill as usize;
    let batches = (1..=5).map(|id| vec![surface(id, 150_000)]);
    let mut peak = 0;
    stream_through("live-cache-large-batch", limit, batches, |live| {
        if let Some(writer) = live.cache_writer.lock().unwrap().as_ref() {
            peak = peak.max(writer.allocated());
        }
    })
    .await;
    assert!(peak <= fill, "the fill held {peak} bytes against {fill}");
}

/// #13710 round 12 (Astra): the footers are written at the finish, after
/// the last batch's check; 2,000 one-mesh batches at a 48 MiB limit cached
/// 8.1 MB against a 6 MiB share. They are written within the budget now, so
/// what is cached never passes the share.
#[tokio::test]
async fn the_cache_finish_stays_within_the_fill_share() {
    let limit = 48u64 << 20;
    let fill = crate::parse_worker::stream_limits(limit).fill as usize;
    let batches = (1..=2000).map(|id| vec![surface(id, 24)]);
    let cached = stream_through("live-cache-finish", limit, batches, |_| {}).await;
    assert!(cached.is_none_or(|len| len <= fill), "cached {cached:?} against {fill}");
}

/// #15259: live finalization publishes the exact frame, including batch
/// boundaries needed by the cache-hit reader.
#[tokio::test]
async fn finalized_stream_is_readable_and_replayable_from_disk() {
    let key = "live-cache-sections";
    let state = crate::parity_tests::test_state(key).await;
    let layout = ParquetLayout::Flat;
    let triangle = |id| MeshData::new(
        id,
        "IfcSlab".into(),
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0].repeat(3),
        vec![0, 1, 2],
        [0.5; 4],
    );
    let batches = [vec![triangle(1)], vec![triangle(2), triangle(3)]];
    let mut writer = StreamingParquetCacheWriter::new(layout).unwrap();
    let mut reference = StreamingParquetCacheWriter::new(layout).unwrap();
    for batch in &batches {
        writer.append(batch).unwrap();
        reference.append(batch).unwrap();
    }
    let inner = reference.finish().unwrap();
    let geometry_len = (inner.len() as u32).to_le_bytes();
    let expected = [geometry_len.as_slice(), &inner, &[0; 4]].concat();

    let geometry_key = parquet_geometry_key(key, layout);
    finalize_stream_cache(CompleteCacheJob {
        cache: state.cache.clone(),
        cache_key: key.into(),
        layout,
        writer: Arc::new(Mutex::new(Some(writer))),
        stats: Default::default(),
        metadata: Default::default(),
        recorded_progress: StreamProgressRecorder::default().take(),
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        _admission: Arc::new(state.admission.acquire(0).await.unwrap()),
    }).await;

    let (bytes, entry) = state.cache.read_usable_entry(&geometry_key).await.unwrap().unwrap();
    assert_eq!(entry.size(), expected.len() as u64);
    assert!(bytes == expected, "the published cache frame changed");
    let batches = split_into_batches(&bytes[4..4 + inner.len()]).unwrap();
    assert_eq!(batches.iter().map(|batch| batch.mesh_count).collect::<Vec<_>>(), [1, 2]);
}
