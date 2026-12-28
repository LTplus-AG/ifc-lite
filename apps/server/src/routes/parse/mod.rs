// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parse endpoints for IFC file processing.

pub(crate) mod cache_keys;
pub(crate) mod cache_read;
mod cached_replay;
pub(crate) mod cancellation;
mod stream_batch;
pub(crate) mod stream_data_model;
mod stream_event;
mod stream_progress;
mod fetch;
pub(crate) mod jobs;
mod json;
mod parquet;
mod parquet_jobs;
mod parquet_optimized;
mod parquet_optimized_replay;
mod parquet_stream;
mod replay_header;
mod upload;

pub use fetch::{check_cache, get_cached_geometry, get_data_model, get_symbolic};
pub(crate) use jobs::run_job;
pub use json::{parse_full, parse_metadata, parse_stream};
pub use parquet::parse_parquet;
pub use parquet_optimized::parse_parquet_optimized;
pub use parquet_stream::parse_parquet_stream;
pub(crate) use stream_data_model::DataModelFill;
use upload::{admit_upload, charge_parse, request_cache_key_off_runtime};

use crate::error::ApiError;
use crate::in_flight::InFlightGuard;
use crate::admission::AdmissionGuard;
use crate::parse_worker::{run_full, Job, JobKind};
use crate::services::cache::DiskCache;
use crate::services::{DataModelEntities, OpeningFilterMode, ParquetLayout, StreamShapes};
use crate::AppState;
use ifc_lite_processing::{SymbolicDataWithProvenance, TessellationQuality};
use bytes::Bytes;
use std::sync::Arc;

/// Query parameters shared by all parse endpoints.
#[derive(serde::Deserialize, Default, Clone)]
pub struct ParseQuery {
    /// Opt into material-layer wall slicing; omitted is false.
    #[serde(default)]
    pub layer_slicing: bool,
    /// Opening filter mode: "default", "ignore_all", or "ignore_opaque".
    #[serde(default)]
    pub opening_filter: OpeningFilterMode,
    /// Tessellation detail level (#976): "lowest" | "low" | "medium" | "high"
    /// | "highest". Omitted = "medium" (byte-identical to the historical
    /// output — and to what the wasm path produces without
    /// `setTessellationQuality`, keeping client and server meshes in parity).
    #[serde(default)]
    pub tessellation_quality: Option<String>,
    /// Flat-Parquet mesh-table layout (#3888): "flat" (default) or
    /// "shared-shapes" — see [`ParquetLayout`] for why it is opt-in. A query
    /// parameter rather than a header because every endpoint it has to reach
    /// (both parse routes, the cache check, the cached-geometry fetch) already
    /// takes this struct, so the signal travels with the cache identity.
    #[serde(default)]
    pub parquet_layout: ParquetLayout,
    /// Whether `POST /api/v1/parse/parquet-stream` may share shapes ACROSS
    /// batches (#5407): "batch-local" (default) or "cross-batch", which needs
    /// `parquet_layout=shared-shapes`. See [`StreamShapes`] for why it is a
    /// second opt-in rather than implied by the layout. Ignored by every other
    /// route, and not part of the cache identity.
    #[serde(default)]
    pub stream_shapes: StreamShapes,
    /// Which rows the data model's entities table carries (#6034): "all"
    /// (default, every STEP instance) or "rooted" (objects with a GlobalId,
    /// plus every instance another data-model table references). See
    /// [`DataModelEntities`]. Read by every route that writes the data model
    /// (`/parse/parquet`, `/parse/parquet/optimized`, `/parse/parquet-stream`)
    /// and by `/cache/check`, because it selects WHICH data-model entry has to
    /// exist; the geometry and metadata entries are the same for both.
    #[serde(default)]
    pub data_model_entities: DataModelEntities,
    /// SHA-256 of the file the client is asking about, hex, lowercase (#3901).
    ///
    /// Read by `POST /api/v1/parse/parquet-stream` and (since #5128)
    /// `POST /api/v1/parse/parquet/optimized`, and only when the request
    /// carries no multipart body: see [`cached_replay::replay_by_client_hash`]
    /// and [`parquet_optimized_replay::replay_optimized_by_client_hash`] for
    /// what each does and what it is not allowed to do. It lives on this
    /// struct rather than in a header so it travels with the rest of the cache
    /// identity (`opening_filter`, `tessellation_quality`, `parquet_layout`)
    /// through the one place every parse route already parses. A hash paired
    /// with the wrong layout names a different entry, and splitting one
    /// identity across two transports is how such pairings drift apart.
    #[serde(default)]
    pub sha256: Option<String>,
}

