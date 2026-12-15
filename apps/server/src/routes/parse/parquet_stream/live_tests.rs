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

/// #13710 round 10 (Opus): the geometry cache fill lives in the server,
/// outside the worker's limit, and grows with the model. Past what the
/// request's charge keeps back from the worker it is dropped; the client
/// still gets every batch.
#[tokio::test]
async fn a_cache_fill_past_the_charge_is_skipped_and_the_stream_goes_on() {
    // Varied, so the tables do not compress away: about 28 MiB in all.
    let floats = || (0..3 * 400_000).map(|i| (i as f32 * 0.37).sin()).collect::<Vec<_>>();
    let surface = |id| MeshData::new(id, "IfcSlab".into(), floats(), floats(), (0..1_200_000).rev().collect(), [0.5; 4]);
    // Under a 40 MiB charge, but past the 20 MiB it keeps from the worker.
    for (charge, cached) in [(40 << 20, false), (1 << 30, true)] {
        let key = format!("live-cache-cap-{charge}");
        let mut state = crate::parity_tests::test_state(&key).await;
        state.admission = Arc::new(crate::admission::Admission::new(crate::admission::AdmissionCfg {
            max_concurrent_parses: 1,
            mem_budget_bytes: 2 << 30,
            queue_depth: 0,
            queue_timeout: Duration::from_millis(50),
            shed_pct: 0,
        }));
        let mut live = LiveStreamState::new(
            key.clone(),
            ParquetLayout::default(),
            StreamShapes::default(),
            state.cache.clone(),
            state.data_model_in_flight.begin(format!("{key}-symbolic")),
            Arc::new(state.admission.acquire(charge).await.unwrap()),
        );
        for batch_number in 1..=2 {
            let batch = StreamEvent::Batch {
                meshes: vec![surface(batch_number as u32)],
                batch_number,
                baked_basis: None,
            };
            let _sse = live.handle_event(batch).expect("the client's batch");
        }
        let _sse = live.handle_event(StreamEvent::Complete {
            stats: Default::default(),
            metadata: Default::default(),
            mesh_coordinate_space: None,
            site_transform: None,
            building_transform: None,
            symbolic_data: Default::default(),
        });
        let geometry = parquet_geometry_key(&key, ParquetLayout::default());
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut found = false;
        while !found && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
            found = state.cache.lookup(&geometry).await.unwrap().is_some();
        }
        assert_eq!(found, cached, "charge {charge}: cached {found}");
    }
}
