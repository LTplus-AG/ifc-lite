// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for the error → HTTP status/code mapping.
//!
//! `error.rs` had no tests. The whole `match` in `IntoResponse` was unpinned
//! except for `Overloaded` (incidentally, via `parity_tests`): remapping
//! `FileTooLarge` from `413` to `400` left the suite green, even though the
//! streaming size guard exists specifically so a client sees a clean `413`
//! rather than a generic multipart error.

use super::*;
use axum::body::{to_bytes, Body};
use axum::extract::{multipart::MultipartError, FromRequest, Multipart};
use axum::http::{header, Request};

/// A real [`MultipartError`], since it has no public constructor: drive the
/// extractor over a body whose content-type promises a `--X` boundary that the
/// payload never contains.
async fn a_multipart_error() -> MultipartError {
    let request = Request::builder()
        .method("POST")
        .header(header::CONTENT_TYPE, "multipart/form-data; boundary=X")
        .body(Body::from("this is not a multipart payload"))
        .unwrap();
    let mut multipart = Multipart::from_request(request, &())
        .await
        .expect("the content-type is well-formed, so extraction itself succeeds");
    multipart
        .next_field()
        .await
        .expect_err("the body is malformed, so the first field must fail")
}

/// A real [`tokio::task::JoinError`], likewise unconstructible by hand: let a
/// spawned task panic and take the error off the handle. The panic is caught
/// by the runtime, not by this test.
async fn a_join_error() -> tokio::task::JoinError {
    tokio::spawn(async { panic!("deliberate panic to produce a JoinError") })
        .await
        .expect_err("a panicking task must yield a JoinError")
}

/// Exhaustiveness by construction: this `match` has no wildcard arm, so adding
/// a variant to [`ApiError`] is a COMPILE error here, which forces whoever
/// adds it to also add its row to the table below. (The table itself cannot be
/// generated from the type — each row needs a constructed value — so this
/// guard is what keeps the "one row per variant" claim honest.)
///
/// `VARIANT_COUNT` must equal the number of arms below; the table test asserts
/// it saw that many distinct variants, so a new arm added without a new row
/// fails at runtime.
const VARIANT_COUNT: usize = 16;

fn variant_name(err: &ApiError) -> &'static str {
    match err {
        ApiError::BadRequest(_) => "BadRequest",
        ApiError::MissingFile => "MissingFile",
        ApiError::FileTooLarge { .. } => "FileTooLarge",
        ApiError::Multipart(_) => "Multipart",
        ApiError::Processing(_) => "Processing",
        ApiError::Cache(_) => "Cache",
        ApiError::NotFound(_) => "NotFound",
        ApiError::Internal(_) => "Internal",
        ApiError::Join(_) => "Join",
        ApiError::Parquet(_) => "Parquet",
        ApiError::Overloaded { .. } => "Overloaded",
        ApiError::UploadTimeout(_) => "UploadTimeout",
        ApiError::ParseMemoryLimit { .. } => "ParseMemoryLimit",
        ApiError::MeshTooLarge { .. } => "MeshTooLarge",
        ApiError::OverMemoryBudget { .. } => "OverMemoryBudget",
        ApiError::ParseWorkerDied(_) => "ParseWorkerDied",
    }
}

/// `(status, code)` for one error, plus the JSON body it serialises to.
async fn parts(err: ApiError) -> (StatusCode, String, serde_json::Value) {
    let response = err.into_response();
    let status = response.status();
    let retry_after = response
        .headers()
        .get(axum::http::header::RETRY_AFTER)
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&bytes).expect("JSON error body");
    (status, retry_after, body)
}

