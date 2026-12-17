// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Connection-level write-idle enforcement.
//!
//! A response-body timer cannot close a stalled connection: once the peer's
//! receive window fills, Hyper stops polling that body. The timeout therefore
//! belongs on the accepted transport. A pending socket write arms the clock;
//! actual write progress clears it. Expiry drops the socket immediately, which
//! makes Hyper drop its current frame and response body, including admission
//! permits and response-specific encoders retained by that body.

mod live;
mod pipeline;
pub(crate) use live::{Connection, LiveConnection};
pub(crate) use pipeline::serialize;

use axum::serve::Listener;
use std::{
    future::Future,
    io::{self, IoSlice},
    net::SocketAddr,
    pin::Pin,
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::{TcpListener, TcpStream},
    time::{sleep_until, Instant, Sleep},
};

pub(crate) struct WriteTimeoutListener {
    inner: TcpListener,
    timeout: Option<Duration>,
}

impl WriteTimeoutListener {
    pub(crate) fn new(inner: TcpListener, timeout: Duration) -> Self {
        Self {
            inner,
            timeout: (!timeout.is_zero()).then_some(timeout),
        }
    }
}

impl Listener for WriteTimeoutListener {
    type Io = WriteTimeoutIo<TcpStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        let (stream, address) = <TcpListener as Listener>::accept(&mut self.inner).await;
        (WriteTimeoutIo::new(stream, self.timeout), address)
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.inner.local_addr()
    }
}

pub(crate) struct WriteTimeoutIo<T> {
    inner: Option<T>,
    live: LiveConnection,
    blocked_since: Option<Instant>,
    timeout: Option<Duration>,
    deadline: Option<Pin<Box<Sleep>>>,
}

impl<T> WriteTimeoutIo<T> {
    fn new(inner: T, timeout: Option<Duration>) -> Self {
        Self {
            inner: Some(inner),
            live: LiveConnection::default(),
            blocked_since: None,
            timeout,
            deadline: None,
        }
    }

    fn disconnected() -> io::Error {
        io::Error::new(io::ErrorKind::NotConnected, "connection already closed")
    }

    // Both limits run from the first stalled write, including while
    // Hyper drains buffered bytes after the worker finishes.
    fn expires_at(&self) -> Option<Instant> {
        let start = self.blocked_since?;
        let timeout = self
            .timeout
            .into_iter()
            .chain(self.live.allowance())
            .min()?;
        start.checked_add(timeout)
    }

    fn poll_stall(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<usize>> {
        self.blocked_since.get_or_insert_with(Instant::now);
        let Some(at) = self.expires_at() else {
            self.deadline = None;
            return Poll::Pending;
        };
        let deadline = self
            .deadline
            .get_or_insert_with(|| Box::pin(sleep_until(at)));
        if deadline.deadline() != at {
            deadline.as_mut().reset(at);
        }
        if deadline.as_mut().poll(cx).is_pending() {
            return Poll::Pending;
        }
        self.expire()
    }

    fn expire(&mut self) -> Poll<io::Result<usize>> {
        self.live.abort();
        self.blocked_since = None;
        self.deadline = None;
        self.inner.take();
        Poll::Ready(Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "socket write exceeded the idle or live stream rate limit",
        )))
    }

    // Expiry wins if the socket and timer become ready on the same poll.
    fn expired(&self) -> bool {
        self.expires_at().is_some_and(|at| at <= Instant::now())
    }

    fn note_progress(&mut self, bytes: usize) {
        let blocked = self
            .blocked_since
            .take()
            .map_or(Duration::ZERO, |t| t.elapsed());
        self.live.progress(blocked, bytes);
        self.deadline = None;
    }
}

impl<T: AsyncRead + Unpin> AsyncRead for WriteTimeoutIo<T> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let Some(inner) = self.inner.as_mut() else {
            return Poll::Ready(Err(Self::disconnected()));
        };
        Pin::new(inner).poll_read(cx, buffer)
    }
}

