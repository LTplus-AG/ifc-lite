// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed parse's background cache writes keep its admission.

use super::*;
use std::time::Duration;

/// #13710 review (Astra 3, then Astra on 5bbd0bb7e0): the geometry and
/// symbolic writes spawned at `Complete` keep the bytes they hold charged,
/// so the admission outlives the stream until they have ended.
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
    let _complete = live.handle_event(StreamEvent::Complete {
        stats: Default::default(),
        metadata: Default::default(),
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        symbolic_data: Default::default(),
    })
    .unwrap();
    drop(live);
    // The spawned writes have not run yet (one-thread runtime): only they
    // can be holding it now.
    assert!(weak.upgrade().is_some(), "the cache writes run uncharged");
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while weak.upgrade().is_some() {
        assert!(std::time::Instant::now() < deadline, "the cache writes never released it");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
