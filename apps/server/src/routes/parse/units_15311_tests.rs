// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15311: JSON and Parquet metadata carry the same unit fields, and a
//! previous-version cache entry is not served.

use super::cache_keys::{
    data_model_cache_key, json_response_cache_key, parquet_geometry_key, parquet_metadata_key,
    parquet_optimized_metadata_cache_key, request_cache_key,
};
use super::json_tests::{multipart_body, parse_full_json, test_state};
use super::ParseQuery;
use crate::services::{DataModelEntities, ParquetLayout};
use crate::{build_router, AppState};
use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use ifc_lite_processing::TessellationQuality;
use serde_json::Value;
use tower::ServiceExt;

const MIXED_UNITS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'Pmm',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('Wall00000000000000001',$,'Wmm',$,$,$,$,$,$);
#20=IFCELEMENTQUANTITY('Qset00000000000000001',$,'Qto_Wall',$,$,(#21));
#21=IFCQUANTITYAREA('NetArea',$,$,12.5);
#40=IFCSITE('Site00000000000000001',$,'Smm',$,$,$,$,$,$,$,$,$,$,$);
#41=IFCBUILDING('Bldg00000000000000001',$,'Bmm',$,$,$,$,$,$,$,$,$);
#42=IFCBUILDINGSTOREY('Stor00000000000000001',$,'Lmm',$,$,$,$,$,$,$);
#43=IFCRELAGGREGATES('Agg000000000000000001',$,$,$,#1,(#40));
#44=IFCRELAGGREGATES('Agg000000000000000002',$,$,$,#40,(#41));
#45=IFCRELAGGREGATES('Agg000000000000000003',$,$,$,#41,(#42));
#46=IFCRELCONTAINEDINSPATIALSTRUCTURE('Con000000000000000001',$,$,$,(#10),#42);
#47=IFCRELDEFINESBYPROPERTIES('Rdbp00000000000000001',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
"#;

async fn parquet_metadata(state: &AppState, uri: &str, content: &str) -> Value {
    let (content_type, body) = multipart_body(content.as_bytes());
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    serde_json::from_slice(response.headers()["X-IFC-Metadata"].as_bytes()).unwrap()
}

fn unit_fields(metadata: &Value) -> Value {
    serde_json::json!({
        "length_unit_scale": metadata["length_unit_scale"],
        "area_unit_scale": metadata["area_unit_scale"],
        "area_unit_status": metadata["area_unit_status"],
        "volume_unit_scale": metadata["volume_unit_scale"],
        "volume_unit_status": metadata["volume_unit_status"],
        "projects": metadata["projects"],
    })
}

/// JSON `/parse` metadata and both Parquet `X-IFC-Metadata` headers carry
/// the same unit fields for one file.
#[tokio::test]
async fn issue_15311_json_and_parquet_metadata_carry_the_same_unit_values() {
    let state = test_state("15311-json-parquet").await;
    let (_, json) = parse_full_json(&state, MIXED_UNITS_IFC).await;
    let parquet = parquet_metadata(&state, "/api/v1/parse/parquet", MIXED_UNITS_IFC).await;
    let optimized = parquet_metadata(&state, "/api/v1/parse/parquet/optimized", MIXED_UNITS_IFC).await;

    let json_units = unit_fields(&json["metadata"]);
    assert_eq!(json_units["area_unit_scale"], 1.0);
    assert_eq!(json_units["area_unit_status"], "declared");
    assert_eq!(json_units, unit_fields(&parquet["metadata"]));
    assert_eq!(json_units, unit_fields(&optimized["metadata"]));
}

