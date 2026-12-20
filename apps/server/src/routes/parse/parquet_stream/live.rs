// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Live SSE stream state and background cache finalization for
//! `POST /api/v1/parse/parquet-stream`.

use super::super::cache_keys::{parquet_geometry_key, parquet_metadata_key};
use super::super::cache_symbolic_data_off_runtime;
use super::super::parquet::ParquetMetadataHeader;
use super::super::stream_batch;
use super::super::stream_event::ParquetStreamEvent;
use super::super::stream_progress::{cache_stream_progress, StreamProgress, StreamProgressRecorder};
use crate::admission::AdmissionGuard;
use crate::in_flight::InFlightGuard;
use crate::services::cache::DiskCache;
use crate::services::parquet_stream_shapes::StreamShapePlanner;
use crate::services::{ParquetLayout, StreamShapes, StreamingParquetCacheWriter};
use crate::types::{MeshData, ModelMetadata, ProcessingStats, StreamEvent};
use axum::response::sse::Event;
use base64::{engine::general_purpose::STANDARD, Engine};
use ifc_lite_processing::MeshCoordinateSpace;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};

/// Per-stream state captured by the `process_streaming` map closure so each
/// `StreamEvent` transforms into an SSE `Event` and drives incremental cache
/// writes without holding large state inline in `parse_parquet_stream`.
pub(super) struct LiveStreamState {
    cache_key: String,
    layout: ParquetLayout,
    cache: Arc<DiskCache>,
    // Incremental cache writer: each batch's columns are appended as Parquet
    // row groups (GLOBAL offsets) and the meshes dropped, replacing the old
    // Arc<Mutex<Vec<MeshData>>> accumulator that held a FULL second copy of
    // the model's geometry until Complete. `None` after a writer error (the
    // cache fill is skipped; the client stream is unaffected).
    cache_writer: Arc<Mutex<Option<StreamingParquetCacheWriter>>>,
    // Cross-batch streams only: the whole-stream offsets and the shapes
    // emitted so far (#5407). Owned by the stream, NOT by the cache writer,
    // because the client's batches depend on it and must keep flowing when a
    // cache-writer error has dropped the cache fill.
    planner: Option<StreamShapePlanner>,
    // Job-unit progress checkpoints for the cache-hit replay: `progress`
    // events report the pipeline's `processed_jobs` / `total_jobs`, which the
    // geometry blob does not record (issue #3897).
    progress_recorder: StreamProgressRecorder,
    // Marked before the response goes out, written at Complete (#7676,
    // SERVER-21): `GET /parse/symbolic` answers 202, not 404, meanwhile.
    symbolic_fill: Option<InFlightGuard>,
    // The request's admission: each background cache write at Complete holds
    // a clone, so the bytes it keeps alive stay charged until it ends.
    admission: Arc<AdmissionGuard>,
}

struct CompleteCacheJob {
    cache: Arc<DiskCache>,
    cache_key: String,
    layout: ParquetLayout,
    writer: Arc<Mutex<Option<StreamingParquetCacheWriter>>>,
    stats: ProcessingStats,
    metadata: ModelMetadata,
    recorded_progress: StreamProgress,
    mesh_coordinate_space: Option<MeshCoordinateSpace>,
    site_transform: Option<Vec<f64>>,
    building_transform: Option<Vec<f64>>,
    /// Held until the job ends: the writer's bytes stay charged.
    _admission: Arc<AdmissionGuard>,
}

impl LiveStreamState {
    pub(super) fn new(
        cache_key: String,
        layout: ParquetLayout,
        stream_shapes: StreamShapes,
        cache: Arc<DiskCache>,
        symbolic_fill: InFlightGuard,
        admission: Arc<AdmissionGuard>,
        limit: u64,
    ) -> Self {
        // The fill sits in the server beside the worker: it gets its share
        // of the stream's reserve.
        let fill = crate::parse_worker::stream_limits(limit).fill;
        let writer = match StreamingParquetCacheWriter::within(layout, fill) {
            Ok(w) => Some(w),
            Err(e) => {
                tracing::error!(error = %e, "Failed to create streaming cache writer");
                None
            }
        };
        let planner = (stream_shapes == StreamShapes::CrossBatch)
            .then(|| StreamShapePlanner::new(layout, stream_shapes));
        Self {
            cache_key,
            layout,
            cache,
            cache_writer: Arc::new(Mutex::new(writer)),
            planner,
            progress_recorder: StreamProgressRecorder::default(),
            symbolic_fill: Some(symbolic_fill),
            admission,
        }
    }

