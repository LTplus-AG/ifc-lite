// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parsing in a memory-limited child process.
//!
//! A parse's working set is a large, model-dependent multiple of its upload,
//! and parsing used to run inside the serving process, so one model whose
//! peak passed what the box holds took the server down for every client.
//! Every route that parses an upload now hands it to a worker: this same
//! binary, started with [`WORKER_FLAG`], that runs the job under a hard
//! live-heap limit ([`cap_alloc`]) and writes its results back as frames
//! ([`protocol`]). A worker that passes its limit exits with
//! [`cap_alloc::EXIT_MEMORY_LIMIT`] and the request fails with `413`; one the
//! kernel kills, or that crashes, fails with `503`. The server keeps serving.
//!
//! The limit is what the request was charged against the admission budget
//! (see `upload::charge_parse`). The allocator enforces it on the Rust heap;
//! on Linux a watch on the worker's anonymous resident set (`child.rs`)
//! enforces it on everything else the worker maps, within 20 ms. Elsewhere
//! memory outside the heap (stacks, allocator overhead) is not counted.
//!
//! Under `cargo test` there is no worker binary to start, so jobs run on the
//! blocking pool through the same frames ([`Mode::Inline`]), without a limit.
//! The process boundary itself is tested against the built binary in
//! `tests/parse_worker_isolation.rs`.

pub mod cap_alloc;
pub mod child;
pub(crate) mod mesh_codec;
pub(crate) mod protocol;
pub(crate) mod running;
mod exit;
mod pipe;
mod spawn;
#[cfg(all(test, unix))]
pub(crate) use spawn::tests::{stand_in_worker, stream_job};
mod spool;

pub(crate) use protocol::{Job, JobKind, Tag};
pub(crate) use pipe::FrameCredit;
pub(crate) use spawn::{decode_error, run_full, Worker};

use crate::error::ApiError;
use bytes::Bytes;
use protocol::{write_frame, WireError};
use std::io::{self, Write};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

/// Argument that runs the binary as a parse worker.
pub const WORKER_FLAG: &str = "--parse-worker";

/// Environment variable carrying the worker's live-heap limit in bytes.
const LIMIT_ENV: &str = "IFC_PARSE_WORKER_LIMIT_BYTES";

/// What a stream's `limit` is split into ([`stream_limits`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StreamLimits {
    /// The worker's own limit (`0`: none).
    pub worker: u64,
    /// The largest batch frame the server reads (`u64::MAX`: none; at most
    /// the reserve, so an empty reserve refuses every one). The worker cuts
    /// its batches at this or [`mesh_codec::BATCH_FRAME_BYTES`], whichever is
    /// smaller, so only one mesh alone can pass it, and is refused with `413`.
    pub frame: u64,
    /// The most the parquet stream's cache fill may hold, by allocated bytes.
    pub fill: u64,
}

impl StreamLimits {
    /// The bytes the worker cuts a batch frame at.
    pub fn frame_cut(&self) -> usize {
        self.frame.min(mesh_codec::BATCH_FRAME_BYTES as u64) as usize
    }
}

/// Split a stream's `limit` between its worker and a reserve for what the
/// server holds outside it: the cache fill and its copies of the frame in
/// flight (frame, decoded meshes, the JSON or base64 event, the SSE line).
/// Measured on Linux release builds, those copies peak at 7 to 9 times the
/// frame, and the fill is copied once more when it is finished. So the
/// reserve is 30% of the limit (at least 64 MiB, at most half), a frame gets
/// a sixteenth of it (nine copies: about 56%) and the fill a quarter (twice
/// that, a half, once the stream is over). No budget, no limits.
pub(crate) fn stream_limits(limit: u64) -> StreamLimits {
    if limit == 0 {
        return StreamLimits { worker: 0, frame: u64::MAX, fill: u64::MAX };
    }
    let reserve = (limit.saturating_mul(3) / 10).max(64 << 20).min(limit / 2);
    StreamLimits {
        worker: limit - reserve,
        frame: reserve / 16,
        fill: reserve / 4,
    }
}

/// Where a job's frames go, on the worker side.
pub(crate) trait Emit: Sync {
    fn frame(&self, tag: Tag, payload: &[u8]) -> io::Result<()>;
}

/// Frames to a writer, one at a time (a streaming job emits from the geometry
/// thread and the data-model thread), each flushed as it is written.
pub(crate) struct WriteEmit<W>(pub Mutex<W>);

impl<W: Write + Send> Emit for WriteEmit<W> {
    fn frame(&self, tag: Tag, payload: &[u8]) -> io::Result<()> {
        let mut out = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        write_frame(&mut *out, tag, payload)?;
        out.flush()
    }
}

/// Run `job`, ending its frames with an `Error` frame if it fails or panics:
/// what a worker process and [`Mode::Inline`] both do. Returns whether the
/// outcome reached the server: a worker whose error frame could not be
/// written exits non-zero instead.
pub(crate) fn run_reporting(job: &Job, content: Vec<u8>, emit: &dyn Emit, cancel: &Arc<AtomicBool>) -> bool {
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        crate::routes::parse::run_job(job, content, emit, cancel)
    }))
    .unwrap_or_else(|_| Err(ApiError::Internal("the parse panicked".into())));
    match outcome {
        Ok(()) => true,
        Err(error) => {
            let wire = serde_json::to_vec(&WireError::from(&error)).unwrap_or_default();
            emit.frame(Tag::Error, &wire).is_ok()
        }
    }
}

/// One frame, on the parent side.
#[derive(Debug)]
pub(crate) struct Frame {
    pub tag: Tag,
    pub payload: Bytes,
}

/// How jobs run.
#[derive(Debug, Clone)]
pub(crate) enum Mode {
    /// A child process: this binary, at this path.
    Process(std::path::PathBuf),
    /// The blocking pool, for unit tests (no worker binary exists there).
    Inline,
}

impl Mode {
    pub(crate) fn current() -> Self {
        if cfg!(test) {
            return Mode::Inline;
        }
        // On Linux the running binary, even after an upgrade replaced (and
        // unlinked) the file `current_exe` would name.
        if cfg!(target_os = "linux") {
            return Mode::Process("/proc/self/exe".into());
        }
        match std::env::current_exe() {
            Ok(path) => Mode::Process(path),
            // Not reachable on the platforms we ship; refuse rather than parse
            // in-process without a limit.
            Err(e) => panic!("cannot locate this binary to start parse workers: {e}"),
        }
    }
}
