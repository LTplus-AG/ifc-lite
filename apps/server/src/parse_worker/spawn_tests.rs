// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The parent side of the worker wire: frames read back from a spool, how a
//! worker's exit becomes the request's answer, and the mesh batch codec. The
//! process boundary itself is tested in `tests/parse_worker_isolation.rs`.

use super::*;
use crate::parse_worker::mesh_codec::{decode_batch, encode_batch};
use crate::parse_worker::pipe::{frame_len, read_frame};
use crate::parse_worker::protocol::{write_frame, JobKind, WireError};

const MIB: u64 = 1024 * 1024;

#[test]
fn spooled_frames_read_back_in_order_and_a_cut_frame_is_an_error() {
    let mut written = Vec::new();
    write_frame(&mut written, Tag::Blob, b"body").unwrap();
    write_frame(&mut written, Tag::Blob, b"").unwrap();
    write_frame(&mut written, Tag::Event, b"{}").unwrap();
    let frames = split_frames(Bytes::from(written.clone())).unwrap();
    let read: Vec<_> = frames.iter().map(|f| (f.tag, f.payload.to_vec())).collect();
    assert_eq!(
        read,
        vec![
            (Tag::Blob, b"body".to_vec()),
            (Tag::Blob, Vec::new()),
            (Tag::Event, b"{}".to_vec())
        ]
    );

    written.truncate(written.len() - 1);
    assert!(
        split_frames(Bytes::from(written)).is_err(),
        "a worker that died mid-frame"
    );
    assert!(
        split_frames(Bytes::from_static(b"not a frame at all")).is_err(),
        "a stray write to stdout"
    );
}

#[test]
fn a_job_error_crosses_with_its_status() {
    let mut written = Vec::new();
    let wire = serde_json::to_vec(&WireError::from(&ApiError::BadRequest("no".into()))).unwrap();
    write_frame(&mut written, Tag::Error, &wire).unwrap();
    let error = blobs(split_frames(Bytes::from(written)).unwrap()).unwrap_err();
    assert!(
        matches!(error, ApiError::BadRequest(ref m) if m == "no"),
        "{error:?}"
    );
}

/// #13710 review: worker output must not drive unchecked allocation.
#[tokio::test]
async fn a_frame_is_refused_past_the_limit_and_a_cut_header_is_not_the_end() {
    assert_eq!(frame_len(MIB, MIB).unwrap(), MIB as usize);
    assert_eq!(frame_len(u64::MAX >> 1, 0).ok(), usize::try_from(u64::MAX >> 1).ok());
    assert!(
        matches!(frame_len(MIB + 1, MIB), Err(ApiError::ParseMemoryLimit { limit_mb: 1 })),
        "a frame larger than the worker's heap"
    );

    let mut written = Vec::new();
    write_frame(&mut written, Tag::Event, b"{}").unwrap();
    let frame = read_frame(&mut written.as_slice(), MIB, u64::MAX, None).await.unwrap().unwrap();
    assert_eq!((frame.tag, &frame.payload[..]), (Tag::Event, &b"{}"[..]));
    assert!(read_frame(&mut &[][..], MIB, u64::MAX, None).await.unwrap().is_none(), "the end");
    assert!(
        read_frame(&mut &written[..4], MIB, u64::MAX, None).await.is_err(),
        "a worker that died mid-header"
    );
    write_frame(&mut written, Tag::Blob, &[0; 64]).unwrap();
    assert!(
        read_frame(&mut &written[written.len() - 74..], 32, u64::MAX, None).await.is_err(),
        "a frame past the limit is refused before it is read"
    );
}

/// #13710 round 10 (Astra), round 11 (Opus, Astra): a stream's limit keeps
/// a reserve for what the server holds outside the worker, sized from the
/// measured copies of a frame. A batch frame past the frame share (one mesh
/// too large to cut) is refused with `413`, naming the mesh and the frame
/// cap, before it is read; any other frame is held to the worker's limit.
#[tokio::test]
async fn a_batch_frame_past_the_server_reserve_is_refused() {
    use crate::parse_worker::{stream_limits, StreamLimits};
    let none = StreamLimits { worker: 0, frame: u64::MAX, fill: u64::MAX };
    assert_eq!(stream_limits(0), none, "no budget, no limits");
    let gib = 1u64 << 30;
    let reserve = gib * 3 / 10;
    let at_gib = StreamLimits { worker: gib - reserve, frame: reserve / 16, fill: reserve / 4 };
    assert_eq!(stream_limits(gib), at_gib, "30% of the limit");
    let at_least = StreamLimits { worker: 136 * MIB, frame: 4 * MIB, fill: 16 * MIB };
    assert_eq!(stream_limits(200 * MIB), at_least, "at least 64 MiB");
    let at_most = StreamLimits { worker: 50 * MIB, frame: 50 * MIB / 16, fill: 50 * MIB / 4 };
    assert_eq!(stream_limits(100 * MIB), at_most, "at most half the limit");
    let budget = 716 * MIB;
    assert_eq!(stream_limits(budget).worker, budget - budget * 3 / 10, "multiplied before divided");
    let empty = stream_limits(1);
    assert_eq!((empty.frame, empty.frame_cut()), (0, 0), "an empty reserve refuses every batch frame");
    assert_eq!(none.frame_cut(), crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES);
    let mut frames = Vec::new();
    write_frame(&mut frames, Tag::Batch, &vec![0; 3 * MIB as usize]).unwrap();
    write_frame(&mut frames, Tag::Event, &[0; 64]).unwrap();
    let mut out = frames.as_slice();
    let refused = read_frame(&mut out, 4 * MIB, 2 * MIB, None).await;
    assert!(matches!(refused, Err(ApiError::MeshTooLarge { frame_mb: 3, cap_mb: 2 })), "{refused:?}");
    let message = refused.unwrap_err().to_string();
    assert!(message.contains("One mesh") && message.contains("2 MB stream frame"), "{message}");
    let mut event = &frames[frames.len() - 74..];
    assert!(read_frame(&mut event, MIB, 32, None).await.unwrap().is_some(), "an event is held to the limit");
}

