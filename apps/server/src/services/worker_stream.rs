// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The live event stream owns the connection's right to stop its worker.

use crate::types::StreamEvent;
use crate::write_timeout::{Connection, LiveConnection};
use futures::Stream;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use tokio::task::AbortHandle;

pub(crate) struct WorkerStream {
    events: Pin<Box<dyn Stream<Item = StreamEvent> + Send>>,
    task: Arc<AbortHandle>,
}

impl WorkerStream {
    pub(super) fn new(
        task: AbortHandle,
        events: impl Stream<Item = StreamEvent> + Send + 'static,
    ) -> Self {
        Self {
            events: Box::pin(events),
            task: Arc::new(task),
        }
    }

    pub(crate) fn on_connection(self, connection: Connection) -> Self {
        LiveConnection::bind(connection, &self.task);
        self
    }
}

impl Stream for WorkerStream {
    type Item = StreamEvent;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.events.as_mut().poll_next(cx)
    }
}
