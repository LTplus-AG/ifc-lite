// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming geometry processing with Server-Sent Events.
//!
//! Thin bridge over the canonical `ifc_lite_processing` pipeline: a parse
//! worker (see `crate::parse_worker`) runs `ifc_lite_processing::process`
//! (the same code path as `POST /api/v1/parse` and the wasm
//! `processGeometryBatch` boundary) and writes the sink's `on_batch` events,
//! with the frame it announces before the first batch (#5407), as frames. The
//! server reads them back as [`StreamEvent`]s one frame at a time (see
//! `parse_worker::FrameCredit`).

use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::parse_worker::mesh_codec::{decode_batch, encode_batches};
use crate::parse_worker::protocol::{from_cbor, to_cbor};
use crate::parse_worker::{Emit, Frame, FrameCredit, Job, JobKind, Mode, Tag, Worker};
use crate::routes::parse::{DataModelFill, ParseQuery};
use crate::services::parquet_data_model::DataModelParquetError;
use crate::services::{extract_data_model_with, serialize_data_model_to_parquet, DataModelOptions};
use crate::types::{with_finishes, StreamEvent};
use ifc_lite_processing::style::SpecularMaterial;
use async_stream::stream;
use bytes::Bytes;
use super::worker_stream::WorkerStream;
use ifc_lite_processing::{process, Batching, FrameEvent, MeshData, ProcessingRequest, ProcessingSink};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

/// How many events may wait for the response stream: an inline job's. A
/// worker process's frames are read one at a time ([`FrameCredit`]); a
/// slow client is bounded at the socket (see `write_timeout`).
pub(crate) const EVENT_BUFFER_EVENTS: usize = 4;

/// Stream `job` (a `Stream` or `StreamWithDataModel` job) on `content` in a
/// worker limited to `limit` bytes, killed if it sends nothing for `silence`
/// (once the `200` is out, the request timeout no longer covers it). A
/// client that stops reading stops the worker; that pause is not silence.
///
/// The admission is held until every holder is done: the worker (it keeps its
/// memory until it has exited), the response stream (the channel can still
/// hold emitted events after the worker exits), the data-model cache write,
/// and the caller's own background writes (the parquet stream's geometry and
/// symbolic cache). An Arc'd guard held by each releases on whichever
/// finishes last.
///
/// A client that goes away ends the worker's stdin: the worker stops meshing
/// between chunks and skips `Complete`, but still finishes the data model for
/// `data_model`, which a later `GET /parse/data-model` reads.
pub fn process_streaming(
    mode: &Mode,
    job: Job,
    content: Bytes,
    limit: u64,
    silence: Option<Duration>,
    admission: Option<Arc<AdmissionGuard>>,
    data_model: Option<DataModelFill>,
) -> WorkerStream {
    let (tx, mut rx) = mpsc::channel::<(StreamEvent, FrameCredit)>(EVENT_BUFFER_EVENTS);
    let mode = mode.clone();
    let held = admission.clone();
    let data_model = data_model.map(|fill| fill.holding(admission.clone()));
    let task = tokio::spawn(async move {
        // A client that leaves while the model is still being handed over
        // ends the start (dropped, it kills the worker before freeing the
        // slot), unless the worker still owes the data model.
        let start = Worker::start(&mode, job, content, limit, silence, held);
        let started = if data_model.is_some() {
            start.await
        } else {
            tokio::select! {
                started = start => started,
                () = tx.closed() => return,
            }
        };
        match started {
            Ok(worker) => pump_frames(worker, tx, data_model).await,
            Err(e) => { let _ = tx.send((StreamEvent::failed(&e), FrameCredit::default())).await; }
        }
    });

    WorkerStream::new(task.abort_handle(), stream! {
        let _admission = admission;
        while let Some((event, credit)) = rx.recv().await {
            yield event;
            // Polled again: the consumer has taken the event on.
            drop(credit);
        }
    })
}