/// #13710 review: a stalled worker must not outlive its request.
#[tokio::test]
async fn a_silent_worker_is_taken_as_stalled() {
    let silence = Some(std::time::Duration::from_millis(10));
    let stalled = within(silence, std::future::pending::<()>()).await;
    assert!(matches!(stalled, Err(ApiError::ParseWorkerDied(ref m)) if m.contains("stalled")), "{stalled:?}");
    assert_eq!(within(None, async { 7 }).await.unwrap(), 7);
}

/// Every field a server transport reads survives the batch codec, the ones
/// serde skips included.
#[test]
fn a_mesh_batch_round_trips_every_field() {
    let mut mesh = ifc_lite_processing::MeshData::new(
        7,
        "IfcWall".into(),
        vec![0.0, 1.5, -2.25],
        vec![0.0, 0.0, 1.0],
        vec![0, 1, 2],
        [0.1, 0.2, 0.3, 1.0],
    );
    mesh.global_id = Some("0abc".into());
    mesh.name = Some("W".into());
    mesh.presentation_layer = Some("A-WALL".into());
    mesh.material_name = Some("Concrete".into());
    mesh.geometry_item_id = Some(42);
    mesh.material_id = Some(43);
    mesh.properties = Some([("k".to_string(), "v".to_string())].into());
    mesh.uvs = Some(vec![0.5, 0.5]);
    mesh.geometry_class = 2;
    mesh.origin = [1.0, 2.0, 3.0];
    mesh.instance = Some(ifc_lite_geometry::InstanceMeta {
        transform: [2.0; 16],
        local_transform: Some([3.0; 16]),
        canonical_transform: None,
        rep_identity: u128::MAX - 5,
        instanceable: true,
    });
    mesh.local_bounds = Some([0.0, 1.0, 2.0, 3.0, 4.0, 5.0]);
    mesh.local_to_world = Some([4.0; 16]);
    let finish = ifc_lite_processing::style::SpecularMaterial {
        metallic: Some(0.0),
        roughness: None,
    };
    let encoded = encode_batch(3, Some(&[9.0; 16]), std::slice::from_ref(&mesh), &[Some(finish)]);
    let sent = vec![crate::types::MeshData::with_finish(mesh, Some(finish))];

    let (batch, basis, got) = decode_batch(&encoded).unwrap();
    assert_eq!((batch, basis), (3, Some([9.0; 16])));
    assert_eq!(
        serde_json::to_value(&got).unwrap(),
        serde_json::to_value(&sent).unwrap()
    );
    let (a, b) = (&got[0].mesh, &sent[0].mesh);
    let instance = |m: &ifc_lite_processing::MeshData| {
        m.instance.as_ref().map(|i| {
            (
                i.transform,
                i.local_transform,
                i.canonical_transform,
                i.rep_identity,
                i.instanceable,
            )
        })
    };
    assert_eq!(instance(a), instance(b));
    assert_eq!(
        (a.local_bounds, a.local_to_world),
        (b.local_bounds, b.local_to_world)
    );
    assert_eq!((got[0].metallic, got[0].roughness), (Some(0.0), None));

    assert!(
        decode_batch(&encoded[..40]).is_err(),
        "a cut batch"
    );
}

/// A job that fails comes back as its error, with the admission.
#[tokio::test]
async fn an_inline_job_error_is_the_request_error() {
    let job = Job {
        kind: JobKind::Json,
        query: "tessellation_quality=bogus".into(),
        cache_key: String::new(),
        worker_threads: 1,
        initial_batch_size: 1,
        max_batch_size: 1,
        frame_bytes: crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES,
    };
    let admission = std::sync::Arc::new(crate::admission::Admission::new(
        crate::admission::AdmissionCfg {
            max_concurrent_parses: 1,
            mem_budget_bytes: 0,
            queue_depth: 0,
            queue_timeout: std::time::Duration::from_millis(10),
            shed_pct: 0,
        },
    ));
    let guard = admission.acquire(1).await.unwrap();
    let error = run_full(
        &Mode::Inline,
        &std::env::temp_dir(),
        job,
        Bytes::from_static(b"ISO-10303-21;"),
        guard,
        0,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(error, ApiError::BadRequest(ref m) if m.contains("bogus")),
        "{error:?}"
    );
}

/// An event crosses with a non-finite float intact: JSON would write `null`,
/// which reads back as an error instead of the `Complete` the parse produced.
#[test]
fn a_non_finite_float_crosses_in_an_event() {
    use crate::parse_worker::protocol::{from_cbor, to_cbor};
    use crate::types::StreamEvent;
    let event = StreamEvent::Complete {
        stats: Default::default(),
        metadata: Default::default(),
        mesh_coordinate_space: None,
        site_transform: Some(vec![f64::NAN, f64::INFINITY, 1.5]),
        building_transform: None,
        symbolic_data: Default::default(),
    };
    let StreamEvent::Complete { site_transform, .. } = from_cbor(&to_cbor(&event).unwrap()).unwrap() else {
        panic!("not a Complete event");
    };
    let site = site_transform.expect("site transform");
    assert!(site[0].is_nan() && site[1] == f64::INFINITY && site[2] == 1.5, "{site:?}");
}

