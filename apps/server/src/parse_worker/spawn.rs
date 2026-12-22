// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The parent side: start a worker, feed it, read its frames, and turn the way
//! it ended into the request's answer.

use super::pipe::{read_frames, FrameCredit, Frames};
use super::protocol::{input_head, Job, WireError};
use super::{run_reporting, Emit, Frame, Mode, Tag, WriteEmit, LIMIT_ENV, WORKER_FLAG};
use crate::admission::AdmissionGuard;
use crate::routes::parse::cancellation::CancelBlockingParseOnDrop;
use crate::error::ApiError;
use bytes::Bytes;
use std::io;
use std::future::Future;
use std::process::Stdio;
use std::time::Duration;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use super::exit::exit_error;
use super::running::WorkerChild;
use super::spool::{split_frames, Spool};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

/// A running worker. Holds `H` (the request's admission) until the worker has
/// actually exited: dropped early (the client left, the request timed out),
/// it kills the worker and hands `H` to a task that waits for the exit, so the
/// memory is free before the slot is.
pub(crate) struct Worker<H: Send + 'static> {
    /// Read by a task of its own (a pipe) or the inline job, so a wait for
    /// the next frame can be dropped without losing one half read. `None`
    /// for full jobs in a process: they write to a spool file.
    frames: Option<Frames>,
    input: Option<Input>,
    run: Option<Run>,
    limit: u64,
    /// Longest the worker may go without a frame (or, done, without exiting)
    /// before it is taken as stalled and killed.
    silence: Option<Duration>,
    /// The server ended the worker's input, so its abandoned exit is clean.
    stopped: bool,
    held: Option<H>,
}

enum Input {
    /// Only held: dropping it ends the worker's stdin.
    Pipe(#[expect(dead_code, reason = "held open, never read")] ChildStdin),
    Flag(Arc<AtomicBool>),
}

enum Run {
    Process(WorkerChild),
    Inline(JoinHandle<()>),
}

impl<H: Send + 'static> Worker<H> {
    /// Start `job` on `content`, its frames on a pipe (streaming jobs). A
    /// worker that sends nothing for `silence` is killed as stalled.
    pub(crate) async fn start(
        mode: &Mode,
        job: Job,
        content: Bytes,
        limit: u64,
        silence: Option<Duration>,
        held: H,
    ) -> Result<Self, ApiError> {
        match mode {
            Mode::Inline => Ok(Self::inline(job, content, limit, silence, held)),
            Mode::Process(path) => {
                // The worker gets the limit less the server's reserve; its
                // exit still reports the parse's limit.
                let limits = super::stream_limits(limit);
                let mut child = spawn(path, limits.worker, Stdio::piped())?;
                let stdout = child.stdout.take().expect("piped stdout");
                let (frames, fed) = read_frames(stdout, limits.worker, limits.frame, silence);
                let mut worker = Self {
                    frames: Some(frames),
                    input: None,
                    run: Some(Run::Process(child)),
                    limit,
                    silence,
                    stopped: false,
                    held: Some(held),
                };
                // Dropped or failed here, the worker is killed and reaped
                // before `held` is released (`Drop`).
                worker.feed(&job, content).await?;
                drop(fed);
                Ok(worker)
            }
        }
    }