    pub(super) fn handle_event(&mut self, event: StreamEvent) -> Result<Event, Infallible> {
        let sse_event = match event {
            StreamEvent::Start { total_estimate } => ParquetStreamEvent::Start {
                total_estimate,
                cache_key: self.cache_key.clone(),
            },
            StreamEvent::Progress {
                processed, total, ..
            } => {
                self.progress_recorder.on_progress(processed, total);
                ParquetStreamEvent::Progress { processed, total }
            }
            StreamEvent::Batch {
                meshes,
                batch_number,
                baked_basis,
            } => self.encode_batch_event(&meshes, batch_number, baked_basis),
            StreamEvent::Complete {
                stats,
                metadata,
                mesh_coordinate_space,
                site_transform,
                building_transform,
                symbolic_data,
                ..
            } => {
                // Cache the symbolic stream so the cached-geometry fast-path and
                // `GET /api/v1/parse/symbolic/{cache_key}` reach parity (issue #900).
                // Reuses the value already computed inside `process_streaming` —
                // no re-extraction.
                if let Some(fill) = self.symbolic_fill.take() {
                    let write = cache_symbolic_data_off_runtime(
                        self.cache.clone(),
                        fill,
                        self.cache_key.clone(),
                        symbolic_data.clone(),
                    );
                    let held = self.admission.clone();
                    tokio::spawn(async move {
                        write.await;
                        drop(held);
                    });
                }

                // Finish the incremental writer: the cache blob was built row
                // group by row group as batches streamed, so nothing is
                // re-serialized and no second copy of the geometry exists.
                tokio::spawn(finalize_stream_cache(CompleteCacheJob {
                    cache: self.cache.clone(),
                    cache_key: self.cache_key.clone(),
                    layout: self.layout,
                    writer: self.cache_writer.clone(),
                    stats: stats.clone(),
                    metadata: metadata.clone(),
                    recorded_progress: self.progress_recorder.take(),
                    mesh_coordinate_space,
                    site_transform,
                    building_transform,
                    _admission: self.admission.clone(),
                }));

                ParquetStreamEvent::Complete {
                    stats,
                    metadata,
                    symbolic_data,
                }
            }
            StreamEvent::Error { message, code } => ParquetStreamEvent::Error { message, code },
        };

        let json = serde_json::to_string(&sse_event).unwrap_or_else(|e| {
            serde_json::to_string(&ParquetStreamEvent::Error {
                message: e.to_string(),
                code: None,
            })
            .unwrap()
        });
        Ok(Event::default().data(json))
    }

    fn encode_batch_event(
        &mut self,
        meshes: &[MeshData],
        batch_number: usize,
        baked_basis: Option<[f64; 16]>,
    ) -> ParquetStreamEvent {
        self.progress_recorder.on_batch();
        // Per-batch CPU work (client-blob serialization + cache-writer
        // append) runs inside this stream map, i.e. on an async worker,
        // so it steps off the async pool for it.
        let serialized = stream_batch::off_the_async_worker(|| {
            stream_batch::encode_batch(
                meshes,
                self.layout,
                baked_basis.as_ref(),
                self.planner.as_mut(),
                &self.cache_writer,
            )
        });

        match serialized {
            Ok((parquet_bytes, bases)) => {
                let base64_data = STANDARD.encode(&parquet_bytes);
                ParquetStreamEvent::Batch {
                    data: base64_data,
                    mesh_count: meshes.len(),
                    batch_number,
                    vertex_base: bases.map(|(v, _)| v),
                    index_base: bases.map(|(_, i)| i),
                }
            }
            Err(e) => ParquetStreamEvent::Error {
                message: format!("Failed to serialize batch: {}", e),
                code: None,
            },
        }
    }
}

async fn finalize_stream_cache(job: CompleteCacheJob) {
    // Take the writer (moves out of Arc<Mutex>).
    let writer = match job.writer.lock() {
        Ok(mut guard) => guard.take(),
        Err(_) => {
            tracing::error!("Failed to lock streaming cache writer");
            return;
        }
    };
    let Some(writer) = writer else {
        tracing::warn!("Streaming cache writer unavailable; skipping cache fill");
        return;
    };
    if writer.mesh_count() == 0 {
        tracing::warn!("No meshes streamed; skipping cache fill");
        return;
    }

    tracing::info!(
        mesh_count = writer.mesh_count(),
        "Caching streamed geometry (incremental writer, no re-serialization)"
    );

    // `finish_combined` writes the outer `[geo_len][geo_bytes]
    // [dm_len=0]` framing (same as non-streaming endpoint,
    // format: [geometry_len: u32][geometry_data][data_model_len: u32])
    // directly, instead of framing the inner geometry blob and
    // then copying it a second time into an outer buffer.
    let finish_result = tokio::task::spawn_blocking(move || writer.finish_combined()).await;

    let combined_parquet = match finish_result {
        Ok(Ok(Some(combined))) => combined,
        Ok(Ok(None)) => {
            tracing::warn!("{}", stream_batch::FILL_DROPPED);
            return;
        }
        _ => {
            tracing::error!("Failed to serialize accumulated meshes for caching");
            return;
        }
    };

    // Cache geometry (same format as non-streaming)
    let parquet_cache_key = parquet_geometry_key(&job.cache_key, job.layout);
    if let Err(e) = job.cache.set_bytes(&parquet_cache_key, &combined_parquet).await {
        tracing::error!(error = %e, "Failed to cache geometry from stream");
    } else {
        tracing::info!(
            cache_key = %parquet_cache_key,
            size = combined_parquet.len(),
            "Geometry cached from stream (optimized - no re-processing)"
        );
    }

    // Cache metadata
    let metadata_header = ParquetMetadataHeader {
        cache_key: job.cache_key.clone(),
        metadata: job.metadata,
        stats: job.stats,
        mesh_coordinate_space: job.mesh_coordinate_space,
        site_transform: job.site_transform,
        building_transform: job.building_transform,
        data_model_stats: None, // Data model cached separately via data model endpoint
    };
    if let Ok(metadata_json) = serde_json::to_vec(&metadata_header) {
        let metadata_cache_key = parquet_metadata_key(&job.cache_key);
        if let Err(e) = job.cache.set_bytes(&metadata_cache_key, &metadata_json).await {
            tracing::error!(error = %e, "Failed to cache metadata from stream");
        } else {
            tracing::debug!(cache_key = %metadata_cache_key, "Metadata cached from stream");
        }
    }

    // The job-unit progress a replay must reproduce.
    cache_stream_progress(&job.cache, &job.cache_key, &job.recorded_progress).await;
}

#[cfg(test)]
#[path = "live_tests.rs"]
mod tests;
