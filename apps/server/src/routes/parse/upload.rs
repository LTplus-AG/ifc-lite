// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reading an upload: admission, the multipart body, and its decompression.
//! Split out of `mod.rs` when #7676 moved the decode off the async runtime
//! and bounded how long a client may take to send the body.

use crate::admission::AdmissionGuard;
use crate::error::ApiError;
use crate::AppState;
use axum::extract::Multipart;
use flate2::read::GzDecoder;
use ifc_lite_core::parser::skip_step_trivia;
use ifc_lite_processing::{IfcZipError, TessellationQuality};
use std::borrow::Cow;
use std::io::Read;
use std::time::Duration;
use tokio::time::Instant;

/// Admit an upload, read it and refuse it unless it is IFC-SPF: the one
/// sequence every upload route runs (#7676).
///
/// Admission comes BEFORE the body is buffered: N concurrent large uploads
/// each buffering the whole file is the outage it exists to prevent. Multipart
/// rarely declares a length, so the reservation is the upload ceiling
/// (`MAX_FILE_SIZE_MB`, clamped to the budget as before), and a body above it
/// is refused. Once the model is known, a miss resizes the charge to its
/// parse's ([`charge_parse`]), which refuses a model the budget cannot parse.
///
/// The guard rides the blocking decode (see [`extract_file_holding`]), so a
/// cancelled handler cannot free the slot while the inflate still runs.
pub(crate) async fn admit_upload(
    state: &AppState,
    multipart: &mut Multipart,
) -> Result<(AdmissionGuard, bytes::Bytes), ApiError> {
    let ceiling_mb = state.config.max_file_size_mb;
    let admission = state
        .admission
        .acquire(ceiling_mb as u64 * 1024 * 1024)
        .await?;
    let (file, admission) = extract_file_holding(multipart, ceiling_mb, admission).await?;
    refuse_non_step(&file)?;
    Ok((admission, file))
}

/// Parse charge factor for `POST /parse/metadata`.
const METADATA_PARSE_MEM_FACTOR: u64 = 4;

/// Charge `admission` for parsing a `model_bytes` model in a worker, and
/// return the charge and the worker's cap (both `0`: the byte gate is off).
///
/// The charge is the model, which the server holds while it hands it over,
/// plus the parse's share; the worker is held to all the budget leaves
/// beside the model (`Admission::parse_limit`; see `crate::parse_worker` for
/// what it counts on each platform).
/// A smaller model gives back the rest of its upload reservation; a larger
/// one waits for the extra like any waiter (`503` on timeout).
pub(crate) async fn charge_parse(
    state: &AppState,
    admission: &mut AdmissionGuard,
    kind: crate::parse_worker::JobKind,
    model_bytes: u64,
) -> Result<crate::admission::ParseLimit, ApiError> {
    let config = &state.config;
    // A metadata scan builds no geometry: its worker peaks at about 1.1-1.4x
    // the model (177 MB and 35 MB models, Linux release). A lower setting
    // still applies.
    let factor = match kind {
        crate::parse_worker::JobKind::Metadata => config.parse_mem_factor.min(METADATA_PARSE_MEM_FACTOR),
        _ => config.parse_mem_factor,
    };
    let limit = state.admission.parse_limit(
        model_bytes,
        factor,
        config.parse_mem_floor_bytes,
    )?;
    if limit.charge > 0 {
        admission.resize_to(model_bytes + limit.charge).await?;
    }
    tracing::debug!(
        model_bytes,
        charge = limit.charge,
        cap = limit.cap,
        "Parse worker charged"
    );
    Ok(limit)
}

/// [`request_cache_key`](super::cache_keys::request_cache_key) on the blocking pool, which is where every upload
/// route computes it: a SHA-256 over up to `MAX_FILE_SIZE_MB` is a second or
/// so of CPU, and on an async worker it stalls every connection multiplexed
/// there, the same defect as the upload decode (#7676, SERVER-10).
///
/// The admission guard moves INTO the task and comes back with the key, as it
/// does for the parse itself: if the handler is cancelled mid-hash, the task
/// still holds a clone of the whole upload, so it must still hold the slot.
pub(crate) async fn request_cache_key_off_runtime(
    data: &bytes::Bytes,
    query: &super::ParseQuery,
    quality: TessellationQuality,
    admission: AdmissionGuard,
) -> Result<(String, AdmissionGuard), ApiError> {
    let (data, query) = (data.clone(), query.clone());
    Ok(tokio::task::spawn_blocking(move || {
        let key = super::cache_keys::request_cache_key(&data, &query, quality);
        tracing::debug!(cache_key = %key, size = data.len(), "Upload hashed");
        (key, admission)
    })
    .await?)
}