    fn inline(job: Job, content: Bytes, limit: u64, silence: Option<Duration>, held: H) -> Self {
        let (tx, rx) = mpsc::channel(8);
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&cancel);
        let handle = tokio::task::spawn_blocking(move || {
            run_reporting(&job, content.to_vec(), &ChannelEmit(tx), &flag);
        });
        Self {
            frames: Some(rx),
            input: Some(Input::Flag(cancel)),
            run: Some(Run::Inline(handle)),
            limit,
            silence,
            stopped: false,
            held: Some(held),
        }
    }

    /// Write the job and the model to the worker, keeping its stdin open.
    /// A worker that dies while reading is reported by [`Self::finish`]; one
    /// that stops reading for `silence` is taken as stalled.
    async fn feed(&mut self, job: &Job, content: Bytes) -> Result<(), ApiError> {
        let Some(Run::Process(child)) = self.run.as_mut() else {
            return Ok(());
        };
        let Some(mut stdin) = child.stdin.take() else {
            return Ok(());
        };
        let Ok(head) = input_head(job, content.len()) else {
            return Ok(());
        };
        let written = within(self.silence, async {
            if stdin.write_all(&head).await.is_ok() && stdin.write_all(&content).await.is_ok() {
                let _ = stdin.flush().await;
            }
        })
        .await;
        self.input = Some(Input::Pipe(stdin));
        written
    }

    /// The next frame, or `None` once the worker has written its last, with
    /// the credit that lets the one after it be read: hold it until the
    /// frame's event has reached the client. Cancel-safe: a frame not yet
    /// received is still there next call.
    pub(crate) async fn next_frame(&mut self) -> Result<Option<(Frame, FrameCredit)>, ApiError> {
        let Some(rx) = self.frames.as_mut() else {
            return Ok(None);
        };
        // A worker's silence is timed where its pipe is read, so a client
        // slow to take a frame never counts against it.
        let silence = match self.run {
            Some(Run::Process(_)) => None,
            _ => self.silence,
        };
        within(silence, rx.recv()).await?.transpose()
    }

    /// Ask a streaming job to stop: its stdin ends.
    pub(crate) fn close_input(&mut self) {
        if let Some(Input::Flag(flag)) = &self.input {
            flag.store(true, Ordering::Relaxed);
        }
        self.stopped = true;
        self.input = None;
    }

    /// Wait for the worker to exit, and answer how it ended.
    ///
    /// The run stays in `self` while it is awaited, so a caller dropped
    /// mid-wait still kills the worker and holds `H` until it is gone.
    ///
    /// A process keeps its stdin until it has exited: the end of its input
    /// is how a worker learns that its server is gone.
    pub(crate) async fn finish(&mut self) -> Result<(), ApiError> {
        let (limit, silence, stopped) = (self.limit, self.silence, self.stopped);
        let ended = match self.run.as_mut() {
            Some(Run::Process(child)) => match within(silence, child.wait()).await {
                Ok(Ok(status)) => exit_error(status, limit, stopped).map_or(Ok(()), Err),
                Ok(Err(e)) => Err(io_error(e)),
                Err(stalled) => {
                    kill_and_reap(child).await;
                    Err(stalled)
                }
            },
            Some(Run::Inline(handle)) => handle.await.map_err(ApiError::from),
            None => Ok(()),
        };
        self.close_input();
        self.run = None;
        ended
    }

    /// End a worker whose output could not be read. Its output is cut short
    /// most often because it died, and then its exit says why (the memory
    /// limit, a kill); one still running after a moment is killed. Returns
    /// the exit's error, `None` when it says nothing more than the read did.
    pub(crate) async fn stop(&mut self) -> Option<ApiError> {
        self.close_input();
        let limit = self.limit;
        // A blocking task cannot be aborted: it stays in `self`, stopped by
        // the cancel flag, so `Drop` holds `H` until it has ended.
        let Some(Run::Process(child)) = self.run.as_mut() else {
            return None;
        };
        let exited = tokio::time::timeout(std::time::Duration::from_secs(1), child.wait()).await;
        let ended = match exited {
            Ok(Ok(status)) => exit_error(status, limit, true),
            _ => {
                kill_and_reap(child).await;
                None
            }
        };
        self.run = None;
        ended
    }

    /// What the worker held, once it has exited.
    pub(crate) fn into_held(mut self) -> H {
        self.held.take().expect("held until the worker is dropped")
    }
}

impl<H: Send + 'static> Drop for Worker<H> {
    fn drop(&mut self) {
        self.close_input();
        let (Some(run), held) = (self.run.take(), self.held.take()) else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        runtime.spawn(async move {
            match run {
                Run::Process(mut child) => kill_and_reap(&mut child).await,
                Run::Inline(handle) => {
                    let _ = handle.await;
                }
            }
            drop(held);
        });
    }
}

