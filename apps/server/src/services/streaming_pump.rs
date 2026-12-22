// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming frame pump between a parse worker and the response/data-model sinks.

use crate::error::ApiError;
use crate::parse_worker::mesh_codec::decode_batch;
use crate::parse_worker::protocol::from_cbor;
use crate::parse_worker::{Frame, FrameCredit, Tag, Worker};
use crate::routes::parse::DataModelFill;
use crate::services::parquet_data_model::DataModelParquetError;
use crate::types::StreamEvent;
use tokio::sync::mpsc;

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
