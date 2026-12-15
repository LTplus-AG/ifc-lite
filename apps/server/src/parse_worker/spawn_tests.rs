// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The parent side of the worker wire: frames read back from a spool, how a
//! worker's exit becomes the request's answer, and the mesh batch codec. The
//! process boundary itself is tested in `tests/parse_worker_isolation.rs`.

use super::*;
use crate::parse_worker::cap_alloc::EXIT_MEMORY_LIMIT;
use crate::parse_worker::child::EXIT_ABANDONED;
use std::process::ExitStatus;

const MIB: u64 = 1024 * 1024;
use crate::parse_worker::mesh_codec::{decode_batch, encode_batch};
use crate::parse_worker::pipe::{frame_len, read_frame};
use crate::parse_worker::protocol::{write_frame, JobKind, WireError};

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

#[cfg(unix)]
#[test]
fn a_worker_exit_maps_to_the_request_answer() {
    use std::os::unix::process::ExitStatusExt as _;
    assert!(exit_error(ExitStatus::from_raw(0), MIB, true).is_none());
    let over = exit_error(ExitStatus::from_raw(EXIT_MEMORY_LIMIT << 8), 300 * MIB, true);
    assert!(
        matches!(over, Some(ApiError::ParseMemoryLimit { limit_mb: 300 })),
        "{over:?}"
    );
    let killed = exit_error(ExitStatus::from_raw(9), MIB, true);
    assert!(
        matches!(killed, Some(ApiError::ParseWorkerDied(ref m)) if m.contains("signal 9")),
        "{killed:?}"
    );
    assert!(
        exit_error(ExitStatus::from_raw(EXIT_ABANDONED << 8), MIB, true).is_none(),
        "a worker that saw the server stop waiting says nothing new"
    );
    assert!(
        matches!(
            exit_error(ExitStatus::from_raw(EXIT_ABANDONED << 8), MIB, false),
            Some(ApiError::ParseWorkerDied(_))
        ),
        "input that ended without the server ending it is a dead worker"
    );
    let crashed = exit_error(ExitStatus::from_raw(1 << 8), MIB, true);
    assert!(
        matches!(crashed, Some(ApiError::ParseWorkerDied(_))),
        "{crashed:?}"
    );
}

/// #13710 review: worker output must not drive unchecked allocation.
#[tokio::test]
async fn a_frame_is_refused_past_the_limit_and_a_cut_header_is_not_the_end() {
    assert_eq!(frame_len(MIB, MIB).unwrap(), MIB as usize);
    assert_eq!(frame_len(u64::MAX >> 1, 0).ok(), usize::try_from(u64::MAX >> 1).ok());
    assert!(frame_len(MIB + 1, MIB).is_err(), "a frame larger than the worker's heap");

    let mut written = Vec::new();
    write_frame(&mut written, Tag::Event, b"{}").unwrap();
    let frame = read_frame(&mut written.as_slice(), MIB).await.unwrap().unwrap();
    assert_eq!((frame.tag, &frame.payload[..]), (Tag::Event, &b"{}"[..]));
    assert!(read_frame(&mut &[][..], MIB).await.unwrap().is_none(), "the end");
    assert!(
        read_frame(&mut &written[..4], MIB).await.is_err(),
        "a worker that died mid-header"
    );
    write_frame(&mut written, Tag::Blob, &[0; 64]).unwrap();
    assert!(
        read_frame(&mut &written[written.len() - 74..], 32).await.is_err(),
        "a frame past the limit is refused before it is read"
    );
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