/// Run a job that answers with blobs, and return them with the admission.
///
/// The worker writes to a spool file rather than a pipe, read only once it
/// has exited: a result read while the worker still held it would sit in
/// both processes at once, twice what the request was charged. Afterwards the
/// reservation is cut to the result's size, which is what stays resident.
///
/// The spool goes under `spool_dir` (the cache directory: writable, and on
/// disk where `/tmp` may be RAM).
pub(crate) async fn run_full(
    mode: &Mode,
    spool_dir: &std::path::Path,
    job: Job,
    content: Bytes,
    admission: AdmissionGuard,
    limit: u64,
) -> Result<(Vec<Bytes>, AdmissionGuard), ApiError> {
    let (written, mut admission) = match mode {
        // The blocking task owns the admission, so a dropped request keeps
        // its slot until the job is done, as a killed worker's does. Dropped,
        // the guard stops the job the way killing a worker would (#13611).
        Mode::Inline => {
            let mut cancel_on_drop = CancelBlockingParseOnDrop::new();
            let cancel = cancel_on_drop.token();
            let done = tokio::task::spawn_blocking(move || {
                let emit = WriteEmit(std::sync::Mutex::new(Vec::new()));
                run_reporting(&job, content.to_vec(), &emit, &cancel);
                let written = emit.0.into_inner().unwrap_or_else(|p| p.into_inner());
                (written, admission)
            })
            .await?;
            cancel_on_drop.disarm();
            done
        }
        Mode::Process(path) => {
            let spool = Spool::create(spool_dir).map_err(io_error)?;
            let child = spawn(path, limit, Stdio::from(spool.file.try_clone().map_err(io_error)?))?;
            spool.unlink_while_open();
            let mut worker = Worker {
                frames: None,
                input: None,
                run: Some(Run::Process(child)),
                limit,
                // Bounded by the request's own timeout.
                silence: None,
                stopped: false,
                held: Some(admission),
            };
            worker.feed(&job, content).await?;
            worker.finish().await?;
            // Charged for what is read in before it is: the output can be
            // larger than the limit (blobs are freed as they are written).
            // The read rides the admission, so a request dropped meanwhile
            // keeps its slot until the result is no longer being read in.
            let mut admission = worker.into_held();
            // Refused above the budget; to grow it releases first, so two
            // finished parses never wait on each other (see `resize_to`).
            admission.resize_to(spool.len().map_err(io_error)?).await?;
            let (written, admission) =
                tokio::task::spawn_blocking(move || (spool.read_back(), admission)).await?;
            (written.map_err(io_error)?, admission)
        }
    };
    admission.shrink_to(written.len() as u64);
    Ok((blobs(split_frames(Bytes::from(written))?)?, admission))
}

/// Kill a worker and wait for it, so it leaves the RSS registry only once
/// its memory is free.
async fn kill_and_reap(child: &mut WorkerChild) {
    let _ = child.start_kill();
    let _ = child.wait().await;
}

/// `wait`, given at most `silence`; past it the worker is taken as stalled.
pub(super) async fn within<T>(silence: Option<Duration>, wait: impl Future<Output = T>) -> Result<T, ApiError> {
    let Some(silence) = silence else {
        return Ok(wait.await);
    };
    tokio::time::timeout(silence, wait).await.map_err(|_| {
        ApiError::ParseWorkerDied(format!("stalled: nothing for {silence:?}"))
    })
}

fn blobs(frames: Vec<Frame>) -> Result<Vec<Bytes>, ApiError> {
    let mut out = Vec::new();
    for frame in frames {
        match frame.tag {
            Tag::Blob => out.push(frame.payload),
            Tag::Error => return Err(decode_error(&frame.payload)),
            other => {
                return Err(ApiError::Internal(format!(
                    "parse worker sent an unexpected {other:?} frame"
                )))
            }
        }
    }
    Ok(out)
}

pub(crate) fn decode_error(payload: &[u8]) -> ApiError {
    serde_json::from_slice::<WireError>(payload)
        .map(ApiError::from)
        .unwrap_or_else(|e| {
            ApiError::Internal(format!("parse worker sent an unreadable error: {e}"))
        })
}

fn spawn(path: &std::path::Path, limit: u64, stdout: Stdio) -> Result<WorkerChild, ApiError> {
    worker_command(path, limit)
        .stdin(Stdio::piped())
        .stdout(stdout)
        .stderr(Stdio::inherit())
        // Also when no runtime is left to run `Worker`'s reaper.
        .kill_on_drop(true)
        .spawn()
        .map(WorkerChild::new)
        .map_err(|e| ApiError::Internal(format!("could not start a parse worker: {e}")))
}

/// The worker's command: its limit, and under one, mimalloc's purge delay at
/// 0 (read when its allocator starts) unless the operator set one.
pub(super) fn worker_command(path: &std::path::Path, limit: u64) -> Command {
    let mut command = Command::new(path);
    command.arg(WORKER_FLAG).env(LIMIT_ENV, limit.to_string());
    if limit > 0 && std::env::var_os(super::cap_alloc::PURGE_DELAY_ENV).is_none() {
        command.env(super::cap_alloc::PURGE_DELAY_ENV, "0");
    }
    command
}

pub(super) fn io_error(e: io::Error) -> ApiError {
    ApiError::Internal(format!("parse worker I/O: {e}"))
}

struct ChannelEmit(mpsc::Sender<Result<(Frame, FrameCredit), ApiError>>);

impl Emit for ChannelEmit {
    fn frame(&self, tag: Tag, payload: &[u8]) -> io::Result<()> {
        self.0
            .blocking_send(Ok((
                Frame {
                    tag,
                    payload: Bytes::copy_from_slice(payload),
                },
                FrameCredit::default(),
            )))
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "parse worker reader went away"))
    }
}

#[cfg(test)]
#[path = "spawn_tests.rs"]
pub(super) mod tests;
