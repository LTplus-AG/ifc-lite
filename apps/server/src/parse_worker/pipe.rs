// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A streaming worker's frames, read off its stdout pipe.

use super::protocol::parse_header;
use super::spawn::{io_error, within};
use super::{Frame, Tag};
use crate::error::ApiError;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, BufReader};
use tokio::sync::{mpsc, OwnedSemaphorePermit, Semaphore};

/// A worker's frames as [`read_frames`] hands them out.
pub(super) type Frames = mpsc::Receiver<Result<(Frame, FrameCredit), ApiError>>;

/// Read the worker's frames off `out` on a task of its own, one at a time:
/// the next is read only once the last one's [`FrameCredit`] has dropped,
/// i.e. once its event has gone out to the client. A slow reader so holds
/// the worker at its pipe instead of piling frames up in the server: what
/// the server holds of its output is one frame plus the 64 KiB read buffer.
/// The output ends only on a frame boundary: a header cut short is a worker
/// that died mid-write. A worker that sends nothing for `silence` while the
/// server waits for it is taken as stalled; time the client spends reading
/// does not count. Nothing is read, nor timed, until the returned credit
/// drops: the caller holds it while it feeds the worker.
pub(super) fn read_frames(
    out: impl AsyncRead + Unpin + Send + 'static,
    limit: u64,
    batch_limit: u64,
    silence: Option<Duration>,
) -> (Frames, FrameCredit) {
    let (tx, rx) = mpsc::channel(1);
    let credit = Arc::new(Semaphore::new(1));
    let fed = FrameCredit(Arc::clone(&credit).try_acquire_owned().ok());
    tokio::spawn(async move {
        let mut out = BufReader::with_capacity(64 << 10, out);
        loop {
            let permit = tokio::select! {
                biased;
                () = tx.closed() => return,
                Ok(permit) = Arc::clone(&credit).acquire_owned() => permit,
            };
            if tx.is_closed() { return; }
            let frame = read_frame(&mut out, limit, batch_limit, silence)
                .await
                .transpose()
                .map(|frame| frame.map(|frame| (frame, FrameCredit(Some(permit)))));
            let Some(frame) = frame else { return };
            let failed = frame.is_err();
            if tx.send(frame).await.is_err() || failed {
                return;
            }
        }
    });
    (rx, fed)
}

/// One frame, or `None` at the end, held to `limit`, a batch frame to
/// `batch_limit` (`u64::MAX`: none). Each read gets `silence`, so a frame that keeps
/// arriving, however slowly, is not taken as stalled.
pub(super) async fn read_frame(
    out: &mut (impl AsyncRead + Unpin),
    limit: u64,
    batch_limit: u64,
    silence: Option<Duration>,
) -> Result<Option<Frame>, ApiError> {
    let mut header = [0u8; 10];
    if within(silence, out.read(&mut header[..1])).await?.map_err(io_error)? == 0 {
        return Ok(None);
    }
    fill(out, &mut header[1..], silence).await?;
    let (tag, len) = parse_header(&header).map_err(io_error)?;
    if tag == Tag::Batch && len > batch_limit {
        // The worker cuts batches below this: only one mesh alone gets here.
        return Err(ApiError::MeshTooLarge {
            frame_mb: len.div_ceil(1 << 20),
            cap_mb: (batch_limit >> 20).max(1),
        });
    }
    let mut payload = vec![0u8; frame_len(len, limit)?];
    fill(out, &mut payload, silence).await?;
    Ok(Some(Frame {
        tag,
        payload: payload.into(),
    }))
}

async fn fill(
    out: &mut (impl AsyncRead + Unpin),
    buf: &mut [u8],
    silence: Option<Duration>,
) -> Result<(), ApiError> {
    let mut filled = 0;
    while filled < buf.len() {
        match within(silence, out.read(&mut buf[filled..])).await?.map_err(io_error)? {
            0 => return Err(io_error(std::io::ErrorKind::UnexpectedEof.into())),
            read => filled += read,
        }
    }
    Ok(())
}

/// Lets the worker's next frame be read once dropped: hold it until the
/// frame's event has been handed to the client. Inert for an inline job.
#[derive(Default)]
pub(crate) struct FrameCredit(
    #[expect(
        dead_code,
        reason = "held, never read: dropping it lets the next frame be read"
    )]
    Option<OwnedSemaphorePermit>,
);

#[cfg(test)]
impl FrameCredit {
    pub(super) fn from_permit(permit: OwnedSemaphorePermit) -> Self {
        Self(Some(permit))
    }
}

/// A frame's declared length, refused past what the worker could have held:
/// a frame is written from the worker's heap, so it is at most its limit.
pub(super) fn frame_len(len: u64, limit: u64) -> Result<usize, ApiError> {
    usize::try_from(len)
        .ok()
        .filter(|_| limit == 0 || len <= limit)
        .ok_or(ApiError::ParseMemoryLimit {
            limit_mb: limit.div_ceil(1024 * 1024),
        })
}

#[cfg(test)]
#[tokio::test]
async fn a_closed_receiver_does_not_consume_a_trailing_frame() {
    use tokio::io::AsyncWriteExt;
    // One byte of capacity makes the second write distinguish closing
    // the pipe from consuming even the first byte of the next header.
    let (mut writer, reader) = tokio::io::duplex(1);
    let (mut frames, fed) = read_frames(reader, 4096, 4096, Some(Duration::from_secs(5)));
    drop(fed);
    let mut first = Vec::new();
    super::protocol::write_frame(&mut first, Tag::Event, b"done").unwrap();
    writer.write_all(&first).await.unwrap();
    let (_, credit) = frames.recv().await.unwrap().unwrap();
    writer.write_all(&first[..1]).await.unwrap();
    drop(frames);
    let result = tokio::time::timeout(Duration::from_secs(2), writer.write_all(&first[1..2]))
        .await.expect("reader did not close");
    drop(credit);
    assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::BrokenPipe);
}
