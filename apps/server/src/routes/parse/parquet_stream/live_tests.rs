// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed parse's background cache writes keep its admission.

use super::*;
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
