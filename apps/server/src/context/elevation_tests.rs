// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn p2_relay_admits_only_fixed_source_and_bounded_explicit_ranges() {
    assert_eq!(validate_range(source_pin().id.as_str(), &ElevationRange { start: 0, end: 1023 }).unwrap(), 1024);
    for (source, start, end) in [("https://evil.test", 0, 1), (source_pin().id.as_str(), 2, 1), (source_pin().id.as_str(), 0, MAX_RANGE), (source_pin().id.as_str(), source_pin().byte_length, source_pin().byte_length), (source_pin().id.as_str(), 0, u64::MAX)] {
        assert!(validate_range(source, &ElevationRange { start, end }).is_err());
    }
}

#[test]
fn p2_relay_refuses_full_file_redirect_changed_pin_and_inexact_ranges() {
    let range = ElevationRange { start: 0, end: 1023 };
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(header::ETAG, source_pin().etag.parse().unwrap());
    headers.insert(header::CONTENT_RANGE, format!("bytes 0-1023/{}", source_pin().byte_length).parse().unwrap());
    headers.insert(header::CONTENT_LENGTH, "1024".parse().unwrap());
    assert!(validate_response(StatusCode::PARTIAL_CONTENT, &headers, &range, source_pin()).is_ok());
    for status in [StatusCode::OK, StatusCode::TEMPORARY_REDIRECT, StatusCode::PRECONDITION_FAILED] {
        assert!(validate_response(status, &headers, &range, source_pin()).is_err());
    }
    for (key, value) in [(header::ETAG, "\"changed\""), (header::CONTENT_LENGTH, "1023"), (header::CONTENT_RANGE, "bytes 0-1023/1024"), (header::CONTENT_ENCODING, "gzip")] {
        let mut malformed = headers.clone();
        malformed.insert(key, value.parse().unwrap());
        assert!(validate_response(StatusCode::PARTIAL_CONTENT, &malformed, &range, source_pin()).is_err());
    }
}

async fn fake_upstream(response: String) -> (Arc<ElevationRelay>, tokio::task::JoinHandle<()>) {
    fake_upstream_range(response, 3).await
}

async fn fake_upstream_range(response: String, end: u64) -> (Arc<ElevationRelay>, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/raster", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = vec![0; 4096];
        let length = socket.read(&mut bytes).await.unwrap();
        let request = String::from_utf8_lossy(&bytes[..length]).to_lowercase();
        assert!(request.contains(&format!("range: bytes=0-{end}\r\n")));
        assert!(request.contains(&format!("if-match: {}\r\n", source_pin().etag)));
        assert!(!request.contains("authorization:"));
        // Some malformed framing cases close as soon as the headers are parsed.
        let _ = socket.write_all(response.as_bytes()).await;
    });
    let relay = Arc::new(ElevationRelay {
        catalog: ElevationCatalog::committed(),
        client: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap(),
        inflight: Semaphore::new(4), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)), upstream: endpoint,
    });
    (relay, task)
}

async fn relay_request(relay: Arc<ElevationRelay>) -> Response<Body> {
    relay_request_range(relay, 3).await
}

async fn relay_request_range(relay: Arc<ElevationRelay>, end: u64) -> Response<Body> {
    use tower::ServiceExt;
    axum::Router::new().route("/elevation/{source}", axum::routing::get(range)).with_state(relay)
        .layer(tower_http::compression::CompressionLayer::new())
        .oneshot(axum::http::Request::builder().header(header::ACCEPT_ENCODING, "gzip")
            .uri(format!("/elevation/{}?start=0&end={end}", source_pin().id))
            .body(Body::empty()).unwrap()).await.unwrap()
}

