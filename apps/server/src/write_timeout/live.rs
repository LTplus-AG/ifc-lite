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
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::task::AbortHandle;
use tokio::time::Instant;

const GRACE: Duration = Duration::from_secs(30);
const BYTES_PER_SEC: usize = 8 * 1024;

/// Shared with the live response on this HTTP/1 connection. A weak handle
/// leaves ordinary responses and later keep-alive requests unaffected.
#[derive(Default, Clone)]
pub(crate) struct LiveConnection(Arc<Mutex<Weak<AbortHandle>>>);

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
            *live.0.lock().unwrap() = Arc::downgrade(task);
        }
    }

    pub(super) fn stalled(&self, rate: &mut Option<Rate>) -> Option<Duration> {
        let task = self.0.lock().unwrap().clone();
        if task.strong_count() == 0 {
            *rate = None;
            return None;
        }
        if rate.as_ref().is_none_or(|r| !r.task.ptr_eq(&task)) {
            *rate = Some(Rate {
                task,
                left: GRACE,
                since: None,
            });
        }
        let rate = rate.as_mut()?;
        rate.since.get_or_insert_with(Instant::now);
        Some(rate.left)
    }
}

pub(super) struct Rate {
    task: Weak<AbortHandle>,
    left: Duration,
    since: Option<Instant>,
}

impl Rate {
    pub(super) fn is_live(&self) -> bool {
        self.task.strong_count() != 0
    }

    pub(super) fn progress(&mut self, bytes: usize) {
        if let Some(start) = self.since.take() {
            self.left = self.left.saturating_sub(start.elapsed());
        }
        let credit = Duration::from_secs_f64(bytes as f64 / BYTES_PER_SEC as f64);
        self.left = self.left.saturating_add(credit).min(GRACE);
    }

    pub(super) fn abort(&self) {
        if let Some(task) = self.task.upgrade() {
            // A normal disconnect can finish the Parquet data model. On
            // expiry drop the worker even if that frame is still owed.
            task.abort();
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
    /// #13752: a completed body may disappear with its last bytes still
    /// buffered in Hyper. Only the ordinary idle policy applies from then on.
    #[tokio::test(start_paused = true)]
    async fn buffered_tail_does_not_inherit_a_dead_streams_deadline() {
        for idle in [None, Some(GRACE * 4)] {
            let (socket, mut peer) = duplex(1);
            let mut socket = WriteTimeoutIo::new(socket, idle);
            let worker = tokio::spawn(std::future::pending::<()>());
            let owner = Arc::new(worker.abort_handle());
            LiveConnection::bind(Some(Extension(ConnectInfo(socket.live.clone()))), &owner);
            socket.write_all(b"a").await.unwrap();
            let write = socket.write_all(b"b");
            tokio::pin!(write);
            assert!(futures::poll!(&mut write).is_pending());
            drop(owner);
            advance(GRACE * 2).await;
            assert!(futures::poll!(&mut write).is_pending());
            assert_eq!(peer.read_u8().await.unwrap(), b'a');
            write.await.unwrap();
            assert!(!worker.is_finished());
            worker.abort();
        }
    }

    /// #13752: a normal disconnect lets Parquet finish its data model.
    /// Expiry must instead stop even a worker that still owes that frame.
    #[cfg(unix)]
    #[tokio::test]
    async fn expiry_cancels_the_pending_parquet_fill_and_reaps_its_worker() {
        use crate::parity_tests::{released, test_state};
        use crate::parse_worker::{stand_in_worker, stream_job, JobKind};
        use crate::routes::parse::{cache_keys::data_model_cache_key, DataModelFill};
        use crate::services::process_streaming;

        let state = test_state("parquet-rate").await;
        let guard = Arc::new(state.admission.acquire(1).await.unwrap());
        let weak = Arc::downgrade(&guard);
        let key = data_model_cache_key("pending", Default::default());
        let fill = DataModelFill::begin(&state, "pending", Default::default());
        let (socket, _peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let stream = process_streaming(
            &stand_in_worker(),
            stream_job(JobKind::StreamWithDataModel),
            bytes::Bytes::from_static(b"x"),
            0,
            None,
            Some(guard),
            Some(fill),
        )
        .on_connection(Some(Extension(ConnectInfo(socket.live.clone()))));
        yield_now().await;
        assert!(state.data_model_in_flight.contains(&key));
        // Only accelerate the socket clock. Wait for the actual OS child
        // to be reaped with real time, just as on a real connection.
        tokio::time::pause();
        socket.write_all(b"a").await.unwrap();
        assert_eq!(
            socket.write_all(b"b").await.unwrap_err().kind(),
            ErrorKind::TimedOut
        );
        tokio::time::resume();
        drop(stream);
        assert!(
            released(&weak, Duration::from_secs(5)).await,
            "worker kept admission"
        );
        assert!(!state.data_model_in_flight.contains(&key));
    }
}