impl<T: AsyncWrite + Unpin> AsyncWrite for WriteTimeoutIo<T> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        if self.expired() {
            return self.expire();
        }
        let Some(inner) = self.inner.as_mut() else {
            return Poll::Ready(Err(Self::disconnected()));
        };
        match Pin::new(inner).poll_write(cx, buffer) {
            Poll::Ready(Ok(written)) => {
                if written > 0 || buffer.is_empty() {
                    self.note_progress(written);
                }
                Poll::Ready(Ok(written))
            }
            Poll::Ready(Err(error)) => Poll::Ready(Err(error)),
            Poll::Pending => self.poll_stall(cx),
        }
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffers: &[IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        if self.expired() {
            return self.expire();
        }
        let all_empty = buffers.iter().all(|buffer| buffer.is_empty());
        let Some(inner) = self.inner.as_mut() else {
            return Poll::Ready(Err(Self::disconnected()));
        };
        match Pin::new(inner).poll_write_vectored(cx, buffers) {
            Poll::Ready(Ok(written)) => {
                if written > 0 || all_empty {
                    self.note_progress(written);
                }
                Poll::Ready(Ok(written))
            }
            Poll::Ready(Err(error)) => Poll::Ready(Err(error)),
            Poll::Pending => self.poll_stall(cx),
        }
    }

    fn is_write_vectored(&self) -> bool {
        self.inner
            .as_ref()
            .is_some_and(AsyncWrite::is_write_vectored)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if self.expired() {
            return self.expire().map_ok(|_| ());
        }
        let Some(inner) = self.inner.as_mut() else {
            return Poll::Ready(Err(Self::disconnected()));
        };
        match Pin::new(inner).poll_flush(cx) {
            Poll::Ready(result) => {
                if result.is_ok() {
                    self.note_progress(0);
                    self.live.flushed();
                }
                Poll::Ready(result)
            }
            Poll::Pending => self.poll_stall(cx).map_ok(|_| ()),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if self.expired() {
            return self.expire().map_ok(|_| ());
        }
        let Some(inner) = self.inner.as_mut() else {
            return Poll::Ready(Ok(()));
        };
        match Pin::new(inner).poll_shutdown(cx) {
            Poll::Ready(result) => {
                if result.is_ok() {
                    self.note_progress(0);
                    self.live.flushed();
                }
                Poll::Ready(result)
            }
            Poll::Pending => self.poll_stall(cx).map_ok(|_| ()),
        }
    }
}

#[cfg(test)]
#[path = "write_timeout_tests.rs"]
mod tests;