/// Frame stream driven by [`pump_frames`]: [`Worker`] in production, or a
/// controlled source in tests that observe drop and close ordering.
pub(crate) trait FrameSource: Send {
    fn next_frame(&mut self) -> impl std::future::Future<Output = Result<Option<(Frame, FrameCredit)>, ApiError>> + Send;
    fn close_input(&mut self);
    fn stop(&mut self) -> impl std::future::Future<Output = Option<ApiError>> + Send;
    fn finish(&mut self) -> impl std::future::Future<Output = Result<(), ApiError>> + Send;
}

impl<H: Send + 'static> FrameSource for Worker<H> {
    fn next_frame(&mut self) -> impl std::future::Future<Output = Result<Option<(Frame, FrameCredit)>, ApiError>> + Send { Worker::next_frame(self) }
    fn close_input(&mut self) { Worker::close_input(self); }
    fn stop(&mut self) -> impl std::future::Future<Output = Option<ApiError>> + Send { Worker::stop(self) }
    fn finish(&mut self) -> impl std::future::Future<Output = Result<(), ApiError>> + Send { Worker::finish(self) }
}

/// Forward frames from `worker` to `tx` and `data_model`, holding each frame's
/// credit until delivered or after closing the worker.
pub(crate) async fn pump_frames(
    worker: impl FrameSource,
    tx: mpsc::Sender<(StreamEvent, FrameCredit)>,
    data_model: Option<DataModelFill>,
) {
    // On task cancellation close the worker before releasing unsent credit.
    let mut pending_credit;
    let mut worker = worker;
    let mut data_model = data_model;
    // `None` once the response has ended: the client went away, or it has
    // its final event and only the data model is still coming.
    let mut client = Some(tx);
    loop {
        // A client that leaves while the worker is silent is noticed now.
        let next = match &client {
            Some(tx) => tokio::select! {
                next = worker.next_frame() => Some(next),
                () = tx.closed() => None,
            },
            None => Some(worker.next_frame().await),
        };
        let Some(next) = next else {
            client = None;
            worker.close_input();
            if data_model.is_none() {
                return;
            }
            continue;
        };
        // The credit goes with the event: the next frame waits for the client.
        let (frame, credit) = match next {
            Ok(Some(next)) => next,
            Ok(None) => break,
            Err(e) => {
                let error = worker.stop().await.unwrap_or(e);
                if let Some(tx) = &client {
                    let _ = tx.send((StreamEvent::failed(&error), FrameCredit::default())).await;
                }
                return;
            }
        };
        let event = match read_frame(frame, &mut data_model) {
            Ok(event) => event,
            Err(error) => {
                // Corrupt frames end both the client stream and the pending fill.
                data_model = None;
                Some(StreamEvent::failed(&error))
            }
        };
        if let (Some(event), Some(tx)) = (event, &client) {
            let terminal = matches!(event, StreamEvent::Complete { .. } | StreamEvent::Error { .. });
            if terminal && data_model.is_none() {
                drop(worker);
                drop(credit);
                let _ = tx.send((event, FrameCredit::default())).await;
                return;
            }
            pending_credit = credit;
            let sent = match tx.reserve().await {
                Ok(slot) if terminal => { slot.send((event, FrameCredit::default())); drop(pending_credit); true }
                Ok(slot) => { slot.send((event, pending_credit)); true }
                Err(_) if data_model.is_none() => return,
                Err(_) => { worker.close_input(); drop(pending_credit); false }
            };
            if terminal || !sent { client = None; }
        } else if client.is_none() && data_model.is_none() {
            drop(worker);
            return;
        }
    }
    let ended = worker.finish().await;
    if let (Err(e), Some(tx)) = (ended, &client) {
        let _ = tx.send((StreamEvent::failed(&e), FrameCredit::default())).await;
    }
}

