// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in relay of explicit byte ranges from the admitted elevation object.
//! No caller-supplied URL, request header forwarding, redirect or disk cache.
use axum::{body::Body, extract::{Path, Query, State}, http::{header, Response, StatusCode}, Extension};
use serde::Deserialize;
use std::{sync::{atomic::Ordering, Arc}, time::Duration};
use tokio::sync::Semaphore;

use super::elevation_catalog::{ElevationCatalog, SourcePin};
use super::ops::{ContextMetrics, InflightGuard, TenantQuota};
use crate::middleware::auth::AuthenticatedTenant;
#[cfg(test)]
fn source_pins() -> &'static [SourcePin] {
    static CATALOG: std::sync::OnceLock<ElevationCatalog> = std::sync::OnceLock::new();
    &CATALOG.get_or_init(ElevationCatalog::committed).tiles
}
#[cfg(test)]
fn source_pin() -> &'static SourcePin { &source_pins()[0] }
const MAX_RANGE: u64 = 2 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(15);
type RelayError = (StatusCode, &'static str);

pub struct ElevationRelay {
    catalog: ElevationCatalog,
    client: reqwest::Client,
    inflight: Semaphore,
    metrics: Arc<ContextMetrics>,
    quota: TenantQuota,
    #[cfg(test)]
    upstream: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ElevationRange {
    pub start: u64,
    pub end: u64,
}

impl ElevationRelay {
    /// Explicit opt-in; all other values (including absent) keep the route disabled.
    pub fn from_env_with_metrics(metrics: Arc<ContextMetrics>) -> Result<Option<Arc<Self>>, String> {
        if std::env::var("IFC_LITE_ELEVATION_RELAY").ok().as_deref() != Some("1") {
            return Ok(None);
        }
        let catalog = match std::env::var_os("IFC_LITE_ELEVATION_CATALOG") {
            Some(path) => ElevationCatalog::load(std::path::Path::new(&path))?,
            None => ElevationCatalog::committed(),
        };
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(DEADLINE)
            .connect_timeout(Duration::from_secs(5))
            .build().map_err(|error| error.to_string())?;
        Ok(Some(Arc::new(Self {
            catalog, client, inflight: Semaphore::new(4), metrics,
            quota: TenantQuota::new(256, 128 * 1024 * 1024, Duration::from_secs(60)),
            #[cfg(test)]
            upstream: source_pin().url.clone(),
        })))
    }

    pub fn catalog_meta(&self) -> (&str, &str) {
        (self.catalog.revision.as_str(), self.catalog.digest.as_str())
    }

    fn find_source(&self, source: &str) -> Result<&SourcePin, RelayError> {
        self.catalog.tiles.binary_search_by(|pin| pin.id.as_str().cmp(source)).ok()
            .map(|index| &self.catalog.tiles[index])
            .ok_or((StatusCode::BAD_REQUEST, "Elevation source ID is not admitted"))
    }

    async fn read(&self, source: &str, range: &ElevationRange) -> Result<Vec<u8>, RelayError> {
        let pin = self.find_source(source)?;
        let length = validate_pin_range(pin, range)?;
        // Reject overload instead of building an unbounded waiting queue.
        let _permit = self.inflight.try_acquire().map_err(|_| (StatusCode::TOO_MANY_REQUESTS, "Elevation relay is busy"))?;
        let mut response = self.client.get({
            #[cfg(not(test))]
            { pin.url.as_str() }
            #[cfg(test)]
            { self.upstream.as_str() }
        })
            .header(header::RANGE, format!("bytes={}-{}", range.start, range.end))
            .header(header::IF_MATCH, pin.etag.as_str())
            .header(header::ACCEPT_ENCODING, "identity")
            .send().await.map_err(|_| (StatusCode::BAD_GATEWAY, "Elevation source unavailable"))?;
        validate_response(response.status(), response.headers(), range, pin)?;
        let mut bytes = Vec::with_capacity(length as usize);
        // Cap actual bytes, independently of untrusted response headers.
        while let Some(chunk) = response.chunk().await.map_err(|_| (StatusCode::BAD_GATEWAY, "Elevation range interrupted"))? {
            if chunk.len() > length as usize - bytes.len() {
                return Err((StatusCode::BAD_GATEWAY, "Elevation range exceeds its admitted length"));
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.len() != length as usize {
            return Err((StatusCode::BAD_GATEWAY, "Elevation range is truncated"));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
fn validate_range(source: &str, range: &ElevationRange) -> Result<u64, RelayError> {
    let catalog = ElevationCatalog::committed();
    let pin = catalog.tiles.iter().find(|pin| pin.id == source)
        .ok_or((StatusCode::BAD_REQUEST, "Elevation source ID is not admitted"))?;
    validate_pin_range(pin, range)
}
fn validate_pin_range(pin: &SourcePin, range: &ElevationRange) -> Result<u64, RelayError> {
    let length = range.end.checked_sub(range.start).and_then(|v| v.checked_add(1));
    if range.end >= pin.byte_length || !matches!(length, Some(1..=MAX_RANGE)) {
        return Err((StatusCode::BAD_REQUEST, "Only capped explicit ranges on admitted source IDs are permitted"));
    }
    Ok(length.unwrap())
}

fn validate_response(status: StatusCode, headers: &axum::http::HeaderMap, range: &ElevationRange, pin: &SourcePin) -> Result<(), RelayError> {
    if status == StatusCode::PRECONDITION_FAILED || headers.get(header::ETAG).and_then(|v| v.to_str().ok()) != Some(pin.etag.as_str()) {
        return Err((StatusCode::BAD_GATEWAY, "Pinned elevation source changed"));
    }
    let expected_range = format!("bytes {}-{}/{}", range.start, range.end, pin.byte_length);
    let length = range.end - range.start + 1;
    if status != StatusCode::PARTIAL_CONTENT
        || headers.get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()) != Some(expected_range.as_str())
        || headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()) != Some(length)
        || headers.contains_key(header::CONTENT_ENCODING)
    {
        return Err((StatusCode::BAD_GATEWAY, "Source did not return the exact pinned identity range"));
    }
    Ok(())
}

/// Cancellation drops the pending upstream request/body and releases its permit.
/// The outer timeout includes response headers AND all response body chunks.
pub async fn range(
    State(relay): State<Arc<ElevationRelay>>, Path(source): Path<String>, Query(query): Query<ElevationRange>,
    authenticated: Option<Extension<AuthenticatedTenant>>,
) -> Result<Response<Body>, RelayError> {
    let pin = match relay.find_source(&source) {
        Ok(p) => p,
        Err(e) => { relay.metrics.elevation_refused.fetch_add(1, Ordering::Relaxed); return Err(e); }
    };
    let expected_len = query.end.saturating_sub(query.start).saturating_add(1).min(MAX_RANGE);
    let tenant = TenantQuota::tenant_key(authenticated.as_ref().map(|Extension(t)| t.0.as_str()));
    if relay.quota.admit(tenant, expected_len).is_err() {
        relay.metrics.elevation_rate_limited.fetch_add(1, Ordering::Relaxed);
        return Err((StatusCode::TOO_MANY_REQUESTS, "Per-tenant elevation quota exceeded"));
    }
    let _inflight = InflightGuard::enter(&relay.metrics.elevation_inflight);
    let outcome = tokio::time::timeout(DEADLINE, relay.read(&source, &query)).await;
    drop(_inflight);
    let bytes = match outcome {
        Err(_) => { relay.metrics.elevation_error.fetch_add(1, Ordering::Relaxed); return Err((StatusCode::GATEWAY_TIMEOUT, "Elevation relay deadline exceeded")); }
        Ok(Err(e)) => {
            if e.0 == StatusCode::TOO_MANY_REQUESTS { relay.metrics.elevation_rate_limited.fetch_add(1, Ordering::Relaxed); }
            else if e.0.is_client_error() { relay.metrics.elevation_refused.fetch_add(1, Ordering::Relaxed); }
            else { relay.metrics.elevation_error.fetch_add(1, Ordering::Relaxed); }
            return Err(e);
        }
        Ok(Ok(bytes)) => bytes,
    };
    relay.metrics.elevation_ok.fetch_add(1, Ordering::Relaxed);
    relay.metrics.elevation_egress_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    Response::builder().status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::ETAG, pin.etag.as_str())
        .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", query.start, query.end, pin.byte_length))
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "private, no-store")
        .body(Body::from(bytes)).map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Could not construct range response"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogQuery { west: f64, south: f64, east: f64, north: f64 }

pub async fn catalog(State(relay): State<Arc<ElevationRelay>>, Query(query): Query<CatalogQuery>)
    -> Result<Response<Body>, RelayError> {
    let CatalogQuery { west, south, east, north } = query;
    if ![west, south, east, north].iter().all(|v| v.is_finite()) || west < -180.0 || east > 180.0
        || south < -90.0 || north > 90.0 || west > east || south > north {
        return Err((StatusCode::BAD_REQUEST, "Finite ordered geographic bounds required; split dateline queries"));
    }
    let tiles: Vec<_> = relay.catalog.tiles.iter().filter(|pin| {
        let [w,s,e,n] = pin.bounds;
        west <= e && east >= w && south <= n && north >= s
    }).take(65).cloned().collect();
    if tiles.len() > 64 { return Err((StatusCode::PAYLOAD_TOO_LARGE, "Query exceeds 64 elevation tiles; subdivide bounds")); }
    let result = ElevationCatalog { schema_version: 1, revision: relay.catalog.revision.clone(), digest: relay.catalog.digest.clone(), tiles };
    let body = serde_json::to_vec(&result).map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Catalog encoding failed"))?;
    Response::builder().header(header::CONTENT_TYPE, "application/json").header(header::CACHE_CONTROL, "private, no-store")
        .body(Body::from(body)).map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Catalog response failed"))
}

#[cfg(test)]
#[path = "elevation_tests.rs"]
mod tests;
