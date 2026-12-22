// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;
use axum::{body::to_bytes, http::Request};
use tower::ServiceExt;

// #13091: exercise the real route, parquet read, Rust tessellator and durable cache.
#[tokio::test]
async fn endpoint_serves_identical_complete_planar_artifact_and_credits_13091() {
    let fixture = crate::context::tests::Fixture::new();
    let service = Arc::new(FootprintService { manifest: fixture.write_manifest(), cache: fixture.root.join("cache"),
        inflight: Arc::new(Semaphore::new(1)), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(30, 64 * 1024 * 1024, Duration::from_secs(60)) });
    let app = routes(Some(service));
    let uri = "/api/context/footprints?west=7&south=46&east=7.1&north=46.1";
    let mut previous = None;
    for _ in 0..2 {
        let response = app.clone().oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "private, no-store");
        let etag = response.headers()[header::ETAG].to_str().unwrap().to_owned();
        let bytes = to_bytes(response.into_body(), super::super::durable::ARTIFACT_CAP).await.unwrap();
        use sha2::{Digest, Sha256};
        assert_eq!(etag, format!("\"{}\"", hex::encode(Sha256::digest(&bytes))));
        let model: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(model["metadata"]["attribution"], "IFC-Lite synthetic bounded-input test");
        assert_eq!(model["metadata"]["height_reference"], "unknown");
        assert_eq!(model["metadata"]["massing"], "disabled");
        assert_eq!(model["metadata"]["trusted_placement"], false);
        assert_eq!(model["features"][0]["id"], "swiss-a");
        assert_eq!(model["features"][0]["attributes"]["source_height"], 10.0);
        if let Some(previous) = previous { assert_eq!(bytes, previous); }
        previous = Some(bytes);
    }
    for (query, expected) in [
        ("west=-180&south=-90&east=180&north=90", StatusCode::BAD_REQUEST),
        ("west=7&south=46&east=7.251&north=46.1", StatusCode::BAD_REQUEST),
        ("west=7&south=46&east=7.1&north=46.251", StatusCode::BAD_REQUEST),
        ("west=7&south=46&east=7.25&north=46.25", StatusCode::OK),
        ("west=9&south=46&east=9.25&north=46.25", StatusCode::NOT_FOUND),
        ("west=7&south=46&east=7.1&north=46.1&url=file:///secret", StatusCode::BAD_REQUEST),
        ("west=9&south=46&east=9.1&north=46.1", StatusCode::NOT_FOUND),
    ] {
        let response = app.clone().oneshot(Request::builder().uri(format!("/api/context/footprints?{query}")).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), expected, "unexpected status for query {query}");
    }
}

#[tokio::test]
async fn disabled_and_overloaded_service_refuse_without_jobs_13091() {
    let uri = "/api/context/footprints?west=7&south=46&east=7.1&north=46.1";
    let response = routes(None).oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let service = Arc::new(FootprintService { manifest: PathBuf::from("never-read"), cache: PathBuf::from("never-written"),
        inflight: Arc::new(Semaphore::new(0)), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(30, 64 * 1024 * 1024, Duration::from_secs(60)) });
    let response = routes(Some(service)).oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[test]
fn cancellation_on_handler_drop_is_observable_13091() {
    let flag = Arc::new(AtomicBool::new(false));
    drop(CancelOnDrop(flag.clone()));
    assert!(super::super::cli::prepare_with_cancel(std::path::Path::new("unread"),
        Bounds { west: 0.0, south: 0.0, east: 0.1, north: 0.1 }, std::path::Path::new("unwritten"), &flag).err().unwrap().contains("cancelled"));
}
