// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Handler-level tests for the binary Parquet parse endpoint's cache-hit path
//! (`parse_parquet`, `POST /api/v1/parse/parquet`) — never mutation-tested
//! before round 31. The service-level Parquet serializers already have
//! coverage in `services::parquet::parquet_tests`; this file targets the
//! route's own cache lookup, which the service tests can't reach.

use super::cache_keys::{data_model_cache_key, request_cache_key, symbolic_cache_key};
use super::worker_thread_tests::{
    assert_off_the_worker, await_threads_that_logged, record_event_threads, SYMBOLIC_ENCODED,
};
use super::ParseQuery;
use crate::config::Config;
use crate::services::cache::DiskCache;
use crate::{build_router, AppState};
use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use ifc_lite_processing::TessellationQuality;
use std::sync::Arc;
use tower::ServiceExt;

const BOUNDARY: &str = "ifclite-r31-parquet-boundary";

fn multipart_body(content: &[u8]) -> (String, Vec<u8>) {
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"t.ifc\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(content);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={BOUNDARY}"), body)
}

async fn test_state(label: &str) -> AppState {
    let dir = std::env::temp_dir().join(format!(
        "ifc-lite-server-r31-parquet-{}-{}",
        std::process::id(),
        label
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let cache = Arc::new(DiskCache::new(dir.to_str().unwrap()).await);
    AppState {
        cache,
        config: Arc::new(Config::from_env()),
        admission: Arc::new(crate::admission::Admission::new(
            crate::admission::AdmissionCfg {
                max_concurrent_parses: 4,
                mem_budget_bytes: 0,
                queue_depth: 8,
                queue_timeout: std::time::Duration::from_millis(100),
                shed_pct: 85,
            },
        )),
        data_model_in_flight: Arc::new(crate::in_flight::InFlightKeys::default()),
    }
}

/// A cache HIT in `parse_parquet` must return the geometry blob as the body
/// and the metadata blob as the `X-IFC-Metadata` header — NOT the other way
/// around. Seeds the two cache entries directly (bypassing the write path
/// entirely, so this is deterministic, no background-task race) with
/// distinguishable payloads, then asserts each lands on the side the client
/// actually reads it from.
#[tokio::test]
async fn parquet_cache_hit_does_not_swap_body_and_metadata() {
    let state = test_state("swap").await;
    // STEP-signed so the upload is admitted; never parsed, the cache answers.
    let content = b"ISO-10303-21;/* cache-hit probe */";
    let query = ParseQuery::default();
    let cache_key = request_cache_key(content, &query, TessellationQuality::default());
    let parquet_key = format!("{cache_key}-parquet-v16");
    let metadata_key = format!("{cache_key}-parquet-metadata-v10");

    state
        .cache
        .set_bytes(&parquet_key, b"GEOMETRY-PAYLOAD")
        .await
        .expect("seed geometry cache entry");
    state
        .cache
        .set_bytes(&metadata_key, b"METADATA-PAYLOAD")
        .await
        .expect("seed metadata cache entry");
    // A geometry hit also requires a data model at the current payload
    // version (#3869); this test is about which side each blob lands on.
    state
        .cache
        .set_bytes(&data_model_cache_key(&cache_key, crate::services::DataModelEntities::All), b"DATA-MODEL-PAYLOAD")
        .await
        .expect("seed data model cache entry");
    super::cache_keys::cache_symbolic_data(&state.cache, &cache_key,
        &ifc_lite_processing::SymbolicDataWithProvenance::default()).await;

    let (content_type, body) = multipart_body(content);
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/parse/parquet")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let header_value = response
        .headers()
        .get("X-IFC-Metadata")
        .expect("cache hit must carry X-IFC-Metadata")
        .to_str()
        .unwrap()
        .to_string();
    let body_bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();

    assert_eq!(header_value, "METADATA-PAYLOAD");
    assert_eq!(&body_bytes[..], b"GEOMETRY-PAYLOAD");
}

/// A minimal but real IFC file: the fall-through parse must actually succeed,
/// so the assertion below is about the cache gate, not about a parse failure.
const MINIMAL_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-3869 cache-gate fixture'),'2;1');
FILE_NAME('gate.ifc','2026-09-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,$,$);
#10=IFCWALL('Wall00000000000000001',$,'W1',$,$,$,$,$,$);
#20=IFCOPENINGELEMENT('Open00000000000000001',$,'O1',$,$,$,$,$,$);
#40=IFCRELVOIDSELEMENT('Voi0000000000000000001',$,$,$,#10,#20);
ENDSEC;
END-ISO-10303-21;
"#;

/// A deployment that already holds geometry from before the data-model version
/// bump must still end up with a data model at the CURRENT version (issue
/// #3869). Seeded state is what such a deployment actually looks like: a
/// geometry entry plus a data model at the PREVIOUS version. Returning the
/// cached geometry and stopping there leaves the client polling a key nobody
/// writes, so the request must fall through to the live parse, which writes it.
#[tokio::test]
async fn a_geometry_hit_with_a_stale_data_model_still_writes_the_current_data_model() {
    let state = test_state("stale-data-model-regenerates").await;
    let content = MINIMAL_IFC.as_bytes();
    let query = ParseQuery::default();
    let cache_key = request_cache_key(content, &query, TessellationQuality::default());
    let current_key = data_model_cache_key(&cache_key, crate::services::DataModelEntities::All);

    state
        .cache
        .set_bytes(&format!("{cache_key}-parquet-v16"), b"OLD-GEOMETRY-PAYLOAD")
        .await
        .expect("seed geometry cache entry");
    state
        .cache
        .set_bytes(&format!("{cache_key}-parquet-metadata-v10"), b"{}")
        .await
        .expect("seed metadata cache entry");
    state
        .cache
        .set_bytes(&format!("{cache_key}-datamodel-v5"), b"PRE-BUMP-DATA-MODEL")
        .await
        .expect("seed previous-version data model");

    // Anti-vacuity: the current key really is absent before the request.
    assert!(
        state.cache.get_bytes(&current_key).await.unwrap().is_none(),
        "fixture must start with no current data model"
    );

    let (content_type, body) = multipart_body(content);
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/parse/parquet")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let written = state
        .cache
        .get_bytes(&current_key)
        .await
        .unwrap()
        .expect("the current data-model key must be written");
    assert!(!written.is_empty(), "the written data model must not be empty");

    // And the response is the freshly parsed geometry, not the seeded blob.
    let body_bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_ne!(
        &body_bytes[..],
        b"OLD-GEOMETRY-PAYLOAD",
        "the stale-data-model path must re-parse, not replay the cached blob"
    );
}

/// The symbolic sidecar this route writes before responding is JSON-encoded
/// on the blocking pool, not on the async worker resuming the handler
/// (#4696). See `worker_thread_tests` for how the thread is observed.
#[tokio::test]
async fn the_symbolic_sidecar_is_encoded_off_the_async_worker() {
    record_event_threads();
    let state = test_state("symbolic-off-runtime").await;
    let content = MINIMAL_IFC.replace("'W1'", "'W-4696-parquet'");
    let cache_key =
        request_cache_key(content.as_bytes(), &ParseQuery::default(), TessellationQuality::default());

    let (content_type, body) = multipart_body(content.as_bytes());
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/parse/parquet")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let threads = await_threads_that_logged(SYMBOLIC_ENCODED, &symbolic_cache_key(&cache_key)).await;
    assert_off_the_worker(&threads, "the symbolic sidecar encode");
}

/// #5542: a warm `POST /api/v1/parse/parquet` replays the header the live
/// parse wrote, whose stats say `from_cache: false`. The replayed header must
/// report the hit, as the JSON route's does. Seeded with the header shape the
/// live parse stores, so the assertion is about the replay alone.
#[tokio::test]
async fn issue_5542_parquet_cache_hit_reports_from_cache() {
    let state = test_state("5542-from-cache").await;
    // STEP-signed so the upload is admitted; never parsed, the cache answers.
    let content = b"ISO-10303-21;/* 5542 from-cache probe */";
    let cache_key = request_cache_key(content, &ParseQuery::default(), TessellationQuality::default());
    let stored = super::parquet::ParquetMetadataHeader {
        cache_key: cache_key.clone(),
        metadata: crate::types::ModelMetadata::default(),
        stats: crate::types::ProcessingStats { total_meshes: 4, ..Default::default() },
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        data_model_stats: None,
    };
    assert!(!stored.stats.from_cache, "seeded as the live parse writes it");
    state.cache.set_bytes(&format!("{cache_key}-parquet-v16"), b"GEOMETRY").await.unwrap();
    state
        .cache
        .set_bytes(&format!("{cache_key}-parquet-metadata-v10"), &serde_json::to_vec(&stored).unwrap())
        .await
        .unwrap();
    state.cache.set_bytes(&data_model_cache_key(&cache_key, crate::services::DataModelEntities::All), b"DATA-MODEL").await.unwrap();
    super::cache_keys::cache_symbolic_data(&state.cache, &cache_key,
        &ifc_lite_processing::SymbolicDataWithProvenance::default()).await;

    let (content_type, body) = multipart_body(content);
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/parse/parquet")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let header: serde_json::Value = serde_json::from_str(
        response.headers().get("X-IFC-Metadata").unwrap().to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(header["stats"]["from_cache"], true, "replayed header: {header}");
    assert_eq!(header["stats"]["total_meshes"], 4, "the rest of the stats replay as stored");
    assert_eq!(header["cache_key"], serde_json::Value::String(cache_key));
}
