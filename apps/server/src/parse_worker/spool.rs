// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a full job's output waits until its worker has exited, and how the
//! frames are read back out of it.

use super::protocol::parse_header;
use super::spawn::io_error;
use super::Frame;
use crate::error::ApiError;
use bytes::Bytes;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) fn split_frames(mut written: Bytes) -> Result<Vec<Frame>, ApiError> {
    let mut frames = Vec::new();
    while !written.is_empty() {
        let header: [u8; 10] = written
            .get(..10)
            .and_then(|h| h.try_into().ok())
            .ok_or_else(truncated)?;
        let (tag, len) = parse_header(&header).map_err(io_error)?;
        let end = usize::try_from(len)
            .ok()
            .and_then(|len| len.checked_add(10))
            .filter(|end| *end <= written.len())
            .ok_or_else(truncated)?;
        let frame = written.split_to(end);
        frames.push(Frame {
            tag,
            payload: frame.slice(10..),
        });
    }
    Ok(frames)
}

fn truncated() -> ApiError {
    ApiError::Internal("parse worker output ended inside a frame".into())
}

/// A temporary file for one worker's output, removed when dropped.
pub(super) struct Spool {
    path: std::path::PathBuf,
    pub file: std::fs::File,
}

impl Spool {
    pub(super) fn create(dir: &std::path::Path) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        loop {
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!("ifc-lite-parse-{}-{n}.out", std::process::id()));
            match std::fs::File::options()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => return Ok(Self { path, file }),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
    }

    /// Unix: drop the name now that both processes hold the file, so a server
    /// that dies mid-parse leaves nothing behind. Elsewhere `Drop` removes it.
    pub(super) fn unlink_while_open(&self) {
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.path);
    }

    /// How much the worker wrote.
    pub(super) fn len(&self) -> io::Result<u64> {
        Ok(self.file.metadata()?.len())
    }

    /// Everything the worker wrote. The worker's handle shares this one's
    /// offset, so read from the start.
    pub(super) fn read_back(mut self) -> io::Result<Vec<u8>> {
        use std::io::{Read as _, Seek as _};
        self.file.seek(io::SeekFrom::Start(0))?;
        let mut written = Vec::new();
        self.file.read_to_end(&mut written)?;
        Ok(written)
    }
}

impl Drop for Spool {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
