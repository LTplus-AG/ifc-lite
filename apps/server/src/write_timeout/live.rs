// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13752: charge only time spent waiting for socket capacity. A live
//! response can stall for 30 seconds. Every 8 KiB written buys another
//! second, up to 30, so neither a fast start nor a trickle buys an
//! indefinite pause. Time spent producing the next event costs nothing.

use super::WriteTimeoutListener;
use axum::extract::connect_info::{ConnectInfo, Connected};
use axum::serve::IncomingStream;
use axum::Extension;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::task::AbortHandle;

const GRACE: Duration = Duration::from_secs(30);
const BYTES_PER_SEC: usize = 8 * 1024;

/// HTTP/1 writes responses in request order. Keep each binding until
/// its final flush, even if a pipelined handler binds another worker
/// while Hyper still has bytes buffered for the previous response.
#[derive(Default, Clone)]
pub(crate) struct LiveConnection(Arc<Mutex<VecDeque<Rate>>>);

struct Rate {
    body: Weak<AbortHandle>,
    // A separate handle can cancel the task even after the body is gone.
    worker: AbortHandle,
    left: Duration,
}

impl Connected<IncomingStream<'_, WriteTimeoutListener>> for LiveConnection {
    fn connect_info(stream: IncomingStream<'_, WriteTimeoutListener>) -> Self {
        stream.io().live.clone()
    }
}

/// In-process router tests have no socket.
pub(crate) type Connection = Option<Extension<ConnectInfo<LiveConnection>>>;

impl LiveConnection {
    pub(crate) fn bind(connection: Connection, task: &Arc<AbortHandle>) {
        if let Some(Extension(ConnectInfo(live))) = connection {
            live.0.lock().unwrap().push_back(Rate {
                body: Arc::downgrade(task),
                worker: task.as_ref().clone(),
                left: GRACE,
            });
        }
    }

    pub(super) fn allowance(&self) -> Option<Duration> {
        // Hyper may still have bytes to write after both the worker and
        // body finish. Only a successful final flush retires the bound.
        self.0.lock().unwrap().front().map(|rate| rate.left)
    }

    pub(super) fn progress(&self, blocked: Duration, bytes: usize) {
        let mut live = self.0.lock().unwrap();
        if let Some(rate) = live.front_mut() {
            let credit = Duration::from_secs_f64(bytes as f64 / BYTES_PER_SEC as f64);
            rate.left = rate
                .left
                .saturating_sub(blocked)
                .saturating_add(credit)
                .min(GRACE);
        }
    }

    pub(super) fn flushed(&self) {
        // One successful transport flush can cover multiple completed
        // HTTP/1 responses. A still-open body keeps its own allowance.
        let mut live = self.0.lock().unwrap();
        while live
            .front()
            .is_some_and(|rate| rate.body.strong_count() == 0)
        {
            live.pop_front();
        }
    }