/// Longest an upload may go without delivering a byte (#7676, SERVER-29).
const UPLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// How long an upload may run before [`UPLOAD_MIN_BYTES_PER_SEC`] applies, so
/// a slow start (TLS, a congested first second) is not judged on its rate.
const UPLOAD_RATE_GRACE: Duration = Duration::from_secs(15);

/// The slowest average rate an upload may fall to once the grace has passed:
/// 64 kbit/s, below any real uplink and far above a trickle.
const UPLOAD_MIN_BYTES_PER_SEC: u64 = 8 * 1024;

/// When an upload that has delivered `received` bytes since `started` must
/// have delivered its next one: never more than [`UPLOAD_IDLE_TIMEOUT`] from
/// now, and never later than the moment its average rate would fall below
/// [`UPLOAD_MIN_BYTES_PER_SEC`] (counted from the end of the grace).
///
/// Admission is taken before the body is read, so without this a client that
/// trickles one byte a second held a parse slot and its reservation for the
/// whole 300 s request timeout, and `max_concurrent_parses` such clients
/// locked every parse route. An idle timer alone does not catch a trickle,
/// hence the rate floor; the floor alone does not catch a stall after a fast
/// start, hence the idle cap. A chunk already waiting is always taken: the
/// deadline only bounds how long the server WAITS.
fn next_byte_deadline(started: Instant, received: usize) -> Instant {
    let on_schedule = Duration::from_secs_f64(received as f64 / UPLOAD_MIN_BYTES_PER_SEC as f64);
    let rate_floor = started + UPLOAD_RATE_GRACE.max(on_schedule);
    rate_floor.min(Instant::now() + UPLOAD_IDLE_TIMEOUT)
}

/// Await the next piece of the upload, or refuse it with `408`.
async fn next_piece<T>(
    started: Instant,
    received: usize,
    piece: impl std::future::Future<Output = Result<T, axum::extract::multipart::MultipartError>>,
) -> Result<T, ApiError> {
    match tokio::time::timeout_at(next_byte_deadline(started, received), piece).await {
        Ok(piece) => Ok(piece?),
        Err(_) => {
            tracing::warn!(received, elapsed_ms = started.elapsed().as_millis() as u64, "Refusing a stalled or trickled upload");
            Err(ApiError::UploadTimeout(format!(
                "the upload stalled or fell below {} KiB/s ({received} bytes in {}s)",
                UPLOAD_MIN_BYTES_PER_SEC / 1024,
                started.elapsed().as_secs()
            )))
        }
    }
}

/// [`extract_file_holding`] for a test that holds nothing.
#[cfg(test)]
pub(crate) async fn extract_file(
    multipart: &mut Multipart,
    max_file_size_mb: usize,
) -> Result<bytes::Bytes, ApiError> {
    Ok(extract_file_holding(multipart, max_file_size_mb, ()).await?.0)
}