/// One worker frame: an event for the client, or the data model for the cache.
fn read_frame(frame: Frame, data_model: &mut Option<DataModelFill>) -> Result<Option<StreamEvent>, ApiError> {
    let failed = |what: &str, e: &dyn std::fmt::Display| {
        ApiError::Internal(format!("parse worker sent an unreadable {what}: {e}"))
    };
    match frame.tag {
        Tag::Event => from_cbor(&frame.payload).map(Some).map_err(|e| failed("event", &e)),
        Tag::Batch => {
            let (batch_number, baked_basis, meshes) =
                decode_batch(&frame.payload).map_err(|e| failed("batch", &e))?;
            Ok(Some(StreamEvent::Batch { meshes, batch_number, baked_basis }))
        }
        Tag::DataModel => {
            if let Some(fill) = data_model.take() { fill.store(Ok(frame.payload)); }
            Ok(None)
        }
        Tag::DataModelRefused => {
            let reason = String::from_utf8_lossy(&frame.payload).into_owned();
            if let Some(fill) = data_model.take() { fill.store(Err(DataModelParquetError::Refused(reason))); }
            Ok(None)
        }
        Tag::Error => Err(crate::parse_worker::decode_error(&frame.payload)),
        Tag::Blob => Err(ApiError::Internal("parse worker sent an unexpected blob".into())),
    }
}

/// The worker side: run the streaming parse, and for
/// [`JobKind::StreamWithDataModel`] the data model beside it.
pub(crate) fn stream_job(
    job: &Job,
    query: &ParseQuery,
    content: Vec<u8>,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> Result<(), ApiError> {
    // #5984: every batch's meshes carry their IFC-authored finish, which the
    // pass joins from its own scan (`with_finishes`).
    let request = with_finishes(
        query
            .processing_request(ProcessingRequest::default(), cancel)?
            .batching(Batching::new(job.initial_batch_size.max(1), job.max_batch_size.max(1)))
            // Batches are forwarded as they are emitted - retaining them in
            // the ProcessingResult would double peak memory.
            .retain_meshes(false),
    );
    let delivered = std::thread::scope(|scope| {
        if job.kind == JobKind::StreamWithDataModel {
            let options = DataModelOptions::for_entities(query.data_model_entities);
            let content = &content;
            scope.spawn(move || data_model_job(content, options, emit));
        }
        stream_geometry(&content, &request, job.frame_bytes, emit, cancel)
    });
    delivered.then_some(()).ok_or_else(|| ApiError::Internal("the stream's last event was not sent".into()))
}

fn data_model_job(content: &[u8], options: DataModelOptions, emit: &dyn Emit) {
    // The extraction applies the entities variant itself (#9582).
    let model = extract_data_model_with(content, options).model;
    let parquet = serialize_data_model_to_parquet(&model);
    drop(model);
    let _ = match parquet {
        Ok(parquet) => emit.frame(Tag::DataModel, &parquet),
        Err(DataModelParquetError::Refused(reason)) => {
            emit.frame(Tag::DataModelRefused, reason.as_bytes())
        }
        Err(e) => {
            tracing::error!(error = %e, "Failed to serialize data model from stream");
            Ok(())
        }
    };
    crate::parse_worker::cap_alloc::flush_thread();
}

fn stream_geometry(
    content: &[u8],
    request: &ProcessingRequest,
    frame_bytes: usize,
    emit: &dyn Emit,
    cancel: &Arc<AtomicBool>,
) -> bool {
    let mut sink = FrameSink {
        emit, frame_bytes, finishes: Vec::new(), baked_basis: None,
        started: false, batch_number: 0, last_type: String::new(), broken: false,
    };
    let result = process(content, request, &mut sink);
    let (started, broken) = (sink.started, sink.broken);
    if cancel.load(Ordering::Relaxed) || broken {
        // Client gone: the partial result must not be presented as a completed
        // parse - skip Complete AND the symbolic extraction (which re-scans
        // the file).
        tracing::info!("SSE client disconnected; streaming parse stopped early");
        return true;
    }
    let opened = started || event(emit, &StreamEvent::Start { total_estimate: 0 });
    // In the frame the batches above were baked in (#4706), stopped like the
    // parse when the client leaves (#13611).
    let symbolic = crate::routes::parse::jobs::symbolic_in_frame(content, result.frame, cancel);
    if cancel.load(Ordering::Relaxed) {
        return true;
    }
    // Whether the stream's ending went out: the server takes a worker that
    // exits without one as a parse that ended cleanly.
    opened && match symbolic {
        Ok(symbolic_data) => event(emit, &StreamEvent::Complete {
            stats: result.stats,
            metadata: result.metadata,
            mesh_coordinate_space: Some(result.mesh_coordinate_space),
            site_transform: result.site_transform,
            building_transform: result.building_transform,
            symbolic_data,
        }),
        // The message as before the code was added; the code as the route's.
        Err(error) => {
            let message = error.to_string();
            let code = ApiError::from(error).status_and_code().1.to_string();
            event(emit, &StreamEvent::Error { message, code: Some(code) })
        }
    }
}

fn event(emit: &dyn Emit, event: &StreamEvent) -> bool {
    to_cbor(event).is_ok_and(|bytes| emit.frame(Tag::Event, &bytes).is_ok())
}

/// What the pipeline hears, written out as frames.
struct FrameSink<'a> {
    emit: &'a dyn Emit,
    frame_bytes: usize,
    /// The finishes of the batch about to arrive (`on_finishes` fires just
    /// before each `on_batch`).
    finishes: Vec<Option<SpecularMaterial>>,
    /// The basis the batches are baked in, delivered before the first batch (#5407).
    baked_basis: Option<[f64; 16]>,
    started: bool,
    batch_number: usize,
    last_type: String,
    /// The parent stopped reading.
    broken: bool,
}

