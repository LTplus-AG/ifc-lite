// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Experimental fixed local-manifest transport. No caller-supplied paths or URLs.
use axum::{body::Body, extract::{Query, State}, http::{header, Response, StatusCode}, routing::get, Extension, Router};
use serde::Deserialize;
use std::{path::PathBuf, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};
use tokio::sync::Semaphore;
use super::{index::Bounds, ops::{ContextMetrics, InflightGuard, TenantQuota}, preparation::PreparationResult};
use crate::middleware::auth::AuthenticatedTenant;

type ServiceError = (StatusCode, &'static str);
const DEADLINE: Duration = Duration::from_secs(30);

pub struct FootprintService {
    manifest: PathBuf,
    cache: PathBuf,
    inflight: Arc<Semaphore>,
    metrics: Arc<ContextMetrics>,
    quota: TenantQuota,
}

impl FootprintService {
    pub fn from_env_with_metrics(metrics: Arc<ContextMetrics>) -> Result<Option<Arc<Self>>, String> {
        if std::env::var("IFC_LITE_FOOTPRINT_SERVICE").ok().as_deref() != Some("1") { return Ok(None); }
        let manifest = std::env::var_os("IFC_LITE_FOOTPRINT_MANIFEST")
            .map(PathBuf::from).ok_or("IFC_LITE_FOOTPRINT_MANIFEST is required")?;
        let cache = std::env::var_os("IFC_LITE_FOOTPRINT_CACHE")
            .map(PathBuf::from).ok_or("IFC_LITE_FOOTPRINT_CACHE is required")?;
        if !manifest.is_absolute() || !cache.is_absolute() { return Err("Footprint manifest/cache must be absolute operator paths".into()); }
        if !std::fs::metadata(&manifest).is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024) {
            return Err("Footprint manifest must be a regular file of at most 1 MiB".into());
        }
        Ok(Some(Arc::new(Self {
            manifest, cache, inflight: Arc::new(Semaphore::new(1)), metrics,
            quota: TenantQuota::new(30, 64 * 1024 * 1024, Duration::from_secs(60)),
        })))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FootprintQuery { west: f64, south: f64, east: f64, north: f64 }

impl FootprintQuery {
    fn bounds(&self) -> Result<Bounds, ServiceError> {
        let bounds = Bounds { west: self.west, south: self.south, east: self.east, north: self.north };
        let width = (bounds.east - bounds.west).rem_euclid(360.0);
        // Explicit finite site queries only; the full world is not a zero-width query.
        if !bounds.valid() || (bounds.east - bounds.west).abs() >= 360.0 || width > 0.25 || bounds.north - bounds.south > 0.25 {
            return Err((StatusCode::BAD_REQUEST, "Footprint preview requires finite geographic bounds at most 0.25 degrees per axis"));
        }
        Ok(bounds)
    }
}

/// Dropping a disconnected or timed-out handler cancels at the next bounded read/
/// preparation step. The blocking task retains its permit until it actually exits.
struct CancelOnDrop(Arc<AtomicBool>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) { self.0.store(true, Ordering::Relaxed); }
}

async fn preview(
    State(service): State<Arc<FootprintService>>, Query(query): Query<FootprintQuery>,
    authenticated: Option<Extension<AuthenticatedTenant>>,
)
    -> Result<Response<Body>, ServiceError> {
    let bounds = match query.bounds() {
        Ok(b) => b,
        Err(e) => { service.metrics.footprint_refused.fetch_add(1, Ordering::Relaxed); return Err(e); }
    };
    let tenant = TenantQuota::tenant_key(authenticated.as_ref().map(|Extension(t)| t.0.as_str()));
    if service.quota.admit(tenant, 1024 * 1024).is_err() {
        service.metrics.footprint_rate_limited.fetch_add(1, Ordering::Relaxed);
        return Err((StatusCode::TOO_MANY_REQUESTS, "Per-tenant footprint quota exceeded"));
    }
    let permit = match service.inflight.clone().try_acquire_owned() {
        Ok(p) => p,
        Err(_) => {
            service.metrics.footprint_rate_limited.fetch_add(1, Ordering::Relaxed);
            return Err((StatusCode::TOO_MANY_REQUESTS, "Footprint service is busy"));
        }
    };
    let cancel = CancelOnDrop(Arc::new(AtomicBool::new(false)));
    let worker_cancel = cancel.0.clone();
    let manifest = service.manifest.clone();
    let cache = service.cache.clone();
    let _inflight = InflightGuard::enter(&service.metrics.footprint_inflight);
    let task = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        super::cli::prepare_with_cancel(&manifest, bounds, &cache, &worker_cancel)
    });
    let awaited = tokio::time::timeout(DEADLINE, task).await;
    drop(_inflight);
    let report = awaited
        .map_err(|_| { service.metrics.footprint_error.fetch_add(1, Ordering::Relaxed); (StatusCode::GATEWAY_TIMEOUT, "Footprint preparation deadline exceeded") })?
        .map_err(|_| { service.metrics.footprint_error.fetch_add(1, Ordering::Relaxed); (StatusCode::INTERNAL_SERVER_ERROR, "Footprint preparation worker failed") })?
        .map_err(|reason| {
            service.metrics.footprint_refused.fetch_add(1, Ordering::Relaxed);
            tracing::warn!(%reason, "Local footprint preparation refused");
            (StatusCode::UNPROCESSABLE_ENTITY, "Local footprint source unavailable or exceeds preparation limits")
        })?;
    if report.cache_hit { service.metrics.footprint_cache_hits.fetch_add(1, Ordering::Relaxed); }
    else { service.metrics.footprint_cache_misses.fetch_add(1, Ordering::Relaxed); }
    service.metrics.footprint_scan_bytes.fetch_add(report.declared_selected_decode_bytes as u64, Ordering::Relaxed);
    service.metrics.footprint_prep_wall_ms.fetch_add(report.query_read_millis as u64, Ordering::Relaxed);
    let catalog = match report.result {
        PreparationResult::Prepared { catalog } => catalog,
        PreparationResult::NoSource { .. } => {
            service.metrics.footprint_gap.fetch_add(1, Ordering::Relaxed);
            return Err((StatusCode::NOT_FOUND, "No intersecting footprints in the configured finite source scope"));
        }
        PreparationResult::Failed { reason } => {
            service.metrics.footprint_error.fetch_add(1, Ordering::Relaxed);
            tracing::warn!(%reason, "Local footprint preparation failed");
            return Err((StatusCode::UNPROCESSABLE_ENTITY, "Footprint preparation failed"));
        }
    };
    if catalog.artifacts.len() != 1 || catalog.artifacts[0].name != "footprints.citymodel.json" {
        service.metrics.footprint_error.fetch_add(1, Ordering::Relaxed);
        return Err((StatusCode::INTERNAL_SERVER_ERROR, "Unexpected footprint artifact catalog"));
    }
    let bytes = catalog.bytes[0].clone();
    service.metrics.footprint_ok.fetch_add(1, Ordering::Relaxed);
    service.metrics.footprint_egress_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    Response::builder().header(header::CONTENT_TYPE, "application/json")
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::ETAG, format!("\"{}\"", catalog.artifacts[0].sha256))
        .header(header::CACHE_CONTROL, "private, no-store")
        .body(Body::from(bytes)).map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Footprint response failed"))
}

pub fn routes<S: Clone + Send + Sync + 'static>(service: Option<Arc<FootprintService>>) -> Router<S> {
    match service {
        Some(service) => Router::new().route("/api/context/footprints", get(preview)).with_state(service),
        None => Router::new(),
    }
}

#[cfg(test)]
#[path = "footprint_service_tests.rs"]
mod tests;
