// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Keep HTTP/1 response boundaries visible at the transport. Once Hyper
//! coalesces two responses into a write, a partial write cannot tell us
//! which request stalled. Wait before starting the next handler instead.

use super::LiveConnection;
use axum::body::{Body, Bytes, HttpBody};
use axum::extract::{ConnectInfo, Request};
use axum::middleware::Next;
use axum::response::Response;
use http_body::{Frame, SizeHint};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

#[derive(Default)]
pub(super) struct Pipeline {
    turn: Arc<AsyncMutex<()>>,
    pending: Mutex<Option<Arc<OwnedMutexGuard<()>>>>,
}

impl Pipeline {
    pub(super) fn flushed(&self) {
        let mut pending = self.pending.lock().unwrap();
        // An intermediate flush can succeed while the body still owns
        // the other reference. Only a flush after body drop releases it.
        if pending
            .as_ref()
            .is_some_and(|turn| Arc::strong_count(turn) == 1)
        {
            *pending = None;
        }
    }
}

/// Outside the request timeout, so a queued handler cannot return a 408
/// or reserve parse resources behind a blocked response. Include ordinary
/// responses too: a stalled cache replay must keep its own idle policy.
pub(crate) async fn serialize(request: Request, next: Next) -> Response {
    let Some(ConnectInfo(connection)) = request.extensions().get::<ConnectInfo<LiveConnection>>()
    else {
        // Socketless in-process router calls have no transport to flush.
        return next.run(request).await;
    };
    let pipeline = connection.pipeline.clone();
    let turn = Arc::new(pipeline.turn.clone().lock_owned().await);
    let response = next.run(request).await;
    *pipeline.pending.lock().unwrap() = Some(turn.clone());
    response.map(|inner| Body::new(SequencedBody { inner, _turn: turn }))
}

/// Forward frames, trailers and size hints unchanged, including empty bodies.
struct SequencedBody {
    inner: Body,
    _turn: Arc<OwnedMutexGuard<()>>,
}

impl HttpBody for SequencedBody {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        Pin::new(&mut self.inner).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}