impl ParseQuery {
    /// The stream's batch-sharing mode, refusing cross-batch sharing on the
    /// flat layout: that layout has no rotation columns and must stay
    /// byte-identical to v5, so it cannot share anything, and a client asking
    /// for it has misread the contract.
    fn resolved_stream_shapes(&self) -> Result<StreamShapes, ApiError> {
        if self.stream_shapes == StreamShapes::CrossBatch && !self.parquet_layout.has_rotation() {
            return Err(ApiError::BadRequest(
                "stream_shapes=cross-batch requires parquet_layout=shared-shapes".to_string(),
            ));
        }
        Ok(self.stream_shapes)
    }

    /// `base` with this query's opening filter, tessellation quality and layer
    /// slicing: the settings every parse of an upload runs with.
    pub(crate) fn processing_request(
        &self,
        base: ifc_lite_processing::ProcessingRequest,
        cancel: &Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<ifc_lite_processing::ProcessingRequest, ApiError> {
        Ok(base
            .opening_filter(self.opening_filter)
            .quality(self.resolved_tessellation_quality()?)
            .layer_slicing(self.layer_slicing)
            // JSON writes an infinite coordinate as `null`.
            .drop_non_finite(true)
            .cancel(Arc::clone(cancel)))
    }

    /// Resolve and validate the requested tessellation level.
    fn resolved_tessellation_quality(&self) -> Result<TessellationQuality, ApiError> {
        match self.tessellation_quality.as_deref() {
            None => Ok(TessellationQuality::default()),
            Some(s) => TessellationQuality::parse_label(s).ok_or_else(|| {
                ApiError::BadRequest(format!(
                    "Unknown tessellation_quality '{s}' — expected lowest | low | medium | high | highest"
                ))
            }),
        }
    }
}

/// Charge `admission` for this request's parse and build its worker job,
/// with the limit the charge paid for (see [`charge_parse`]). `raw_query` is
/// the request's query string, which the worker parses as the route did.
async fn charged_job(
    state: &AppState,
    admission: &mut AdmissionGuard,
    kind: JobKind,
    raw_query: Option<String>,
    cache_key: &str,
    model_bytes: u64,
) -> Result<(Job, u64), ApiError> {
    let limit = charge_parse(state, admission, kind, model_bytes).await?;
    let job = Job {
        kind,
        query: raw_query.unwrap_or_default(),
        cache_key: cache_key.to_string(),
        // #13750: concurrent workers share the thread budget. Never pass
        // zero, which would let Rayon choose a full machine-sized pool.
        worker_threads: (state.config.worker_threads / state.config.max_concurrent_parses.max(1)).max(1),
        initial_batch_size: state.config.initial_batch_size,
        max_batch_size: state.config.max_batch_size,
        frame_bytes: crate::parse_worker::stream_limits(limit).frame_cut(),
    };
    Ok((job, limit))
}

/// Parse `data` in a memory-limited worker (see `crate::parse_worker`) for a
/// route that answers once: its `N` outputs (`jobs.rs`) and the admission,
/// cut to them. The admission rides the worker; a cancelled handler kills it
/// and frees the slot once it is gone.
async fn parse_in_worker<const N: usize>(
    state: &AppState,
    kind: JobKind,
    raw_query: Option<String>,
    cache_key: &str,
    data: Bytes,
    mut admission: AdmissionGuard,
) -> Result<([Bytes; N], AdmissionGuard), ApiError> {
    let (job, limit) =
        charged_job(state, &mut admission, kind, raw_query, cache_key, data.len() as u64).await?;
    let (blobs, admission) = run_full(
        &state.config.parse_worker,
        std::path::Path::new(&state.config.cache_dir),
        job,
        data,
        admission,
        limit,
    )
    .await?;
    let outputs = <[Bytes; N]>::try_from(blobs)
        .map_err(|_| ApiError::Internal("parse worker sent the wrong outputs".into()))?;
    Ok((outputs, admission))
}

/// Mark the symbolic sidecar for `cache_key` as being written, so
/// `GET /api/v1/parse/symbolic/{cache_key}` answers 202 rather than 404
/// until the write lands (#7676, SERVER-21). Call it in the handler, before
/// the response goes out, and hand the marker to
/// [`cache_symbolic_data_off_runtime`]: a marker begun inside a spawned task
/// leaves a window where a client already holding the key sees 404.
///
/// Shares the data-model fills' marker set (#5129). Keys are whole entry
/// keys, so a symbolic marker never answers for a data model.
fn begin_symbolic_fill(state: &AppState, cache_key: &str) -> InFlightGuard {
    state.data_model_in_flight.begin(cache_keys::symbolic_cache_key(cache_key))
}

/// Write the symbolic sidecar through [`cache_keys::cache_symbolic_data`] on
/// the blocking pool (#4696), clearing `fill` (from [`begin_symbolic_fill`])
/// once the write has resolved either way.
///
/// That call JSON-encodes the whole 2D symbol stream before it writes, and
/// awaited on an async worker the encode holds that worker for its whole
/// length. Every parse route writes the sidecar through here. The write itself
/// is async, so the blocking thread drives it with `Handle::block_on`.
async fn cache_symbolic_data_off_runtime(
    cache: Arc<DiskCache>,
    fill: InFlightGuard,
    cache_key: String,
    symbolic: SymbolicDataWithProvenance,
) {
    let runtime = tokio::runtime::Handle::current();
    let written = tokio::task::spawn_blocking(move || {
        runtime.block_on(cache_keys::cache_symbolic_data(&cache, &cache_key, &symbolic))
    })
    .await;
    if let Err(e) = written {
        tracing::error!(error = %e, "Symbolic data cache task failed");
    }
    drop(fill);
}

/// Write the symbolic sidecar a worker already encoded (`jobs.rs`), clearing
/// `fill` once the write has resolved either way. No encode, so no blocking
/// pool, unlike [`cache_symbolic_data_off_runtime`].
async fn cache_symbolic_json(cache: &DiskCache, fill: InFlightGuard, cache_key: &str, json: &[u8]) {
    if let Err(e) = cache.set_bytes(&cache_keys::symbolic_cache_key(cache_key), json).await {
        tracing::error!(error = %e, cache_key = %cache_key, "Failed to cache symbolic data");
    }
    drop(fill);
}

#[cfg(test)]
mod parquet_tests;

#[cfg(test)]
mod parquet_optimized_tests;

#[cfg(test)]
mod json_tests;

#[cfg(test)]
mod json_cache_version_tests;

#[cfg(test)]
mod cancellation_tests;

#[cfg(test)]
mod geometry_count_8341_tests;

#[cfg(test)]
mod finish_tests;
#[cfg(test)]
mod non_finite_tests;

#[cfg(test)]
mod worker_thread_tests;

#[cfg(test)]
mod fetch_tests;

#[cfg(test)]
mod cache_keys_symbolic_tests;

#[cfg(test)]
mod cache_keys_tests;

#[cfg(test)]
mod data_model_entities_tests;

#[cfg(test)]
mod cached_replay_tests;

#[cfg(test)]
mod cached_replay_batches_tests;

#[cfg(test)]
#[path = "resolved_tessellation_quality_tests.rs"]
mod resolved_tessellation_quality_tests;

#[cfg(test)]
#[path = "units_15311_tests.rs"]
mod units_15311_tests;