/// Extract file data from multipart request.
/// Automatically decompresses gzip-compressed files and unwraps `.ifcZIP`
/// containers, refusing inputs whose decompressed size would exceed
/// `max_file_size_mb`.
///
/// Reads the `file` field one chunk at a time (rather than buffering the
/// whole field via `Field::bytes()`) so an oversized upload is caught and
/// rejected — with a clean `FileTooLarge` -> 413, logged in
/// `ApiError::into_response` — as soon as the running total crosses
/// `max_file_size_mb`, instead of only after the entire body has been
/// received. This also means the raw framework body limit
/// (`DefaultBodyLimit`, set well above this ceiling in `main.rs`) is a
/// defense-in-depth backstop, not the thing actually enforcing the limit.
/// Each chunk is awaited under [`next_byte_deadline`].
///
/// The decompression runs on the blocking pool (#7676, SERVER-10): up to
/// 500 MB of inflate on an async worker stalls every connection multiplexed
/// on it, `/health` and `/ready` included.
///
/// `held` is something the decode must outlive (the admission guard). It moves
/// INTO the blocking decode and comes back with the file, the same pattern
/// `parse_full` uses: if the handler future is cancelled (the `TimeoutLayer`, a
/// disconnect), the detached inflate keeps running - and keeps `held` - until
/// it actually exits, so a replacement is never admitted on top of it (#7676).
pub(crate) async fn extract_file_holding<H: Send + 'static>(
    multipart: &mut Multipart,
    max_file_size_mb: usize,
    held: H,
) -> Result<(bytes::Bytes, H), ApiError> {
    let max_bytes = max_file_size_mb.saturating_mul(1024 * 1024);
    let started = Instant::now();

    while let Some(mut field) = next_piece(started, 0, multipart.next_field()).await? {
        let field_name = field.name().unwrap_or_default();
        tracing::debug!(field_name = %field_name, "Processing multipart field");

        if field_name == "file" {
            let mut buf = Vec::new();
            while let Some(chunk) = next_piece(started, buf.len(), field.chunk()).await? {
                if buf.len() + chunk.len() > max_bytes {
                    return Err(ApiError::FileTooLarge {
                        max_mb: max_file_size_mb,
                    });
                }
                buf.extend_from_slice(&chunk);
            }
            let bytes = bytes::Bytes::from(buf);
            tracing::debug!(size = bytes.len(), "Extracted file from multipart");
            return tokio::task::spawn_blocking(move || {
                decode_upload(bytes, max_bytes, max_file_size_mb).map(|file| (file, held))
            })
            .await?;
        }
    }

    tracing::warn!("No 'file' field found in multipart request");
    Err(ApiError::MissingFile)
}

/// Refuse an unwrapped `.ifcZIP` model entry that is XML. The container may
/// hold ifcXML, which nothing here reads: parsed as STEP it came back as an
/// empty model with a 200. Only XML is refused, so every other entry parses
/// exactly as the same bytes uploaded unzipped do.
fn refuse_xml_entry(model: &[u8]) -> Result<(), ApiError> {
    let body = model.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(model);
    let start = ifc_lite_core::parser::skip_step_trivia(body, 0);
    if start.is_some_and(|at| body.get(at) == Some(&b'<')) {
        return Err(ApiError::BadRequest(
            "The .ifcZIP model entry is ifcXML, which is not supported. Export the model as IFC-SPF (.ifc).".into(),
        ));
    }
    Ok(())
}

/// Undo the upload's transport compression, if any: a `.ifcZIP` container or
/// a gzip stream, recognised by their magic bytes. Blocking; call it on the
/// blocking pool. A stream that does not decode is the client's error, `400`
/// (#7676, SERVER-35), as a corrupt zip directory already was.
fn decode_upload(bytes: bytes::Bytes, max_bytes: usize, max_file_size_mb: usize) -> Result<bytes::Bytes, ApiError> {
    let original_size = bytes.len();
    // A zip container (.ifcZIP) yields its model entry; anything else comes back borrowed.
    if let Cow::Owned(model) = unwrap_ifczip(&bytes, max_bytes, max_file_size_mb)? {
        refuse_xml_entry(&model)?;
        tracing::info!(
            compressed_size = original_size,
            model_size = model.len(),
            "Unwrapped .ifcZIP container"
        );
        return Ok(bytes::Bytes::from(model));
    }
    // ...or gzip (magic bytes: 1f 8b).
    if !bytes.starts_with(&[0x1f, 0x8b]) {
        // The chunked read loop already enforced max_bytes.
        return Ok(bytes);
    }

    tracing::debug!("Detected gzip compression, decompressing...");
    // Bound the decompressed stream: read at most max_bytes + 1. If the cap
    // is hit, treat as oversized rather than allocating unbounded output for
    // a small compressed input.
    let mut decoder = GzDecoder::new(bytes.as_ref()).take(max_bytes as u64 + 1);
    let mut decompressed = Vec::new();
    decoder
        .read_to_end(&mut decompressed)
        .map_err(|e| ApiError::BadRequest(format!("Failed to decompress gzip: {e}")))?;
    if decompressed.len() > max_bytes {
        return Err(ApiError::FileTooLarge {
            max_mb: max_file_size_mb,
        });
    }
    tracing::info!(
        original_size = original_size,
        decompressed_size = decompressed.len(),
        compression_ratio = format!("{:.1}x", original_size as f64 / decompressed.len() as f64),
        "File decompressed successfully"
    );
    Ok(bytes::Bytes::from(decompressed))
}

