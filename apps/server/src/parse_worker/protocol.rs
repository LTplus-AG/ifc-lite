// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The worker's wire: what the parent sends on stdin, and the frames the
//! worker answers with on stdout.
//!
//! Input: `u64` length + JSON [`Job`], then `u64` length + the model bytes.
//! Stdin then stays open; its end-of-file asks a streaming job to stop early.
//!
//! Output: a sequence of frames, each `MAGIC, tag, u64 length, payload`
//! (little-endian). The magic byte makes a stray write to stdout a clear
//! protocol error instead of a silently misread frame.

use crate::error::ApiError;
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

const MAGIC: u8 = 0xA7;

/// What a worker is asked to do. `query` is the request's raw query string,
/// parsed by the worker exactly as the route parsed it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Job {
    pub kind: JobKind,
    pub query: String,
    pub cache_key: String,
    pub worker_threads: usize,
    pub initial_batch_size: usize,
    pub max_batch_size: usize,
    /// The bytes the worker cuts a batch frame at (`stream_limits`).
    pub frame_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum JobKind {
    /// `POST /api/v1/parse`.
    Json,
    /// `POST /api/v1/parse/parquet`.
    Parquet,
    /// `POST /api/v1/parse/parquet/optimized`.
    Optimized,
    /// `POST /api/v1/parse/metadata`.
    Metadata,
    /// `POST /api/v1/parse/stream`: geometry events only.
    Stream,
    /// `POST /api/v1/parse/parquet-stream`: geometry events, plus the data
    /// model for the cache.
    StreamWithDataModel,
}

/// Frame tags.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Tag {
    /// One output of a finished job (see `jobs.rs` for each job's order).
    Blob = 1,
    /// A non-batch stream event, CBOR (`to_cbor`).
    Event = 2,
    /// A batch of meshes, `mesh_codec`.
    Batch = 3,
    /// The serialized data model of a streaming job.
    DataModel = 4,
    /// The data model was refused (#7675); payload is the reason.
    DataModelRefused = 5,
    /// The job failed; payload is a [`WireError`].
    Error = 6,
}

impl Tag {
    fn from_u8(byte: u8) -> Option<Self> {
        [
            Tag::Blob,
            Tag::Event,
            Tag::Batch,
            Tag::DataModel,
            Tag::DataModelRefused,
            Tag::Error,
        ]
        .into_iter()
        .find(|tag| *tag as u8 == byte)
    }
}

/// A typed value as it crosses to the parent (stream events, the rare nested
/// mesh fields). CBOR rather than JSON: a non-finite float survives.
pub(crate) fn to_cbor(value: &impl Serialize) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    ciborium::into_writer(value, &mut out).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    Ok(out)
}

/// Read what [`to_cbor`] wrote.
pub(crate) fn from_cbor<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    ciborium::from_reader(bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))
}

pub(crate) fn write_frame(out: &mut impl Write, tag: Tag, payload: &[u8]) -> io::Result<()> {
    out.write_all(&[MAGIC, tag as u8])?;
    out.write_all(&(payload.len() as u64).to_le_bytes())?;
    out.write_all(payload)
}

/// Read one frame header: its tag and payload length.
pub(crate) fn parse_header(header: &[u8; 10]) -> io::Result<(Tag, u64)> {
    let tag = (header[0] == MAGIC)
        .then(|| Tag::from_u8(header[1]))
        .flatten();
    let tag = tag.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "parse worker wrote a malformed frame",
        )
    })?;
    Ok((
        tag,
        u64::from_le_bytes(header[2..10].try_into().expect("8 bytes")),
    ))
}

/// The worker's input up to its content: the job, then the content's length.
/// The content follows as is; [`read_input`] reads both back.
pub(crate) fn input_head(job: &Job, content_len: usize) -> io::Result<Vec<u8>> {
    let job = serde_json::to_vec(job)?;
    let mut head = Vec::with_capacity(job.len() + 16);
    head.extend_from_slice(&(job.len() as u64).to_le_bytes());
    head.extend_from_slice(&job);
    head.extend_from_slice(&(content_len as u64).to_le_bytes());
    Ok(head)
}

pub(crate) fn read_input(input: &mut impl Read) -> io::Result<(Job, Vec<u8>)> {
    let job = read_sized(input)?;
    let job = serde_json::from_slice(&job)?;
    Ok((job, read_sized(input)?))
}

fn read_sized(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut len = [0u8; 8];
    input.read_exact(&mut len)?;
    let mut buf = vec![0u8; u64::from_le_bytes(len) as usize];
    input.read_exact(&mut buf)?;
    Ok(buf)
}

/// An [`ApiError`] as it crosses the process boundary: the variants a job can
/// produce keep their status, anything else is internal.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct WireError {
    kind: String,
    message: String,
}

impl From<&ApiError> for WireError {
    fn from(error: &ApiError) -> Self {
        let (kind, message) = match error {
            ApiError::BadRequest(m) => ("bad_request", m.clone()),
            ApiError::Processing(m) => ("processing", m.clone()),
            ApiError::Parquet(m) => ("parquet", m.clone()),
            // The parent wraps it in `Internal` again, which adds the prefix.
            ApiError::Internal(m) => ("internal", m.clone()),
            other => ("internal", other.to_string()),
        };
        Self {
            kind: kind.into(),
            message,
        }
    }
}

impl From<WireError> for ApiError {
    fn from(error: WireError) -> Self {
        match error.kind.as_str() {
            "bad_request" => ApiError::BadRequest(error.message),
            "processing" => ApiError::Processing(error.message),
            "parquet" => ApiError::Parquet(error.message),
            _ => ApiError::Internal(error.message),
        }
    }
}