/// An executable shell script at a path named for `name`, run as a worker
/// only under the worker flag (a run without it exits at once). Probed
/// before use: an exec while a concurrently forked child still holds the
/// write fd fails with "Text file busy" on Linux.
#[cfg(unix)]
pub(crate) fn stand_in(name: &str, body: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt as _;
    let path = std::env::temp_dir().join(format!("ifc-lite-stand-in-{}-{name}", std::process::id()));
    let script = format!("#!/bin/sh\n[ \"$1\" = \"--parse-worker\" ] || exit 0\n{body}\n");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    for _ in 0..100 {
        match std::process::Command::new(&path).status() {
            Ok(_) => return path,
            Err(e) if e.raw_os_error() == Some(libc::ETXTBSY) => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => panic!("stand-in worker: {e}"),
        }
    }
    panic!("stand-in worker stayed busy");
}

/// One framed batch larger than a pipe, written under a temp dir named for
/// `name`, beside the path a stand-in may note its progress at.
#[cfg(unix)]
fn big_batch_frame(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("ifc-lite-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (frame, progress) = (dir.join("frame"), dir.join("progress"));
    let mesh = ifc_lite_processing::MeshData::new(
        1,
        "IfcWall".into(),
        vec![0.5; 3 * 40_000],
        vec![0.0; 3 * 40_000],
        (0..40_000).collect(),
        [0.5, 0.5, 0.5, 1.0],
    );
    let mut bytes = Vec::new();
    write_frame(&mut bytes, Tag::Batch, &encode_batch(1, None, &[mesh], &[None])).unwrap();
    assert!(bytes.len() > 1 << 20, "a frame must not fit in a pipe");
    std::fs::write(&frame, bytes).unwrap();
    let _ = std::fs::remove_file(&progress);
    (frame, progress)
}

/// A worker that never reads its input.
#[cfg(unix)]
fn stand_in_worker() -> Mode {
    static PATH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    Mode::Process(PATH.get_or_init(|| stand_in("sleep", "exec sleep 30")).clone())
}

#[cfg(unix)]
pub(crate) fn stream_job(kind: JobKind) -> Job {
    Job {
        kind,
        query: String::new(),
        cache_key: String::new(),
        worker_threads: 1,
        initial_batch_size: 1,
        max_batch_size: 1,
        frame_bytes: crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES,
    }
}

/// More than a pipe buffer, so the hand-over blocks on a worker not reading.
#[cfg(unix)]
fn big_model() -> Bytes {
    Bytes::from(vec![b' '; 8 << 20])
}

/// #13710 review (Astra 1): a worker stalled before it reads its input is
/// killed after the silence bound, and only then releases what it held.
#[cfg(unix)]
#[tokio::test]
async fn a_worker_that_never_reads_its_input_is_stalled_and_then_releases() {
    let (held, gone) = tokio::sync::oneshot::channel::<()>();
    let started = tokio::time::timeout(
        Duration::from_secs(10),
        Worker::start(
            &stand_in_worker(),
            stream_job(JobKind::Stream),
            big_model(),
            0,
            Some(Duration::from_millis(200)),
            held,
        ),
    )
    .await
    .expect("the hand-over is bounded by the silence timeout");
    let Err(error) = started else {
        panic!("a worker that read nothing was started");
    };
    assert!(matches!(error, ApiError::ParseWorkerDied(ref m) if m.contains("stalled")), "{error:?}");
    let dropped = tokio::time::timeout(Duration::from_secs(5), gone).await;
    assert!(matches!(dropped, Ok(Err(_))), "the admission outlived the reaped worker");
}

/// #13710 review (Astra 1, and the fix in 5bbd0bb7e0): a client that leaves
/// during the hand-over ends it, with no timeout configured; but a stream
/// that still owes its data model keeps going until the worker ends.
#[cfg(unix)]
#[tokio::test]
async fn a_client_leaving_the_hand_over_ends_it_unless_a_data_model_is_owed() {
    use crate::parity_tests::released;
    use crate::services::process_streaming;
    let state = crate::parity_tests::test_state("stand-in-leave").await;

    let guard = Arc::new(state.admission.acquire(0).await.unwrap());
    let weak = Arc::downgrade(&guard);
    let stream = process_streaming(
        &stand_in_worker(),
        stream_job(JobKind::Stream),
        big_model(),
        0,
        None,
        Some(guard),
        None,
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    drop(stream);
    assert!(released(&weak, Duration::from_secs(5)).await, "the slot outlived the client");

    let guard = Arc::new(state.admission.acquire(0).await.unwrap());
    let weak = Arc::downgrade(&guard);
    let fill = crate::routes::parse::DataModelFill::begin(&state, "owed", Default::default());
    let stream = process_streaming(
        &stand_in_worker(),
        stream_job(JobKind::StreamWithDataModel),
        big_model(),
        0,
        // Far longer than the check below takes, even on a loaded runner.
        Some(Duration::from_secs(3)),
        Some(guard),
        Some(fill),
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    drop(stream);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(weak.upgrade().is_some(), "the data model was given up with the client");
    assert!(released(&weak, Duration::from_secs(15)).await, "the stalled worker kept its slot");
}

/// #13710 review (Astra): a client that stops reading must stop the worker,
/// not let the server read the worker's output into memory. A stand-in
/// writes 20 frames, each larger than a pipe, noting each one it finishes;
/// the consumer takes one event and pauses. One frame is in flight at a
/// time, so the worker gets no further than the next.
#[cfg(unix)]
#[tokio::test]
async fn a_paused_client_holds_the_worker_at_its_pipe() {
    use crate::services::process_streaming;
    use crate::types::StreamEvent;
    use futures::StreamExt as _;
    let (frame, progress) = big_batch_frame("slow-reader");
    let worker = stand_in(
        "frames",
        &format!(
            "i=0; while [ $i -lt 20 ]; do cat '{}'; i=$((i+1)); echo $i > '{}'; done",
            frame.display(),
            progress.display()
        ),
    );

    let mut stream = process_streaming(
        &Mode::Process(worker),
        stream_job(JobKind::Stream),
        Bytes::from_static(b"x"),
        0,
        None,
        None,
        None,
    );
    let first = stream.next().await.expect("a first event");
    assert!(matches!(first, StreamEvent::Batch { .. }), "{first:?}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    let written: u32 = std::fs::read_to_string(&progress)
        .map_or(0, |s| s.trim().parse().unwrap());
    assert!(
        written <= 2,
        "the worker wrote {written} frames while the client read one: the server read ahead"
    );

    let rest = stream.collect::<Vec<_>>().await;
    let batches = rest.iter().filter(|e| matches!(e, StreamEvent::Batch { .. })).count();
    assert_eq!(batches + 1, 20, "every frame still arrives once the client reads");
}

/// #13710 review: `Complete` ends the response, but the data model may come
/// after it; a client that stops reading at `Complete` must not hold it up.
#[cfg(unix)]
#[tokio::test]
async fn a_client_paused_at_complete_does_not_hold_up_the_data_model() {
    use crate::parse_worker::protocol::to_cbor;
    use crate::services::process_streaming;
    use crate::types::StreamEvent;
    use futures::StreamExt as _;
    let complete = StreamEvent::Complete {
        stats: Default::default(),
        metadata: Default::default(),
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        symbolic_data: Default::default(),
    };
    let error = StreamEvent::Error { message: "symbolic extraction failed".into(), code: None };
    for (name, ending) in [("complete", complete), ("symbolic-error", error)] {
        let state = crate::parity_tests::test_state(name).await;
        let frames = std::env::temp_dir().join(format!("ifc-lite-{name}-{}", std::process::id()));
        let mut bytes = Vec::new();
        write_frame(&mut bytes, Tag::Event, &to_cbor(&ending).unwrap()).unwrap();
        // Larger than a pipe: it is read only if the server reads on.
        write_frame(&mut bytes, Tag::DataModel, &vec![0u8; 2 << 20]).unwrap();
        std::fs::write(&frames, &bytes).unwrap();
        let worker = stand_in(
            name,
            &format!(
                "cat '{}'; exec sleep 30",
                frames.display()
            ),
        );
        let fill = crate::routes::parse::DataModelFill::begin(&state, name, Default::default());
        let mut stream = process_streaming(
            &Mode::Process(worker.clone()),
            stream_job(JobKind::StreamWithDataModel),
            Bytes::from_static(b"x"),
            0,
            None,
            None,
            Some(fill),
        );
        let first = stream.next().await.expect("terminal event");
        assert_eq!(std::mem::discriminant(&first), std::mem::discriminant(&ending));
        // The client holds the terminal event and reads no further.
        let key = crate::routes::parse::cache_keys::data_model_cache_key(name, Default::default());
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while state.cache.lookup(&key).await.unwrap().is_none() {
            assert!(
                std::time::Instant::now() < deadline,
                "the data model is stuck behind a client paused at the terminal event"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let eof = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .unwrap_or_else(|_| panic!("client stream stayed open after {name}"));
        assert!(eof.is_none(), "unexpected event after {name}: {eof:?}");
        drop(stream);
        std::fs::remove_file(frames).unwrap();
        std::fs::remove_file(worker).unwrap();
    }
}

/// #13710 review: the silence bound times the worker, not the client. A
/// client that pauses longer than it, while the worker waits at its pipe,
/// still gets every frame.
#[cfg(unix)]
#[tokio::test]
async fn a_client_pausing_past_the_silence_bound_is_not_a_stalled_worker() {
    use crate::services::process_streaming;
    use crate::types::StreamEvent;
    use futures::StreamExt as _;
    let (frame, _) = big_batch_frame("pause");
    let f = frame.display();
    let worker = stand_in("pause", &format!("cat '{f}'; cat '{f}'; cat '{f}'"));
    let mut stream = process_streaming(
        &Mode::Process(worker),
        stream_job(JobKind::Stream),
        Bytes::from_static(b"x"),
        0,
        Some(Duration::from_secs(1)),
        None,
        None,
    );
    let first = stream.next().await.expect("a first event");
    assert!(matches!(first, StreamEvent::Batch { .. }), "{first:?}");
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let rest = stream.collect::<Vec<_>>().await;
    assert!(
        rest.iter().all(|e| !matches!(e, StreamEvent::Error { .. })),
        "a paused client was taken as a stalled worker: {:?}",
        rest.iter().find(|e| matches!(e, StreamEvent::Error { .. }))
    );
    let batches = rest.iter().filter(|e| matches!(e, StreamEvent::Batch { .. })).count();
    assert_eq!(batches, 2);
}

/// #13710 review: the first frame's silence starts once the model is in,
/// not at spawn. A worker slow to take a model larger than a pipe, then slow
/// to answer, each within the bound but not both together, is not stalled.
#[cfg(unix)]
#[tokio::test]
async fn the_feed_does_not_count_against_the_first_frame() {
    use crate::services::process_streaming;
    use crate::types::StreamEvent;
    use futures::StreamExt as _;
    let (frame, _) = big_batch_frame("slow-feed");
    let worker = stand_in(
        "slow-feed",
        // Takes all but the job header, which fits in the pipe.
        &format!("sleep 1.5; head -c {} > /dev/null; sleep 1.5; cat '{}'", 8 << 20, frame.display()),
    );
    let events = process_streaming(
        &Mode::Process(worker),
        stream_job(JobKind::Stream),
        big_model(),
        0,
        Some(Duration::from_millis(2500)),
        None,
        None,
    )
    .collect::<Vec<_>>()
    .await;
    assert!(
        matches!(events.as_slice(), [StreamEvent::Batch { .. }]),
        "the time spent feeding counted against the first frame: {events:?}"
    );
}

/// #13710 round 9 (Astra): the silence bound is on the worker going quiet,
/// not on a whole frame. A frame arriving in pieces, each well inside the
/// bound but the whole frame not, is read.
#[tokio::test(start_paused = true)]
async fn a_frame_that_keeps_arriving_is_not_stalled() {
    use tokio::io::AsyncWriteExt as _;
    let mut frame = Vec::new();
    write_frame(&mut frame, Tag::Blob, &[7; 1000]).unwrap();
    let (mut worker, mut server) = tokio::io::duplex(64);
    tokio::spawn(async move {
        for piece in frame.chunks(100) {
            worker.write_all(piece).await.unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    });
    let silence = Some(Duration::from_millis(500));
    let read = read_frame(&mut server, MIB, u64::MAX, silence).await.unwrap().unwrap();
    assert_eq!(read.payload.len(), 1000);
    let stalled = read_frame(&mut server, MIB, u64::MAX, silence).await;
    assert!(
        matches!(&stalled, Err(ApiError::ParseWorkerDied(m)) if m.contains("stalled")),
        "{stalled:?}"
    );
}

/// #13710 rounds 11-12 (Astra): under a memory budget the server and its
/// workers hand freed pages back at once. The admission sets mimalloc's
/// purge delay to 0 in the server, and a worker with a limit is started with
/// it at 0; an operator's `MIMALLOC_PURGE_DELAY` wins.
#[test]
#[cfg(feature = "mimalloc")]
fn a_budget_turns_on_the_eager_purge_in_server_and_worker() {
    use crate::parse_worker::cap_alloc::{purge_delay, PURGE_DELAY_ENV};
    if std::env::var_os(PURGE_DELAY_ENV).is_some() {
        return; // the operator's setting stands
    }
    let _admission = crate::admission::Admission::new(crate::admission::AdmissionCfg {
        max_concurrent_parses: 1,
        mem_budget_bytes: 1 << 30,
        queue_depth: 0,
        queue_timeout: std::time::Duration::from_millis(10),
        shed_pct: 0,
    });
    assert_eq!(purge_delay(), Some(0), "the server's purge delay");
    let worker = |limit| {
        let command = worker_command(std::path::Path::new("worker"), limit);
        let env = command.as_std().get_envs().find(|(name, _)| *name == PURGE_DELAY_ENV);
        env.and_then(|(_, value)| value.map(|v| v.to_owned()))
    };
    assert_eq!(worker(1 << 30), Some("0".into()), "a limited worker's purge delay");
    assert_eq!(worker(0), None, "an unlimited worker keeps mimalloc's default");
}

/// #13710: a broken worker must not populate the cache after a failed batch.
#[cfg(unix)]
#[tokio::test]
async fn unreadable_batch_aborts_the_pending_model_and_releases_admission() {
    use crate::parity_tests::released;
    use crate::services::process_streaming;
    use crate::types::StreamEvent;
    use futures::StreamExt as _;

    let state = crate::parity_tests::test_state("bad-batch").await;
    let guard = Arc::new(state.admission.acquire(0).await.unwrap());
    let weak = Arc::downgrade(&guard);
    let fill = crate::routes::parse::DataModelFill::begin(&state, "bad-batch", Default::default());
    let key = crate::routes::parse::cache_keys::data_model_cache_key("bad-batch", Default::default());
    assert!(state.data_model_in_flight.contains(&key));
    let mut bytes = Vec::new();
    write_frame(&mut bytes, Tag::Batch, b"bad").unwrap();
    write_frame(&mut bytes, Tag::DataModel, &vec![0u8; 2 << 20]).unwrap();
    let frames = std::env::temp_dir().join(format!("ifc-bad-batch-{}", std::process::id()));
    std::fs::write(&frames, bytes).unwrap();
    let worker = stand_in("bad-batch", &format!("cat '{}'; exec sleep 30", frames.display()));
    let mut stream = process_streaming(
        &Mode::Process(worker.clone()),
        stream_job(JobKind::StreamWithDataModel),
        Bytes::from_static(b"x"),
        0,
        None,
        Some(guard),
        Some(fill),
    );
    let result = tokio::time::timeout(Duration::from_secs(10), async {
        (stream.next().await, stream.next().await)
    }).await;
    drop(stream);
    std::fs::remove_file(frames).unwrap();
    std::fs::remove_file(worker).unwrap();
    let (first, next) = result.expect("client waited for the worker after an error");
    assert!(matches!(first, Some(StreamEvent::Error { message, .. }) if message.contains("unreadable batch")));
    assert!(next.is_none(), "unexpected event after error: {next:?}");
    assert!(released(&weak, Duration::from_secs(5)).await);
    assert!(!state.data_model_in_flight.contains(&key));
    assert!(state.cache.lookup(&key).await.unwrap().is_none());
}

struct CreditProbeSource {
    frames: std::collections::VecDeque<Frame>,
    credit: Arc<tokio::sync::Semaphore>,
    delivered: Arc<std::sync::atomic::AtomicUsize>,
    permits_at_close_input: Arc<std::sync::atomic::AtomicUsize>,
    permits_at_drop: Arc<std::sync::atomic::AtomicUsize>,
}

impl CreditProbeSource {
    fn new(
        frames: Vec<Frame>,
    ) -> (
        Self,
        Arc<tokio::sync::Semaphore>,
        Arc<std::sync::atomic::AtomicUsize>,
        Arc<std::sync::atomic::AtomicUsize>,
        Arc<std::sync::atomic::AtomicUsize>,
    ) {
        let credit = Arc::new(tokio::sync::Semaphore::new(1));
        let delivered = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let permits_at_close_input = Arc::new(std::sync::atomic::AtomicUsize::new(usize::MAX));
        let permits_at_drop = Arc::new(std::sync::atomic::AtomicUsize::new(usize::MAX));
        let source = Self {
            frames: frames.into(),
            credit: Arc::clone(&credit),
            delivered: Arc::clone(&delivered),
            permits_at_close_input: Arc::clone(&permits_at_close_input),
            permits_at_drop: Arc::clone(&permits_at_drop),
        };
        (source, credit, delivered, permits_at_close_input, permits_at_drop)
    }
}

impl Drop for CreditProbeSource {
    fn drop(&mut self) {
        self.permits_at_drop
            .store(self.credit.available_permits(), Ordering::SeqCst);
    }
}

impl crate::services::streaming_pump::FrameSource for CreditProbeSource {
    async fn next_frame(&mut self) -> Result<Option<(Frame, FrameCredit)>, ApiError> {
        let Some(frame) = self.frames.pop_front() else {
            return Ok(None);
        };
        let permit = Arc::clone(&self.credit).acquire_owned().await.unwrap();
        self.delivered.fetch_add(1, Ordering::SeqCst);
        Ok(Some((frame, FrameCredit::from_permit(permit))))
    }

    fn close_input(&mut self) {
        self.permits_at_close_input
            .store(self.credit.available_permits(), Ordering::SeqCst);
    }

    async fn stop(&mut self) -> Option<ApiError> { None }
    async fn finish(&mut self) -> Result<(), ApiError> { Ok(()) }
}

struct DuplexPipeSource {
    frames: crate::parse_worker::pipe::Frames,
    delivered: Arc<AtomicBool>,
}

impl crate::services::streaming_pump::FrameSource for DuplexPipeSource {
    async fn next_frame(&mut self) -> Result<Option<(Frame, FrameCredit)>, ApiError> {
        let next = self.frames.recv().await.transpose()?;
        if next.is_some() {
            self.delivered.store(true, Ordering::SeqCst);
        }
        Ok(next)
    }

    fn close_input(&mut self) {}
    async fn stop(&mut self) -> Option<ApiError> { None }
    async fn finish(&mut self) -> Result<(), ApiError> { Ok(()) }
}

fn event_frame(event: &crate::types::StreamEvent) -> Frame {
    let payload = crate::parse_worker::protocol::to_cbor(event).unwrap();
    Frame { tag: Tag::Event, payload: payload.into() }
}

fn sample_complete() -> crate::types::StreamEvent {
    crate::types::StreamEvent::Complete {
        stats: Default::default(),
        metadata: Default::default(),
        mesh_coordinate_space: None,
        site_transform: None,
        building_transform: None,
        symbolic_data: Default::default(),
    }
}

/// Aborting `pump_frames` while suspended at `tx.reserve().await` must drop
/// the worker before releasing the unsent frame credit, for both non-terminal
/// and terminal events with a pending data model, without letting `read_frames`
/// consume a trailing byte.
#[tokio::test]
async fn abort_at_reserve_closes_worker_before_releasing_credit() {
    use crate::services::streaming_pump::pump_frames;
    use crate::types::StreamEvent;
    use tokio::io::AsyncWriteExt as _;

    let progress = StreamEvent::Progress {
        processed: 1,
        total: 2,
        current_type: "IfcWall".into(),
    };
    let symbolic_error = StreamEvent::Error {
        message: "symbolic extraction failed".into(),
        code: None,
    };
    let cases = [
        ("non-terminal-no-model", progress.clone(), false),
        ("non-terminal-with-model", progress, true),
        ("complete-with-model", sample_complete(), true),
        ("symbolic-error-with-model", symbolic_error.clone(), true),
    ];

    for (name, event, with_model) in cases {
        let state = crate::parity_tests::test_state(name).await;
        let key = crate::routes::parse::cache_keys::data_model_cache_key(name, Default::default());
        let fill = with_model
            .then(|| crate::routes::parse::DataModelFill::begin(&state, name, Default::default()));
        let (source, sem, delivered, _, permits_at_drop) =
            CreditProbeSource::new(vec![event_frame(&event)]);
        let (tx, _rx) = mpsc::channel(1);
        tx.try_send((StreamEvent::Start { total_estimate: 0 }, FrameCredit::default()))
            .unwrap();

        let mut pump = Box::pin(pump_frames(source, tx, fill));
        assert!(
            futures::poll!(pump.as_mut()).is_pending(),
            "{name}: pump did not suspend at tx.reserve"
        );
        assert_eq!(delivered.load(Ordering::SeqCst), 1, "{name}: frame not read");
        assert_eq!(
            sem.available_permits(),
            0,
            "{name}: credit released while still suspended at tx.reserve"
        );

        drop(pump);
        assert_eq!(
            permits_at_drop.load(Ordering::SeqCst),
            0,
            "{name}: worker dropped after credit was released"
        );
        assert_eq!(sem.available_permits(), 1, "{name}: credit leaked on abort");
        assert!(!state.data_model_in_flight.contains(&key));
    }

    // End-to-end duplex(1) witness: `read_frames` must neither consume the
    // trailing byte while parked at `tx.reserve()` nor after `pump` is aborted.
    for (name, ending) in [
        ("duplex-complete", sample_complete()),
        ("duplex-symbolic-error", symbolic_error),
    ] {
        let state = crate::parity_tests::test_state(name).await;
        let fill = crate::routes::parse::DataModelFill::begin(&state, name, Default::default());
        let (mut writer, reader) = tokio::io::duplex(1);
        let (frames, fed) = crate::parse_worker::pipe::read_frames(
            reader,
            4096,
            4096,
            Some(Duration::from_secs(5)),
        );
        drop(fed);

        let mut encoded = Vec::new();
        write_frame(
            &mut encoded,
            Tag::Event,
            &crate::parse_worker::protocol::to_cbor(&ending).unwrap(),
        )
        .unwrap();
        writer.write_all(&encoded).await.unwrap();
        writer.write_all(&encoded[..1]).await.unwrap();

        let delivered = Arc::new(AtomicBool::new(false));
        let source = DuplexPipeSource { frames, delivered: Arc::clone(&delivered) };
        let (tx, _rx) = mpsc::channel(1);
        tx.try_send((StreamEvent::Start { total_estimate: 0 }, FrameCredit::default()))
            .unwrap();

        let mut pump = Box::pin(pump_frames(source, tx, Some(fill)));
        while !delivered.load(Ordering::SeqCst) {
            assert!(futures::poll!(pump.as_mut()).is_pending());
            tokio::task::yield_now().await;
        }
        tokio::task::yield_now().await;

        let trailing = writer.write_all(&encoded[1..2]);
        tokio::pin!(trailing);
        assert!(
            futures::poll!(&mut trailing).is_pending(),
            "{name}: reader consumed trailing byte before tx.reserve resolved"
        );
        drop(pump);
        let err = tokio::time::timeout(Duration::from_secs(2), trailing)
            .await
            .expect("reader did not close after pump abort")
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::BrokenPipe);
    }
}

/// Dropping the client receiver while `pump_frames` is suspended at
/// `tx.reserve().await` must close worker input (or drop the worker when no
/// data model is owed) before releasing credit, while preserving data-model
/// delivery when owed.
#[tokio::test]
async fn receiver_drop_at_reserve_closes_input_before_releasing_credit() {
    use crate::services::streaming_pump::pump_frames;
    use crate::types::StreamEvent;

    let progress = StreamEvent::Progress {
        processed: 1,
        total: 2,
        current_type: "IfcWall".into(),
    };
    let symbolic_error = StreamEvent::Error {
        message: "symbolic extraction failed".into(),
        code: None,
    };

    // Without a pending data model, receiver drop drops worker before credit.
    {
        let (source, sem, delivered, _, permits_at_drop) =
            CreditProbeSource::new(vec![event_frame(&progress)]);
        let (tx, rx) = mpsc::channel(1);
        tx.try_send((StreamEvent::Start { total_estimate: 0 }, FrameCredit::default()))
            .unwrap();
        let pump = pump_frames(source, tx, None);
        tokio::pin!(pump);
        assert!(futures::poll!(&mut pump).is_pending());
        assert_eq!(delivered.load(Ordering::SeqCst), 1);
        assert_eq!(sem.available_permits(), 0);
        drop(rx);
        tokio::time::timeout(Duration::from_secs(2), pump)
            .await
            .expect("pump did not finish on receiver drop");
        assert_eq!(
            permits_at_drop.load(Ordering::SeqCst),
            0,
            "worker dropped after credit on receiver drop"
        );
        assert_eq!(sem.available_permits(), 1);
    }

    // With a pending data model, receiver drop closes input before releasing
    // credit, then continues to cache the DataModel frame and drops worker
    // before releasing the final credit.
    for (name, event) in [
        ("rx-drop-progress", progress),
        ("rx-drop-complete", sample_complete()),
        ("rx-drop-symbolic-error", symbolic_error),
    ] {
        let state = crate::parity_tests::test_state(name).await;
        let key = crate::routes::parse::cache_keys::data_model_cache_key(name, Default::default());
        let fill = crate::routes::parse::DataModelFill::begin(&state, name, Default::default());
        let model_frame = Frame { tag: Tag::DataModel, payload: Bytes::from_static(b"parquet") };
        let (source, sem, delivered, permits_at_close_input, permits_at_drop) =
            CreditProbeSource::new(vec![event_frame(&event), model_frame]);
        let (tx, rx) = mpsc::channel(1);
        tx.try_send((StreamEvent::Start { total_estimate: 0 }, FrameCredit::default()))
            .unwrap();
        let pump = pump_frames(source, tx, Some(fill));
        tokio::pin!(pump);
        assert!(futures::poll!(&mut pump).is_pending());
        assert_eq!(delivered.load(Ordering::SeqCst), 1);
        assert_eq!(sem.available_permits(), 0);

        drop(rx);
        tokio::time::timeout(Duration::from_secs(2), pump)
            .await
            .expect("pump did not finish after receiver drop");
        assert_eq!(
            permits_at_close_input.load(Ordering::SeqCst),
            0,
            "{name}: credit released before worker.close_input()"
        );
        assert_eq!(
            permits_at_drop.load(Ordering::SeqCst),
            0,
            "{name}: worker dropped after final credit was released"
        );
        assert_eq!(sem.available_permits(), 1, "{name}: credit leaked");

        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while state.cache.lookup(&key).await.unwrap().is_none() {
            assert!(
                std::time::Instant::now() < deadline,
                "{name}: data model was not cached after receiver drop at reserve"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

/// Terminal exits without a data model and post-model idle exits must drop the
/// worker before releasing credit; terminal delivery with a pending model must
/// release credit only after `tx.reserve()` completes and still cache the model.
#[tokio::test]
async fn terminal_and_idle_exit_drop_worker_before_credit() {
    use crate::services::streaming_pump::pump_frames;
    use crate::types::StreamEvent;

    let symbolic_error = StreamEvent::Error {
        message: "symbolic extraction failed".into(),
        code: None,
    };

    // `terminal && data_model.is_none()` (including corrupt batch clearing fill).
    for (name, frame, with_model) in [
        ("term-complete", event_frame(&sample_complete()), false),
        ("term-symbolic-error", event_frame(&symbolic_error), false),
        (
            "term-corrupt-batch",
            Frame { tag: Tag::Batch, payload: Bytes::from_static(b"bad") },
            true,
        ),
    ] {
        let state = crate::parity_tests::test_state(name).await;
        let key = crate::routes::parse::cache_keys::data_model_cache_key(name, Default::default());
        let fill = with_model
            .then(|| crate::routes::parse::DataModelFill::begin(&state, name, Default::default()));
        let (source, sem, _, _, permits_at_drop) = CreditProbeSource::new(vec![frame]);
        let (tx, mut rx) = mpsc::channel(1);
        tokio::time::timeout(Duration::from_secs(2), pump_frames(source, tx, fill))
            .await
            .expect("terminal pump timed out");
        assert_eq!(
            permits_at_drop.load(Ordering::SeqCst),
            0,
            "{name}: worker dropped after credit on terminal exit"
        );
        assert_eq!(sem.available_permits(), 1);
        assert!(rx.recv().await.is_some());
        assert!(rx.recv().await.is_none());
        assert!(!state.data_model_in_flight.contains(&key));
    }

    // `Ok(slot) if terminal` with pending model: credit stays held at reserve,
    // releases once delivered, closes client stream, caches DataModel, and drops
    // worker before releasing DataModel's credit on idle exit.
    for (name, ending) in [
        ("deliver-complete", sample_complete()),
        ("deliver-symbolic-error", symbolic_error),
    ] {
        let state = crate::parity_tests::test_state(name).await;
        let key = crate::routes::parse::cache_keys::data_model_cache_key(name, Default::default());
        let fill = crate::routes::parse::DataModelFill::begin(&state, name, Default::default());
        let model_frame = Frame { tag: Tag::DataModel, payload: Bytes::from_static(b"parquet") };
        let (source, sem, delivered, _, permits_at_drop) =
            CreditProbeSource::new(vec![event_frame(&ending), model_frame]);
        let (tx, mut rx) = mpsc::channel(1);
        tx.try_send((StreamEvent::Start { total_estimate: 0 }, FrameCredit::default()))
            .unwrap();

        let task = tokio::spawn(pump_frames(source, tx, Some(fill)));
        while delivered.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        tokio::task::yield_now().await;
        assert_eq!(
            sem.available_permits(),
            0,
            "{name}: credit released before tx.reserve() succeeded"
        );

        let (start, _) = rx.recv().await.expect("prefilled start");
        assert!(matches!(start, StreamEvent::Start { .. }));
        let (got, _held_credit) = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("terminal event timed out")
            .expect("missing terminal event");
        assert_eq!(std::mem::discriminant(&got), std::mem::discriminant(&ending));
        // Hold `_held_credit` while checking client EOF and DataModel delivery!
        let eof = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("client channel stayed open after terminal event");
        assert!(eof.is_none(), "{name}: unexpected trailing event");
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .expect("pump did not finish after DataModel")
            .unwrap();
        assert_eq!(
            permits_at_drop.load(Ordering::SeqCst),
            0,
            "{name}: worker dropped after DataModel credit on idle exit"
        );
        assert_eq!(sem.available_permits(), 1);
        drop(_held_credit);

        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while state.cache.lookup(&key).await.unwrap().is_none() {
            assert!(
                std::time::Instant::now() < deadline,
                "{name}: data model was not cached"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}