#[cfg(test)]
mod pipeline_tests {
    use super::{LiveConnection, WriteTimeoutIo};
    use axum::extract::ConnectInfo;
    use axum::Extension;
    use std::{io::ErrorKind, sync::Arc, time::Duration};
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};
    use tokio::time::{advance, timeout};

    /// #13752: binding a second worker cannot restore time spent blocked on
    /// the first response. Exercise a trickle before the pipelined request.
    #[tokio::test(start_paused = true)]
    async fn pipelined_binding_preserves_the_first_workers_budget_and_abort_handle() {
        let (socket, mut peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let connection = Some(Extension(ConnectInfo(socket.live.clone())));
        let first = tokio::spawn(std::future::pending::<()>());
        let body = Arc::new(first.abort_handle());
        LiveConnection::bind(connection.clone(), &body);
        socket.write_all(b"a").await.unwrap();
        let write = socket.write_all(b"b");
        tokio::pin!(write);
        assert!(futures::poll!(&mut write).is_pending());
        advance(Duration::from_secs(20)).await;
        assert_eq!(peer.read_u8().await.unwrap(), b'a');
        write.await.unwrap();
        drop(body);

        let next = tokio::spawn(std::future::pending::<()>());
        let next_body = Arc::new(next.abort_handle());
        LiveConnection::bind(connection, &next_body);
        let tail = socket.write_all(b"c");
        tokio::pin!(tail);
        assert!(futures::poll!(&mut tail).is_pending());
        advance(Duration::from_secs(11)).await;
        assert!(matches!(
            futures::poll!(&mut tail),
            std::task::Poll::Ready(Err(e)) if e.kind() == ErrorKind::TimedOut
        ));
        assert!(timeout(Duration::from_secs(1), first)
            .await
            .expect("first worker still running")
            .unwrap_err()
            .is_cancelled());
        assert!(!next.is_finished());
        next.abort();
    }

    /// #13752: a later parse cannot start its upload behind an ordinary
    /// buffered tail, even after an intermediate flush and a partial write.
    #[tokio::test]
    async fn pipelined_upload_waits_for_the_previous_final_flush() {
        use crate::parity_tests::{multipart_body, test_state, FIXTURE};
        use axum::{body::Body, http::Request};
        use std::sync::atomic::{AtomicBool, Ordering};
        use tower::ServiceExt;

        let app = crate::build_router(test_state("pipeline-gate").await);
        let (socket, mut peer) = duplex(1);
        let mut socket = WriteTimeoutIo::new(socket, None);
        let connection = ConnectInfo(socket.live.clone());
        let first = Request::get("/api/v1/health")
            .extension(connection.clone())
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(first).await.unwrap();
        assert!(response.status().is_success());
        socket.write_all(b"a").await.unwrap();
        socket.flush().await.unwrap();
        drop(response);

        let (kind, bytes) = multipart_body(FIXTURE.as_bytes());
        let started = Arc::new(AtomicBool::new(false));
        let seen = started.clone();
        let upload = Body::from_stream(futures::stream::once(async move {
            seen.store(true, Ordering::SeqCst);
            Ok::<_, std::convert::Infallible>(bytes)
        }));
        let request = Request::post("/api/v1/parse/stream")
            .extension(connection)
            .header("content-type", kind)
            .body(upload)
            .unwrap();
        let second = app.oneshot(request);
        tokio::pin!(second);
        let tail = socket.write_all(b"b");
        tokio::pin!(tail);
        assert!(futures::poll!(&mut tail).is_pending());
        assert!(futures::poll!(&mut second).is_pending());
        assert!(
            !started.load(Ordering::SeqCst),
            "upload started before flush"
        );
        assert_eq!(peer.read_u8().await.unwrap(), b'a');
        tail.await.unwrap();
        assert!(futures::poll!(&mut second).is_pending());
        assert!(!started.load(Ordering::SeqCst));
        socket.flush().await.unwrap();
        let response = timeout(Duration::from_secs(10), second)
            .await
            .unwrap()
            .unwrap();
        assert!(response.status().is_success());
        assert!(started.load(Ordering::SeqCst));
    }

    /// #13752: send two requests in one TCP write. The final flush of the
    /// live response must release the next handler on the same connection.
    #[tokio::test]
    async fn hyper_drains_pipelined_live_and_health_responses_in_order() {
        use crate::parity_tests::{multipart_body, test_state, FIXTURE};
        use tokio::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let listener = super::WriteTimeoutListener::new(listener, Duration::ZERO);
        let app = crate::build_router(test_state("pipeline-tcp").await)
            .into_make_service_with_connect_info::<LiveConnection>();
        let server = tokio::spawn(async move { axum::serve(listener, app).await });
        let (kind, body) = multipart_body(FIXTURE.as_bytes());
        let mut requests = format!(
            "POST /api/v1/parse/stream HTTP/1.1\r\nHost: localhost\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n",
            body.len()
        ).into_bytes();
        requests.extend(body);
        requests.extend_from_slice(
            b"GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        );
        let mut client = TcpStream::connect(address).await.unwrap();
        client.write_all(&requests).await.unwrap();
        let mut replies = String::new();
        let result = timeout(Duration::from_secs(15), client.read_to_string(&mut replies)).await;
        server.abort();
        result.expect("pipelined connection stalled").unwrap();
        let (live, health) = replies.rsplit_once("HTTP/1.1 200 OK").unwrap();
        assert!(live.starts_with("HTTP/1.1 200 OK"));
        assert!(live.contains("\"type\":\"complete\""));
        assert!(health.contains("application/json"));
    }
}