impl ProcessingSink for FrameSink<'_> {
    fn on_frame(&mut self, frame: &FrameEvent) {
        self.baked_basis = Some(frame.baked_basis);
    }

    fn on_finishes(&mut self, finishes: &[Option<SpecularMaterial>]) {
        self.finishes = finishes.to_vec();
    }

    fn on_batch(&mut self, meshes: &[MeshData], processed: usize, total: usize) {
        if self.broken {
            return;
        }
        if !self.started {
            self.started = true;
            let start = StreamEvent::Start { total_estimate: total };
            let indexing = StreamEvent::Progress { processed: 0, total, current_type: "indexing".into() };
            self.broken |= !event(self.emit, &start) || !event(self.emit, &indexing);
        }
        if let Some(mesh) = meshes.last() {
            self.last_type = mesh.ifc_type.clone();
        }
        let (emit, broken) = (self.emit, &mut self.broken);
        let finishes = std::mem::take(&mut self.finishes);
        let basis = self.baked_basis.as_ref();
        encode_batches(&mut self.batch_number, basis, meshes, &finishes, self.frame_bytes, |batch| {
            *broken |= emit.frame(Tag::Batch, &batch).is_err();
            !*broken
        });
        let progress = StreamEvent::Progress {
            processed,
            total,
            current_type: self.last_type.clone(),
        };
        self.broken |= !event(self.emit, &progress);
    }
}

/// [`process_streaming`] as the JSON stream route runs it, inline, with the
/// default opening filter and quality: what the stream tests drive.
#[cfg(test)]
pub(crate) fn test_stream(
    content: Bytes,
    initial_batch_size: usize,
    max_batch_size: usize,
    layer_slicing: bool,
) -> WorkerStream {
    let query = if layer_slicing { "layer_slicing=true".into() } else { String::new() };
    let job = Job {
        kind: JobKind::Stream, query, cache_key: String::new(), worker_threads: 1,
        initial_batch_size, max_batch_size,
        frame_bytes: crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES,
    };
    process_streaming(&Mode::Inline, job, content, 0, None, None, None)
}

#[cfg(test)]
#[path = "streaming_tests.rs"]
mod streaming_tests;