/// Cache numbers on origin/main when this was written: json-v15,
/// parquet-metadata-v12, parquet-optimized-metadata-v10, datamodel-v19.
/// This change moves them one step. Geometry keys stay.
#[test]
fn issue_15311_unit_payload_cache_keys_are_the_next_versions() {
    let request_key = "abc-default";
    assert_eq!(json_response_cache_key(request_key), format!("{request_key}-json-v16"));
    assert_eq!(parquet_metadata_key(request_key), format!("{request_key}-parquet-metadata-v13"));
    assert_eq!(
        parquet_optimized_metadata_cache_key(request_key),
        format!("{request_key}-parquet-optimized-metadata-v11")
    );
    assert_eq!(
        data_model_cache_key(request_key, DataModelEntities::All),
        format!("{request_key}-datamodel-v20")
    );
    assert_eq!(
        parquet_geometry_key(request_key, ParquetLayout::Flat),
        format!("{request_key}-parquet-v20"),
        "geometry caches stay"
    );
}

/// A JSON response cached under the previous key (`-json-v15`) must not be
/// replayed: it has no area-unit fields.
#[tokio::test]
async fn issue_15311_a_json_result_cached_before_unit_fields_is_not_served() {
    let (_, live) = parse_full_json(&test_state("15311-json-live").await, MIXED_UNITS_IFC).await;
    assert_eq!(live["metadata"]["area_unit_status"], "declared");
    let key = live["cache_key"].as_str().expect("cache_key").to_owned();

    let mut stale = live.clone();
    stale["metadata"]
        .as_object_mut()
        .expect("metadata")
        .remove("area_unit_status");
    stale["metadata"]
        .as_object_mut()
        .expect("metadata")
        .remove("area_unit_scale");
    let stale_bytes = serde_json::to_vec(&stale).unwrap();

    let state = test_state("15311-json-stale").await;
    state
        .cache
        .set_bytes(&format!("{key}-json-v15"), &stale_bytes)
        .await
        .unwrap();
    let (_, served) = parse_full_json(&state, MIXED_UNITS_IFC).await;
    assert_eq!(
        served["stats"]["from_cache"], false,
        "a v15 entry was replayed"
    );
    assert_eq!(served["metadata"]["area_unit_status"], "declared");
}

async fn post_parquet_parts(state: &AppState, content: &str) -> (Vec<u8>, Vec<u8>) {
    let (content_type, body) = multipart_body(content.as_bytes());
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/parse/parquet")
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let metadata = response.headers()["X-IFC-Metadata"].as_bytes().to_vec();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec();
    (body, metadata)
}

/// A data-model table cached under `-datamodel-v19` has no unit columns.
/// Serving it would hide the new fields.
#[tokio::test]
async fn issue_15311_a_data_model_cached_before_unit_columns_is_not_served() {
    let content = MIXED_UNITS_IFC.as_bytes();
    let key = request_cache_key(content, &ParseQuery::default(), TessellationQuality::default());

    let warm = test_state("15311-dm-warm").await;
    let (geometry, metadata) = post_parquet_parts(&warm, MIXED_UNITS_IFC).await;

    let state = test_state("15311-dm-stale").await;
    state
        .cache
        .set_bytes(&parquet_geometry_key(&key, ParquetLayout::Flat), &geometry)
        .await
        .unwrap();
    state
        .cache
        .set_bytes(&parquet_metadata_key(&key), &metadata)
        .await
        .unwrap();
    super::cache_keys::cache_symbolic_data(
        &state.cache,
        &key,
        &ifc_lite_processing::SymbolicDataWithProvenance::default(),
    )
    .await;
    // Plant a marker under the previous data-model key. After the bump that
    // key is unused; if the bump is missing, a cache hit serves the marker.
    state
        .cache
        .set_bytes(&format!("{key}-datamodel-v19"), b"STALE-DATAMODEL-V19")
        .await
        .unwrap();

    let _ = post_parquet_parts(&state, MIXED_UNITS_IFC).await;
    let request = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/parse/data-model/{key}"))
        .body(Body::empty())
        .unwrap();
    let response = build_router(state).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_ne!(&body[..], b"STALE-DATAMODEL-V19", "a v19 data model was served");
    assert!(
        body.windows(b"unit_scale".len()).any(|w| w == b"unit_scale"),
        "served data model must carry unit_scale"
    );
}