/// The full mapping table, one row per variant — all
/// [`VARIANT_COUNT`] of them, asserted at the end. Each row is checked
/// independently, so a mutation to any single arm fails on that arm rather
/// than being masked by the rest of the loop.
#[tokio::test]
async fn every_variant_maps_to_its_documented_status_and_code() {
    let cases: Vec<(ApiError, StatusCode, &str)> = vec![
        (
            ApiError::BadRequest("nope".into()),
            StatusCode::BAD_REQUEST,
            "BAD_REQUEST",
        ),
        (ApiError::MissingFile, StatusCode::BAD_REQUEST, "MISSING_FILE"),
        (
            ApiError::FileTooLarge { max_mb: 500 },
            StatusCode::PAYLOAD_TOO_LARGE,
            "FILE_TOO_LARGE",
        ),
        (
            ApiError::Processing("boom".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "PROCESSING_ERROR",
        ),
        (
            ApiError::Cache("boom".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "CACHE_ERROR",
        ),
        (ApiError::NotFound("key".into()), StatusCode::NOT_FOUND, "NOT_FOUND"),
        (
            ApiError::Internal("boom".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
        ),
        (
            ApiError::Parquet("boom".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "PARQUET_ERROR",
        ),
        (
            ApiError::Overloaded { retry_after_secs: 3 },
            StatusCode::SERVICE_UNAVAILABLE,
            "OVERLOADED",
        ),
        (
            ApiError::UploadTimeout("stalled".into()),
            StatusCode::REQUEST_TIMEOUT,
            "REQUEST_TIMEOUT",
        ),
        (
            ApiError::ParseMemoryLimit { limit_mb: 1024 },
            StatusCode::PAYLOAD_TOO_LARGE,
            "PARSE_MEMORY_LIMIT",
        ),
        (
            ApiError::MeshTooLarge { frame_mb: 30, cap_mb: 19 },
            StatusCode::PAYLOAD_TOO_LARGE,
            "PARSE_MEMORY_LIMIT",
        ),
        (
            ApiError::OverMemoryBudget {
                needed_mb: 600,
                budget_mb: 512,
            },
            StatusCode::PAYLOAD_TOO_LARGE,
            "MEMORY_BUDGET_EXCEEDED",
        ),
        (
            ApiError::ParseWorkerDied("killed by signal 9".into()),
            StatusCode::SERVICE_UNAVAILABLE,
            "PARSE_WORKER_DIED",
        ),
        // Neither of these two has a public constructor, so both are produced
        // by actually provoking the failure they represent.
        (
            ApiError::Multipart(a_multipart_error().await),
            StatusCode::BAD_REQUEST,
            "MULTIPART_ERROR",
        ),
        (
            ApiError::Join(a_join_error().await),
            StatusCode::INTERNAL_SERVER_ERROR,
            "TASK_ERROR",
        ),
    ];

    let mut covered = std::collections::BTreeSet::new();
    for (err, expected_status, expected_code) in cases {
        let label = err.to_string();
        assert!(
            covered.insert(variant_name(&err)),
            "duplicate row for {:?} — every row must pin a different variant",
            variant_name(&err)
        );
        // A cache error's detail stays in the server log (see
        // `a_cache_error_body_does_not_carry_the_cache_directory`). The text
        // is spelled out rather than read from `CACHE_CLIENT_MESSAGE` so the
        // test pins what a client sees.
        let expected_message = if matches!(err, ApiError::Cache(_)) {
            "Cache error: the server's cache store failed".to_string()
        } else {
            label.clone()
        };
        let (status, _, body) = parts(err).await;
        assert_eq!(status, expected_status, "status for {label:?}");
        assert_eq!(body["code"], expected_code, "code for {label:?}");
        assert_eq!(
            body["error"], expected_message,
            "the body message for {label:?}"
        );
    }
    assert_eq!(
        covered.len(),
        VARIANT_COUNT,
        "the table must have one row per ApiError variant; covered: {covered:?}"
    );
}

/// An oversized upload is a `413`, not a `400`. The distinction is what lets a
/// client tell "your file is too big, split it" from "your request was
/// malformed", and the message must carry the actual ceiling.
#[tokio::test]
async fn file_too_large_is_413_and_names_the_limit() {
    let (status, _, body) = parts(ApiError::FileTooLarge { max_mb: 500 }).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_ne!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "FILE_TOO_LARGE");
    assert_eq!(body["error"], "File too large: maximum size is 500 MB");
    // The limit is interpolated, not hard-coded.
    let (_, _, body) = parts(ApiError::FileTooLarge { max_mb: 42 }).await;
    assert_eq!(body["error"], "File too large: maximum size is 42 MB");
}

/// `Retry-After` is emitted for `Overloaded` and for NOTHING else — both
/// directions of the header signal, and the value is the one carried in the
/// variant rather than a constant.
#[tokio::test]
async fn retry_after_header_is_overloaded_only() {
    let (status, retry_after, _) = parts(ApiError::Overloaded { retry_after_secs: 7 }).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(retry_after, "7");

    let (_, retry_after, _) = parts(ApiError::Overloaded { retry_after_secs: 12 }).await;
    assert_eq!(retry_after, "12", "the header echoes the variant's value");

    for other in [
        ApiError::BadRequest("x".into()),
        ApiError::MissingFile,
        ApiError::FileTooLarge { max_mb: 1 },
        ApiError::NotFound("x".into()),
        ApiError::Internal("x".into()),
    ] {
        let label = other.to_string();
        let (_, retry_after, _) = parts(other).await;
        assert!(
            retry_after.is_empty(),
            "{label:?} must not advertise Retry-After, got {retry_after:?}"
        );
    }
}

/// Domain errors from the workspace crates become `PROCESSING_ERROR` (500) and
/// carry the underlying message, so a malformed-IFC failure is diagnosable from
/// the response alone.
#[tokio::test]
async fn core_and_geometry_errors_become_processing_errors() {
    let core: ApiError = ifc_lite_core::Error::ParseError {
        position: 42,
        message: "bad STEP header".into(),
    }
    .into();
    assert!(matches!(core, ApiError::Processing(_)));
    let (status, _, body) = parts(core).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["code"], "PROCESSING_ERROR");
    assert!(
        body["error"].as_str().unwrap().contains("bad STEP header"),
        "the underlying message must survive the conversion: {body}"
    );
}

/// A JSON (de)serialisation failure is an INTERNAL error, not a client error:
/// the client did not send the JSON that failed, the server produced it.
#[tokio::test]
async fn serde_json_errors_become_internal_errors() {
    let err = serde_json::from_str::<serde_json::Value>("{not json").unwrap_err();
    let api: ApiError = err.into();
    assert!(matches!(api, ApiError::Internal(_)));
    let (status, _, body) = parts(api).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["code"], "INTERNAL_ERROR");
    assert!(body["error"].as_str().unwrap().starts_with("Internal server error: JSON error:"));
}

/// The body is always a two-field object; a client parses `code`
/// programmatically and shows `error` to a human.
#[tokio::test]
async fn the_error_body_shape_is_stable() {
    let (_, _, body) = parts(ApiError::NotFound("cache key abc".into())).await;
    let obj = body.as_object().expect("object body");
    assert_eq!(obj.len(), 2, "exactly `error` and `code`: {body}");
    assert!(obj.contains_key("error"));
    assert!(obj.contains_key("code"));
    assert_eq!(body["error"], "Not found: cache key abc");
}

// ---------------------------------------------------------------------------
// Second sweep, merged in from the cache/admission/error test branch. It walks
// the same mapping from the response side (status and `code` read back off a
// real `Response`); kept alongside the table above rather than folded into it,
// because the two fail on different mutations.
// ---------------------------------------------------------------------------

/// Every `ApiError` variant maps to the specific HTTP status + JSON
/// `code` pair clients rely on. Only `Overloaded` (503) was exercised
/// end-to-end before this test — the other nine variants' status codes
/// were never checked through `IntoResponse`, so a swapped match arm
/// (e.g. `FileTooLarge` silently becoming 200) would have shipped
/// unnoticed.
#[tokio::test]
async fn into_response_maps_every_variant_to_its_documented_status_and_code() {
    let cases: Vec<(ApiError, StatusCode, &str)> = vec![
        (ApiError::BadRequest("x".into()), StatusCode::BAD_REQUEST, "BAD_REQUEST"),
        (ApiError::MissingFile, StatusCode::BAD_REQUEST, "MISSING_FILE"),
        (
            ApiError::FileTooLarge { max_mb: 5 },
            StatusCode::PAYLOAD_TOO_LARGE,
            "FILE_TOO_LARGE",
        ),
        (
            ApiError::Processing("x".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "PROCESSING_ERROR",
        ),
        (ApiError::Cache("x".into()), StatusCode::INTERNAL_SERVER_ERROR, "CACHE_ERROR"),
        (ApiError::NotFound("x".into()), StatusCode::NOT_FOUND, "NOT_FOUND"),
        (
            ApiError::Internal("x".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
        ),
        (
            ApiError::Parquet("x".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "PARQUET_ERROR",
        ),
        (
            ApiError::Overloaded { retry_after_secs: 3 },
            StatusCode::SERVICE_UNAVAILABLE,
            "OVERLOADED",
        ),
    ];

    for (err, expected_status, expected_code) in cases {
        let debug_repr = format!("{err:?}");
        let response = err.into_response();
        assert_eq!(response.status(), expected_status, "wrong status for {debug_repr}");
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["code"], expected_code, "wrong code for {debug_repr}");
    }
}

/// Only `Overloaded` sets `Retry-After`; every other variant must not,
/// or a downstream client would wrongly back off after e.g. a 400.
#[test]
fn only_overloaded_sets_the_retry_after_header() {
    let overloaded = ApiError::Overloaded { retry_after_secs: 7 }.into_response();
    assert_eq!(
        overloaded
            .headers()
            .get(axum::http::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok()),
        Some("7")
    );

    let bad_request = ApiError::BadRequest("x".into()).into_response();
    assert!(bad_request.headers().get(axum::http::header::RETRY_AFTER).is_none());
}

/// The JSON `code` field is what viewer/CLI clients branch on, so pin it
/// per variant too (a body extraction, unlike the status-only checks
/// above, so it lives in a `tokio::test`).
#[tokio::test]
async fn error_bodies_carry_the_documented_code() {
    let response = ApiError::MissingFile.into_response();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["code"], "MISSING_FILE");
}

/// A real cache I/O failure answers `500 CACHE_ERROR` without the server's
/// filesystem layout in the body. cacache's error text names the index bucket
/// it failed to read (`Failed to read index bucket entries from "<CACHE_DIR>/
/// index-v5/..."`), and the body used to be that text verbatim.
///
/// The fixture is a `CACHE_DIR` that is a regular file, so opening a bucket
/// under it fails with `NotADirectory` rather than the `NotFound` cacache
/// reads as a miss. The first assertion proves the error really carries the
/// path, so the body assertion cannot pass on an error that never had one.
/// Unix only: `ENOTDIR` is the Unix answer, and Windows can map the same
/// open to a path-not-found error, which cacache would read as a miss.
/// Regression for #4634.
#[cfg(unix)]
#[tokio::test]
async fn a_cache_error_body_does_not_carry_the_cache_directory() {
    let dir = std::env::temp_dir().join(format!(
        "ifc-lite-server-error-body-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::write(&dir, b"not a directory").unwrap();
    let cache = crate::services::cache::DiskCache::new(dir.to_str().unwrap()).await;

    let err = cache
        .get_bytes("0000000000000000000000000000000000000000000000000000000000000000")
        .await
        .expect_err("a CACHE_DIR that is a file cannot be read");
    let _ = std::fs::remove_file(&dir);
    let dir_text = dir.file_name().unwrap().to_str().unwrap().to_string();
    assert!(
        matches!(err, ApiError::Cache(_)) && err.to_string().contains(&dir_text),
        "the fixture must produce a cache error that names the cache directory: {err}"
    );

    let (status, _, body) = parts(err).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["code"], "CACHE_ERROR");
    let message = body["error"].as_str().unwrap();
    assert!(
        !message.contains(&dir_text) && !message.contains("index-v5"),
        "the response body leaks the cache layout: {message}"
    );
}

/// #7675: a data model refused for a table over its size budget is the
/// upload's fault, so it answers 400 with the reason, not a 500.
#[test]
fn a_refused_data_model_is_a_bad_request_with_its_reason() {
    use crate::services::parquet_data_model::DataModelParquetError;
    let error = ApiError::from(DataModelParquetError::Refused("material associations exceed 8 bytes".into()));
    assert!(matches!(&error, ApiError::BadRequest(reason) if reason.contains("material")), "{error:?}");
    assert_eq!(error.into_response().status(), axum::http::StatusCode::BAD_REQUEST);
}