    pub(super) fn abort(&self) {
        // The socket is closing. Only the oldest unflushed response
        // timed out. Later workers follow the normal disconnect path.
        let mut live = std::mem::take(&mut *self.0.lock().unwrap());
        if let Some(rate) = live.pop_front() {
            if !rate.worker.is_finished() {
                tracing::warn!("Closing slow parse stream and stopping its worker");
                rate.worker.abort();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::write_timeout::WriteTimeoutIo;
    use std::io::{ErrorKind, IoSlice};
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};
    use tokio::task::yield_now;
    use tokio::time::advance;

    /// #13752: a byte of progress renews the idle timeout but must not
    /// reset the time already spent blocked. Exercise both write paths.
    #[tokio::test(start_paused = true)]
    async fn trickling_past_the_allowance_aborts_the_worker_even_without_an_idle_timer() {
        let (socket, mut peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let worker = tokio::spawn(std::future::pending::<()>());
        let owner = Arc::new(worker.abort_handle());
        LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
        socket.write_all(b"a").await.unwrap();
        let write = tokio::spawn(async move {
            socket.write_all(b"b").await?;
            socket.write_vectored(&[IoSlice::new(b"c")]).await
        });
        yield_now().await;
        advance(Duration::from_secs(20)).await;
        assert_eq!(peer.read_u8().await.unwrap(), b'a');
        yield_now().await;
        advance(Duration::from_secs(11)).await;
        yield_now().await;
        assert!(
            write.is_finished(),
            "one byte bought a full new grace period"
        );
        assert_eq!(
            write.await.unwrap().unwrap_err().kind(),
            ErrorKind::TimedOut
        );
        assert!(tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .expect("worker still running")
            .unwrap_err()
            .is_cancelled());
        assert_eq!(peer.read_u8().await.unwrap(), b'b');
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    }

    /// #13752: healthy progress replenishes the allowance. A slow producer
    /// spends none, and a later non-streaming request has no rate floor.
    #[tokio::test(start_paused = true)]
    async fn sustained_progress_and_producer_time_do_not_expire_a_stream() {
        let (socket, mut peer) = duplex(BYTES_PER_SEC);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let worker = tokio::spawn(std::future::pending::<()>());
        let owner = Arc::new(worker.abort_handle());
        LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
        let mut chunk = vec![0; BYTES_PER_SEC];
        socket.write_all(&chunk).await.unwrap();
        for _ in 0..35 {
            advance(GRACE * 2).await;
            let write = socket.write_all(&chunk);
            tokio::pin!(write);
            assert!(futures::poll!(&mut write).is_pending());
            advance(Duration::from_secs(1)).await;
            let mut received = vec![0; BYTES_PER_SEC];
            peer.read_exact(&mut received).await.unwrap();
            write.await.unwrap();
        }
        drop(owner);
        socket.flush().await.unwrap();
        let write = socket.write_all(b"x");
        tokio::pin!(write);
        assert!(futures::poll!(&mut write).is_pending());
        advance(GRACE * 2).await;
        assert!(futures::poll!(&mut write).is_pending());
        peer.read_exact(&mut chunk).await.unwrap();
        write.await.unwrap();
        assert!(!worker.is_finished());
        worker.abort();
    }

    /// #13752: Hyper can buffer the tail until after the worker exits
    /// and the response body drops. The first stall still gets a deadline.
    #[tokio::test(start_paused = true)]
    async fn completed_stream_tail_times_out_on_its_first_blocked_write() {
        for idle in [None, Some(GRACE * 4)] {
            let (socket, mut peer) = duplex(1);
            let mut socket = WriteTimeoutIo::new(socket, idle);
            let worker = tokio::spawn(async {});
            let owner = Arc::new(worker.abort_handle());
            LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
            socket.write_all(b"a").await.unwrap();
            socket.flush().await.unwrap(); // Intermediate flush while the body is live.
            worker.await.unwrap();
            drop(owner);

            let write = socket.write_all(b"b");
            tokio::pin!(write);
            assert!(futures::poll!(&mut write).is_pending());
            advance(GRACE - Duration::from_secs(1)).await;
            assert!(futures::poll!(&mut write).is_pending());
            advance(Duration::from_secs(1)).await;
            assert!(matches!(
                futures::poll!(&mut write),
                std::task::Poll::Ready(Err(e)) if e.kind() == ErrorKind::TimedOut
            ));
            assert_eq!(peer.read_u8().await.unwrap(), b'a');
            assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
        }
    }

    /// #13752: finishing a response during a blocked write must neither
    /// cancel the timer nor buy a fresh 30 seconds for the buffered tail.
    #[tokio::test(start_paused = true)]
    async fn completed_stream_keeps_the_original_tail_deadline() {
        let (socket, _peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let (finish, done) = tokio::sync::oneshot::channel::<()>();
        let worker = tokio::spawn(done);
        let owner = Arc::new(worker.abort_handle());
        LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
        socket.write_all(b"a").await.unwrap();
        let tail = [IoSlice::new(b"b")];
        let write = socket.write_vectored(&tail);
        tokio::pin!(write);
        assert!(futures::poll!(&mut write).is_pending());
        advance(GRACE / 2).await;
        finish.send(()).unwrap();
        worker.await.unwrap().unwrap();
        drop(owner);
        assert!(futures::poll!(&mut write).is_pending());
        advance(GRACE / 2).await;
        assert!(matches!(
            futures::poll!(&mut write),
            std::task::Poll::Ready(Err(e)) if e.kind() == ErrorKind::TimedOut
        ));
    }

    /// #13752 review: dropping the body cannot restart a shorter idle
    /// clock, even when the worker also exits before the next socket poll.
    #[tokio::test(start_paused = true)]
    async fn idle_deadline_keeps_the_original_stall_start() {
        for worker_done in [false, true] {
            let (socket, _peer) = duplex(1);
            let mut socket = WriteTimeoutIo::new(socket, Some(Duration::from_secs(5)));
            let worker = tokio::spawn(std::future::pending::<()>());
            let owner = Arc::new(worker.abort_handle());
            LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
            socket.write_all(b"a").await.unwrap();
            let write = socket.write_all(b"b");
            tokio::pin!(write);
            assert!(futures::poll!(&mut write).is_pending());
            advance(Duration::from_secs(4)).await;
            drop(owner);
            if worker_done {
                worker.abort();
                yield_now().await;
                assert!(worker.is_finished());
            }
            assert!(futures::poll!(&mut write).is_pending());
            advance(Duration::from_secs(1)).await;
            let result = futures::poll!(&mut write);
            assert!(
                matches!(result, std::task::Poll::Ready(Err(e)) if e.kind() == ErrorKind::TimedOut)
            );
            assert!(tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .expect("worker still running")
                .unwrap_err()
                .is_cancelled());
        }
    }

    /// #13752 review: Hyper may finish polling the response before its
    /// first blocked write. Retain the worker until those bytes flush.
    #[tokio::test(start_paused = true)]
    async fn tail_first_blocked_after_body_drop_still_has_a_rate_limit() {
        let (socket, _peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let worker = tokio::spawn(std::future::pending::<()>());
        let owner = Arc::new(worker.abort_handle());
        LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
        socket.write_all(b"a").await.unwrap();
        drop(owner);
        let result = tokio::time::timeout(GRACE * 2, socket.write_all(b"b")).await;
        assert_eq!(
            result
                .expect("tail stalled indefinitely")
                .unwrap_err()
                .kind(),
            ErrorKind::TimedOut
        );
        assert!(tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .expect("worker still running")
            .unwrap_err()
            .is_cancelled());
        assert_eq!(
            socket.write_all(b"c").await.unwrap_err().kind(),
            ErrorKind::NotConnected
        );
    }

    /// #13752: a normal disconnect lets Parquet finish its data model.
    /// Expiry must instead stop even a worker that still owes that frame.
    #[cfg(unix)]
    #[tokio::test]
    async fn expiry_cancels_the_pending_parquet_fill_and_reaps_its_worker() {
        use crate::parity_tests::{released, test_state};
        use crate::parse_worker::protocol::{to_cbor, write_frame};
        use crate::parse_worker::{stand_in, stream_job, JobKind, Mode, Tag};
        use crate::routes::parse::{cache_keys::data_model_cache_key, DataModelFill};
        use crate::services::process_streaming;
        use crate::types::StreamEvent;
        use futures::StreamExt;

        let state = test_state("parquet-rate").await;
        let guard = Arc::new(state.admission.acquire(1).await.unwrap());
        let weak = Arc::downgrade(&guard);
        let key = data_model_cache_key("pending", Default::default());
        let fill = DataModelFill::begin(&state, "pending", Default::default());
        let (socket, _peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let complete = StreamEvent::Complete {
            stats: Default::default(),
            metadata: Default::default(),
            mesh_coordinate_space: None,
            site_transform: None,
            building_transform: None,
            symbolic_data: Default::default(),
        };
        let path =
            std::env::temp_dir().join(format!("ifc-lite-buffered-tail-{}", std::process::id()));
        let mut frame = Vec::new();
        write_frame(&mut frame, Tag::Event, &to_cbor(&complete).unwrap()).unwrap();
        std::fs::write(&path, frame).unwrap();
        let worker = stand_in(
            "buffered-tail",
            &format!("cat '{}'; exec sleep 30", path.display()),
        );
        let connection = socket.live.clone();
        let mut stream = process_streaming(
            &Mode::Process(worker),
            stream_job(JobKind::StreamWithDataModel),
            bytes::Bytes::from_static(b"x"),
            0,
            None,
            Some(guard),
            Some(fill),
        )
        .on_connection(Some(Extension(ConnectInfo(socket.live.clone()))));
        assert!(matches!(
            stream.next().await,
            Some(StreamEvent::Complete { .. })
        ));
        assert!(stream.next().await.is_none());
        std::fs::remove_file(path).unwrap();
        assert!(state.data_model_in_flight.contains(&key));
        // Only accelerate the socket clock. Wait for the actual OS child
        // to be reaped with real time, just as on a real connection.
        tokio::time::pause();
        socket.write_all(b"a").await.unwrap();
        let write = socket.write_all(b"b");
        tokio::pin!(write);
        assert!(futures::poll!(&mut write).is_pending());
        advance(GRACE / 2).await;
        drop(stream);
        // #13752: the next worker binds before the Parquet tail flushes.
        // The original worker still owns the blocked write.
        let later = tokio::spawn(std::future::pending::<()>());
        let later_body = Arc::new(later.abort_handle());
        LiveConnection::bind(Some(Extension(ConnectInfo(connection))), &later_body);
        assert!(futures::poll!(&mut write).is_pending());
        assert!(state.data_model_in_flight.contains(&key));
        advance(GRACE / 2).await;
        let result = futures::poll!(&mut write);
        assert!(
            matches!(result, std::task::Poll::Ready(Err(e)) if e.kind() == ErrorKind::TimedOut)
        );
        tokio::time::resume();
        yield_now().await;
        assert!(!later.is_finished(), "tail timeout aborted the next worker");
        assert!(
            released(&weak, Duration::from_secs(5)).await,
            "worker kept admission"
        );
        assert!(!state.data_model_in_flight.contains(&key));
        assert!(!later.is_finished());
        later.abort();
    }
}
