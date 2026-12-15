// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A streaming worker's frames, read off its stdout pipe.

use super::protocol::parse_header;
use super::spawn::io_error;
use super::Frame;
use crate::error::ApiError;
use tokio::io::{AsyncRead, AsyncReadExt, BufReader};
use tokio::process::ChildStdout;
use tokio::sync::mpsc;

/// Read the worker's frames off `out` on a task of its own, at most two
/// frames ahead of the consumer (one queued, one waiting to be).
/// The output ends only on a frame boundary: a header cut short is a worker
/// that died mid-write.
pub(super) fn read_frames(out: ChildStdout, limit: u64) -> mpsc::Receiver<Result<Frame, ApiError>> {
    let (tx, rx) = mpsc::channel(1);
    tokio::spawn(async move {
        let mut out = BufReader::with_capacity(1 << 20, out);
        loop {
            let frame = read_frame(&mut out, limit).await.transpose();
            let Some(frame) = frame else { return };
            let failed = frame.is_err();
            if tx.send(frame).await.is_err() || failed {
                return;
            }
        }
    });
    rx
}

pub(super) async fn read_frame(
    out: &mut (impl AsyncRead + Unpin),
    limit: u64,
) -> Result<Option<Frame>, ApiError> {
    let mut header = [0u8; 10];
    if out.read(&mut header[..1]).await.map_err(io_error)? == 0 {
        return Ok(None);
    }
    out.read_exact(&mut header[1..]).await.map_err(io_error)?;
    let (tag, len) = parse_header(&header).map_err(io_error)?;
    let mut payload = vec![0u8; frame_len(len, limit)?];
    out.read_exact(&mut payload).await.map_err(io_error)?;
    Ok(Some(Frame {
        tag,
        payload: payload.into(),
    }))
}

/// A frame's declared length, refused past what the worker could have held:
/// a frame is written from the worker's heap, so it is at most its limit.
pub(super) fn frame_len(len: u64, limit: u64) -> Result<usize, ApiError> {
    usize::try_from(len)
        .ok()
        .filter(|_| limit == 0 || len <= limit)
        .ok_or_else(|| ApiError::Internal(format!("parse worker declared a {len} byte frame")))
}