#[tokio::test]
async fn p2_actual_relay_route_preserves_exact_pin_range_and_bytes() {
    let response = format!("HTTP/1.1 206 Partial Content\r\nETag: {}\r\nContent-Range: bytes 0-3/{}\r\nContent-Length: 4\r\nConnection: close\r\n\r\nABCD", source_pin().etag, source_pin().byte_length);
    let (relay, upstream) = fake_upstream(response).await;
    let result = relay_request(relay).await;
    assert_eq!(result.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(result.headers()[header::ETAG], source_pin().etag);
    assert_eq!(result.headers()[header::CACHE_CONTROL], "private, no-store");
    assert_eq!(axum::body::to_bytes(result.into_body(), 4).await.unwrap().as_ref(), b"ABCD");
    upstream.await.unwrap();
}

#[tokio::test]
async fn p2_actual_relay_rejects_full_body_changed_source_and_overlong_or_truncated_framing() {
    let pin_headers = format!("ETag: {}\r\nContent-Range: bytes 0-3/{}\r\n", source_pin().etag, source_pin().byte_length);
    let responses = [
        format!("HTTP/1.1 200 OK\r\n{pin_headers}Content-Length: 4\r\n\r\nABCD"),
        "HTTP/1.1 206 Partial Content\r\nETag: \"changed\"\r\nContent-Length: 4\r\n\r\nABCD".into(),
        format!("HTTP/1.1 206 Partial Content\r\n{pin_headers}Content-Length: 5\r\n\r\nABCDE"),
        format!("HTTP/1.1 206 Partial Content\r\n{pin_headers}Content-Length: 4\r\nConnection: close\r\n\r\nAB"),
        format!("HTTP/1.1 206 Partial Content\r\n{pin_headers}Content-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nABCDE\r\n0\r\n\r\n"),
        format!("HTTP/1.1 302 Found\r\n{pin_headers}Location: http://127.0.0.1:1/private\r\nContent-Length: 0\r\n\r\n"),
    ];
    for response in responses {
        let (relay, upstream) = fake_upstream(response).await;
        assert_eq!(relay_request(relay).await.status(), StatusCode::BAD_GATEWAY);
        upstream.await.unwrap();
    }
}

#[tokio::test]
async fn p2_relay_overload_rejects_without_queue_or_upstream_request() {
    let relay = Arc::new(ElevationRelay {
        catalog: ElevationCatalog::committed(),
        client: reqwest::Client::new(), inflight: Semaphore::new(0),
        metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)),
        upstream: "http://127.0.0.1:1/unreachable".into(),
    });
    assert_eq!(relay_request(relay).await.status(), StatusCode::TOO_MANY_REQUESTS);
}

async fn stalled_upstream() -> (Arc<ElevationRelay>, tokio::sync::oneshot::Receiver<()>, tokio::task::JoinHandle<()>) {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/raster", listener.local_addr().unwrap());
    let (tx, rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = vec![0; 4096];
        let length = socket.read(&mut bytes).await.unwrap();
        assert!(length > 0);
        tx.send(()).unwrap();
        std::future::pending::<()>().await;
    });
    let relay = Arc::new(ElevationRelay {
        catalog: ElevationCatalog::committed(),
        client: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap(),
        inflight: Semaphore::new(4), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)), upstream: endpoint,
    });
    (relay, rx, task)
}

#[tokio::test]
async fn p2_relay_cancelling_handler_releases_upstream_slot() {
    let (relay, receiving, upstream) = stalled_upstream().await;
    let pending = tokio::spawn(relay_request(relay.clone()));
    receiving.await.unwrap();
    assert_eq!(relay.inflight.available_permits(), 3);
    pending.abort();
    assert!(pending.await.unwrap_err().is_cancelled());
    assert_eq!(relay.inflight.available_permits(), 4);
    upstream.abort();
}