/// Unwrap a buildingSMART `.ifcZIP` container (issue #1494) with
/// [`ifc_lite_processing::unwrap_ifczip`], the one home of the zip signature,
/// the single-model rule and the zip-bomb bound, against the same `max_bytes`
/// ceiling the raw/gzip paths use. Bytes that are not a zip come back
/// borrowed. An oversized entry is a `413`, any other refusal a `400`.
fn unwrap_ifczip(
    bytes: &[u8],
    max_bytes: usize,
    max_file_size_mb: usize,
) -> Result<Cow<'_, [u8]>, ApiError> {
    ifc_lite_processing::unwrap_ifczip(bytes, max_bytes as u64).map_err(|e| match e {
        IfcZipError::TooLarge { .. } => ApiError::FileTooLarge { max_mb: max_file_size_mb },
        other => ApiError::BadRequest(other.to_string()),
    })
}

/// How far into a decoded upload [`refuse_non_step`] looks for the signature.
/// It runs on the async worker, so it reads a prefix, never the whole file.
const SIGNATURE_WINDOW: usize = 64 * 1024;

/// Refuse a decoded upload that is not IFC-SPF. Nothing here reads another
/// format: parsed as STEP it is an empty model. The header is judged as the
/// viewer's admission judges it (`classifyStepHeader` in
/// `apps/viewer/src/hooks/ingest/nonModelContent.ts`), since the viewer sends
/// what it admits here.
///
/// Only a window that decides is refused: one cut while the header is still
/// [`StepHeader::Incomplete`] (a long exporter comment) goes on to the parser,
/// as it always did.
fn refuse_non_step(model: &[u8]) -> Result<(), ApiError> {
    let head = &model[..model.len().min(SIGNATURE_WINDOW)];
    let head = head.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(head);
    let accepted = match classify_step_header(head) {
        StepHeader::Step => true,
        StepHeader::Incomplete => model.len() > SIGNATURE_WINDOW,
        StepHeader::Other => false,
    };
    if accepted {
        return Ok(());
    }
    tracing::warn!(size = model.len(), "Refusing an upload that is not IFC-SPF");
    Err(ApiError::BadRequest(
        "The uploaded file is not an IFC-SPF (STEP) file: its first statement is not \
         `ISO-10303-21;`, `ISO 10303-21;` or `ISO10303-21;` (any letter case). \
         ifcXML and other formats are not supported; export the model as .ifc."
            .into(),
    ))
}

/// The spellings the viewer's `STEP_MARKER` admits, matched in any case.
const STEP_IDENTIFIERS: [&[u8]; 3] = [b"ISO-10303-21", b"ISO 10303-21", b"ISO10303-21"];

enum StepHeader {
    Step,
    /// The bytes end before they decide: inside a comment, part way through
    /// the identifier, or before the `;` that ends it.
    Incomplete,
    Other,
}

/// After STEP trivia, an identifier, trivia and `;`.
fn classify_step_header(head: &[u8]) -> StepHeader {
    let Some(at) = skip_step_trivia(head, 0) else { return StepHeader::Incomplete };
    let lead = &head[at..];
    let Some(id) = STEP_IDENTIFIERS.iter().find(|id| starts_with_ignoring_case(lead, id)) else {
        let partial = lead == b"/" || STEP_IDENTIFIERS.iter().any(|id| starts_with_ignoring_case(id, lead));
        return if partial { StepHeader::Incomplete } else { StepHeader::Other };
    };
    let Some(at) = skip_step_trivia(lead, id.len()) else { return StepHeader::Incomplete };
    match &lead[at..] {
        [] | [b'/'] => StepHeader::Incomplete,
        [b';', ..] => StepHeader::Step,
        _ => StepHeader::Other,
    }
}

fn starts_with_ignoring_case(bytes: &[u8], prefix: &[u8]) -> bool {
    bytes.get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

#[cfg(test)]
#[path = "extract_file_tests.rs"]
mod extract_file_tests;

#[cfg(test)]
#[path = "ifczip_tests.rs"]
mod ifczip_tests;

#[cfg(test)]
#[path = "upload_7676_tests.rs"]
mod upload_7676_tests;