#[tokio::test]
async fn p2_relay_whole_transfer_deadline_releases_slot() {
    let (relay, receiving, upstream) = stalled_upstream().await;
    let pending = tokio::spawn(relay_request(relay.clone()));
    receiving.await.unwrap();
    tokio::time::pause();
    tokio::time::advance(DEADLINE + Duration::from_secs(1)).await;
    assert_eq!(pending.await.unwrap().status(), StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(relay.inflight.available_permits(), 4);
    upstream.abort();
}

#[tokio::test]
async fn p2_relay_ranges_survive_shared_response_compression() {
    let body = "A".repeat(1024);
    let response = format!("HTTP/1.1 206 Partial Content\r\nETag: {}\r\nContent-Range: bytes 0-1023/{}\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n{body}", source_pin().etag, source_pin().byte_length);
    let (relay, upstream) = fake_upstream_range(response, 1023).await;
    let result = relay_request_range(relay, 1023).await;
    assert!(!result.headers().contains_key(header::CONTENT_ENCODING));
    assert_eq!(result.headers()[header::CONTENT_LENGTH], "1024");
    assert_eq!(axum::body::to_bytes(result.into_body(), 1024).await.unwrap().as_ref(), body.as_bytes());
    upstream.await.unwrap();
}

#[test]
fn p2_adjacent_catalog_objects_keep_independent_pins() {
    assert_eq!(source_pins().len(), 2);
    let pin = &source_pins()[1];
    assert_ne!(pin.etag, source_pin().etag);
    assert_eq!(validate_range(&pin.id, &ElevationRange { start: 0, end: 1023 }).unwrap(), 1024);
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(header::ETAG, source_pin().etag.parse().unwrap());
    assert!(validate_response(StatusCode::PARTIAL_CONTENT, &headers, &ElevationRange { start: 0, end: 1023 }, pin).is_err());
}

#[tokio::test]
async fn p2_runtime_catalog_query_is_bounded_and_drives_relay_admission() {
    use tower::ServiceExt;
    let mut expanded = ElevationCatalog::committed();
    // Stated invariant: a prepared source outside the bundled pilot must become
    // admissible through the same instance that serves browser catalog queries.
    let mut added = expanded.tiles[0].clone();
    added.id = "Copernicus_DSM_COG_10_N40_00_W074_00_DEM".into();
    added.bounds = [-74.0, 40.0, -73.0, 41.0];
    added.url = format!("https://copernicus-dem-30m.s3.amazonaws.com/{0}/{0}.tif", added.id);
    expanded.tiles.push(added.clone()); expanded.digest.clear();
    let relay = Arc::new(ElevationRelay {
        catalog: expanded.admit().unwrap(), client: reqwest::Client::new(),
        inflight: Semaphore::new(4), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)), upstream: String::new(),
    });
    assert_eq!(relay.find_source(&added.id).unwrap().url, added.url);
    assert!(relay.find_source("unknown").is_err());
    let app = axum::Router::new().route("/catalog", axum::routing::get(catalog)).with_state(relay.clone());
    let response = app.clone().oneshot(axum::http::Request::builder()
        .uri("/catalog?west=-73.9&south=40.1&east=-73.8&north=40.2").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let result: ElevationCatalog = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(result.tiles.len(), 1);
    assert_eq!(result.tiles[0].id, added.id);
    assert_eq!(result.digest, relay.catalog.digest);
    for query in ["west=170&south=0&east=-170&north=1", "west=NaN&south=0&east=1&north=1"] {
        let response = app.clone().oneshot(axum::http::Request::builder().uri(format!("/catalog?{query}"))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
}

#[tokio::test]
async fn p2_catalog_query_refuses_65_matches_instead_of_truncating() {
    let mut expanded = ElevationCatalog::committed();
    let template = expanded.tiles[0].clone();
    expanded.tiles = (0..65).map(|lon| {
        let id = format!("Copernicus_DSM_COG_10_N00_00_E{lon:03}_00_DEM");
        SourcePin { url: format!("https://copernicus-dem-30m.s3.amazonaws.com/{id}/{id}.tif"),
            bounds: [lon as f64, 0.0, (lon+1) as f64, 1.0], id, ..template.clone() }
    }).collect();
    expanded.digest.clear();
    let relay = Arc::new(ElevationRelay { catalog: expanded.admit().unwrap(), client: reqwest::Client::new(),
        inflight: Semaphore::new(4), metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)), upstream: String::new() });
    let result = catalog(State(relay), Query(CatalogQuery { west: 0.0, south: 0.0, east: 65.0, north: 1.0 })).await;
    assert_eq!(result.unwrap_err().0, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn p2_relay_quota_keys_by_canonical_authenticated_identity_not_raw_header() {
    use crate::config::Config;
    use crate::middleware::auth::require_bearer_token;
    use tower::ServiceExt;

    let mut cfg_auth = Config::from_env();
    cfg_auth.api_token = Some("secret-tok".into());
    let relay_auth = Arc::new(ElevationRelay {
        catalog: ElevationCatalog::committed(),
        client: reqwest::Client::new(),
        inflight: Semaphore::new(0),
        metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(1, 1024 * 1024, Duration::from_secs(60)),
        upstream: "http://127.0.0.1:1/unreachable".into(),
    });
    let app_auth = axum::Router::new()
        .route("/elevation/{source}", axum::routing::get(range))
        .with_state(relay_auth.clone())
        .layer(axum::middleware::from_fn_with_state(Arc::new(cfg_auth), require_bearer_token));
    let uri = format!("/elevation/{}?start=0&end=3", source_pin().id);
    // First request with normal Bearer token consumes the 1-request quota (and hits inflight 429 after quota admit).
    let r1 = app_auth.clone().oneshot(
        axum::http::Request::builder().uri(&uri).header(header::AUTHORIZATION, "Bearer secret-tok").body(Body::empty()).unwrap(),
    ).await.unwrap();
    assert_eq!(r1.status(), StatusCode::TOO_MANY_REQUESTS);
    // Second request with whitespace-padded Bearer token authenticates as the SAME caller and hits the SAME quota bucket.
    let r2 = app_auth.oneshot(
        axum::http::Request::builder().uri(&uri).header(header::AUTHORIZATION, "Bearer   secret-tok  ").body(Body::empty()).unwrap(),
    ).await.unwrap();
    assert_eq!(r2.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(relay_auth.quota.bucket_count(), 1);
    let body2 = axum::body::to_bytes(r2.into_body(), 4096).await.unwrap();
    assert!(String::from_utf8_lossy(&body2).contains("Per-tenant elevation quota exceeded"));

    // Auth disabled: arbitrary Authorization headers MUST share the single anonymous quota bucket.
    let mut cfg_open = Config::from_env();
    cfg_open.api_token = None;
    let relay_open = Arc::new(ElevationRelay {
        catalog: ElevationCatalog::committed(),
        client: reqwest::Client::new(),
        inflight: Semaphore::new(0),
        metrics: Arc::new(ContextMetrics::default()),
        quota: TenantQuota::new(1, 1024 * 1024, Duration::from_secs(60)),
        upstream: "http://127.0.0.1:1/unreachable".into(),
    });
    let app_open = axum::Router::new()
        .route("/elevation/{source}", axum::routing::get(range))
        .with_state(relay_open.clone())
        .layer(axum::middleware::from_fn_with_state(Arc::new(cfg_open), require_bearer_token));
    let o1 = app_open.clone().oneshot(
        axum::http::Request::builder().uri(&uri).header(header::AUTHORIZATION, "Bearer fake-tenant-1").body(Body::empty()).unwrap(),
    ).await.unwrap();
    assert_eq!(o1.status(), StatusCode::TOO_MANY_REQUESTS);
    let o2 = app_open.oneshot(
        axum::http::Request::builder().uri(&uri).header(header::AUTHORIZATION, "Bearer fake-tenant-2").body(Body::empty()).unwrap(),
    ).await.unwrap();
    assert_eq!(o2.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(relay_open.quota.bucket_count(), 1);
    let open_body2 = axum::body::to_bytes(o2.into_body(), 4096).await.unwrap();
    assert!(String::from_utf8_lossy(&open_body2).contains("Per-tenant elevation quota exceeded"));
}
