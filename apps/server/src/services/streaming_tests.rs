// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `streaming.rs` (ratchet-exempt sibling file).

use super::*;
use crate::parse_worker::mesh_codec::decode_batch;

/// An IFC4 model of `walls` extruded-solid walls, each its own geometry job,
/// so `initial_batch_size = 1` turns every wall into one `Batch` frame.
fn walls_fixture(walls: usize) -> String {
    let mut ifc = String::from(
        r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('streaming backpressure fixture'),'2;1');
FILE_NAME('walls.ifc','2026-09-12T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6e',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#8=IFCCARTESIANPOINT((0.,0.));
#9=IFCAXIS2PLACEMENT2D(#8,$);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,#9,1.0,0.2);
#11=IFCDIRECTION((0.,0.,1.));
"#,
    );
    for i in 0..walls {
        let b = 100 + i * 10;
        ifc.push_str(&format!(
            "#{p}=IFCCARTESIANPOINT(({x}.,0.,0.));\n\
             #{a}=IFCAXIS2PLACEMENT3D(#{p},$,$);\n\
             #{l}=IFCLOCALPLACEMENT($,#{a});\n\
             #{s}=IFCEXTRUDEDAREASOLID(#10,#{a},#11,3.0);\n\
             #{r}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{s}));\n\
             #{d}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{r}));\n\
             #{w}=IFCWALL('Wall{i:017}',$,'W{i}',$,$,#{l},#{d},$,$);\n",
            p = b,
            x = i * 5,
            a = b + 1,
            l = b + 2,
            s = b + 3,
            r = b + 4,
            d = b + 5,
            w = b + 6,
        ));
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    ifc
}

/// A client that stops reading must park the producer, not have the model
/// buffered for it: the channel between the blocking parse and the response
/// stream is bounded and the producer waits for capacity.
///
/// What this observes: `ProcessingStats::total_time_ms` is the pipeline's own
/// wall clock, running from the first byte to the last batch callback. With
/// the bound in place the callback is parked in `blocking_send` for as long
/// as the consumer sleeps, so that clock has to run at least as long as the
/// stall. Against an unbounded channel (the defect) every frame is queued the
/// moment it is produced, the pipeline finishes a ten-wall model in
/// milliseconds, and the clock reads far under the stall. The threshold is
/// half the stall, so the assertion is one-sided on purpose: a loaded machine
/// can only make a parked producer's clock read longer, never shorter.
///
/// The drain afterwards proves the other half of the contract: nothing was
/// dropped while the producer waited, every wall's batch and the `Complete`
/// frame still arrive, inside a timeout so a producer that never resumes
/// fails instead of hanging.
///
/// Regression for #4634.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_consumer_that_stops_reading_parks_the_producer_instead_of_buffering_the_model() {
    use futures::StreamExt;
    use std::time::Duration;
    use tokio::time::timeout;

    const WALLS: usize = 10;
    const STALL: Duration = Duration::from_secs(1);
    const DRAIN_BUDGET: Duration = Duration::from_secs(30);

    let mut stream = test_stream(bytes::Bytes::from(walls_fixture(WALLS)), 1, 1, false);

    let first = timeout(DRAIN_BUDGET, stream.next())
        .await
        .expect("the first frame must arrive")
        .expect("the stream must not end before its first frame");
    assert!(matches!(first, StreamEvent::Start { .. }), "got {first:?}");

    // The client stops reading here. `stream` stays alive, exactly as a
    // response body does until the socket goes away: a stall, not a
    // disconnect, so the producer must wait rather than be cancelled.
    tokio::time::sleep(STALL).await;

    let rest: Vec<StreamEvent> = timeout(DRAIN_BUDGET, stream.collect())
        .await
        .expect("a parked producer must resume once the client reads again");

    // Nothing may be dropped while the producer waits, and the fixture must
    // produce more frames than the bound holds or the producer never had to.
    let batches = rest
        .iter()
        .filter(|event| matches!(event, StreamEvent::Batch { .. }))
        .count();
    assert_eq!(batches, WALLS, "every wall's batch must arrive");
    assert!(
        rest.len() > EVENT_BUFFER_EVENTS,
        "fixture too small to overflow the bound of {EVENT_BUFFER_EVENTS}: {} frames",
        rest.len()
    );

    let Some(StreamEvent::Complete { stats, .. }) = rest.last() else {
        panic!("the stream must end in Complete, got {:?}", rest.last());
    };
    assert_eq!(stats.total_meshes, WALLS);
    let floor_ms = (STALL.as_millis() / 2) as u64;
    assert!(
        stats.total_time_ms >= floor_ms,
        "the pipeline finished in {}ms while the client read nothing for {STALL:?}: \
         the producer queued the model instead of waiting for capacity",
        stats.total_time_ms
    );
}

#[tokio::test]
async fn issue_7782_d66_stream_option_reaches_router() {
    use futures::StreamExt;
    let content = include_bytes!("../../../../rust/processing/tests/fixtures/c4_native_unsliced_layers_7782.ifc");
    for (slicing, expected) in [(false, 1), (true, 3)] {
        let events: Vec<_> = test_stream(bytes::Bytes::from_static(content), 50, 50, slicing)
            .collect()
            .await;
        let count: usize = events
            .iter()
            .map(|event| match event {
                StreamEvent::Batch { meshes, .. } => meshes.len(),
                _ => 0,
            })
            .sum();
        assert_eq!(count, expected);
    }
}

/// #13710 round 9 (Astra): the server holds a few uncharged copies of each
/// frame, so a batch is cut into frames of at most the job's `frame_bytes`
/// (round 11: the server's frame cap, under [`BATCH_FRAME_BYTES`]). Here one
/// surface instanced 400 times, about 96 MiB in one batch, the shape that
/// took a 1 GiB box down.
#[test]
fn an_instanced_surface_batch_is_cut_into_small_frames() {
    use crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES;
    use std::sync::Mutex;
    struct Frames(Mutex<Vec<(Tag, Vec<u8>)>>);
    impl Emit for Frames {
        fn frame(&self, tag: Tag, payload: &[u8]) -> std::io::Result<()> {
            self.0.lock().unwrap().push((tag, payload.to_vec()));
            Ok(())
        }
    }
    let meshes: Vec<_> = (0..400).map(surface).collect();
    let emit = Frames(Mutex::new(Vec::new()));
    let cut = BATCH_FRAME_BYTES / 4;
    let mut sink = FrameSink {
        emit: &emit,
        frame_bytes: cut,
        finishes: vec![None; 3],
        baked_basis: None,
        started: false,
        batch_number: 0,
        last_type: String::new(),
        broken: false,
    };
    sink.on_batch(&meshes, 400, 400);
    let frames = emit.0.into_inner().unwrap();
    let batches: Vec<_> = frames.iter().filter(|(tag, _)| *tag == Tag::Batch).collect();
    assert!(batches.len() > 1, "the batch went out whole");
    let largest = batches.iter().map(|(_, b)| b.len()).max().unwrap();
    assert!(largest <= cut, "a {largest}-byte frame");
    let ids: Vec<u32> = batches
        .iter()
        .flat_map(|(_, b)| decode_batch(b).unwrap().2)
        .map(|mesh| mesh.express_id)
        .collect();
    assert_eq!(ids, (0..400).collect::<Vec<_>>(), "every mesh, in order");
}

/// A batch never passes the bound, unless it is a single mesh past it,
/// which goes alone.
#[test]
fn a_batch_passes_the_bound_only_as_a_single_mesh() {
    use crate::parse_worker::mesh_codec::encode_batches;
    let mesh = |vertices: usize| {
        ifc_lite_processing::MeshData::new(1, "IfcSlab".into(), vec![0.0; vertices * 3], vec![], vec![], [0.0; 4])
    };
    let counts = |meshes: &[ifc_lite_processing::MeshData], bound| {
        let (mut number, mut counts) = (0, Vec::new());
        encode_batches(&mut number, None, meshes, &[], bound, |batch| {
            counts.push(decode_batch(&batch).unwrap().2.len());
            true
        });
        (number, counts)
    };
    assert_eq!(counts(&[mesh(3), mesh(10_000), mesh(3)], 1000), (3, vec![1, 1, 1]));
    assert_eq!(counts(&[mesh(10_000), mesh(3), mesh(3)], 1000), (2, vec![1, 2]));
    assert_eq!(counts(&[mesh(3), mesh(3)], 1 << 20), (1, vec![2]));
    assert_eq!(counts(&[], 1000), (0, vec![]));
}

/// #13710 round 9 review: a texture shared in memory is written once per
/// mesh, as CBOR, so the bound is on what is written, not an estimate. 100
/// small meshes sharing one 256 KiB image are not one 50 MiB frame.
#[test]
fn meshes_sharing_a_texture_are_cut_by_what_they_encode_to() {
    use crate::parse_worker::mesh_codec::{encode_batches, BATCH_FRAME_BYTES};
    let image = std::sync::Arc::new(vec![0xFFu8; 256 << 10]);
    let meshes: Vec<_> = (0..100)
        .map(|id| {
            let mut mesh =
                ifc_lite_processing::MeshData::new(id, "IfcWall".into(), vec![0.0; 9], vec![0.0; 9], vec![0, 1, 2], [1.0; 4]);
            mesh.uvs = Some(vec![0.0; 6]);
            mesh.texture = Some(ifc_lite_processing::MeshTextureData {
                texture_id: 1,
                rgba: Some(std::sync::Arc::clone(&image)),
                width: 256,
                height: 256,
                url: None,
                repeat_s: true,
                repeat_t: true,
            });
            mesh
        })
        .collect();
    let mut sizes = Vec::new();
    encode_batches(&mut 0, None, &meshes, &[], BATCH_FRAME_BYTES, |batch| {
        sizes.push(batch.len());
        true
    });
    assert!(sizes.len() > 1, "100 copies of the image in one frame");
    let largest = sizes.iter().max().unwrap();
    assert!(*largest <= BATCH_FRAME_BYTES, "a {largest}-byte frame");
}

/// #13710 round 10 (Opus): once a frame fails to go out the client is gone,
/// and the rest of the batch is not encoded for nobody.
#[test]
fn a_cut_batch_stops_at_the_first_frame_that_does_not_go_out() {
    use std::sync::atomic::AtomicUsize;
    struct Gone(AtomicUsize);
    impl Emit for Gone {
        fn frame(&self, tag: Tag, _: &[u8]) -> std::io::Result<()> {
            if tag == Tag::Batch {
                self.0.fetch_add(1, Ordering::Relaxed);
                return Err(std::io::ErrorKind::BrokenPipe.into());
            }
            Ok(())
        }
    }
    let meshes: Vec<_> = (0..400).map(surface).collect();
    let emit = Gone(AtomicUsize::new(0));
    let mut sink = FrameSink {
        emit: &emit,
        frame_bytes: crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES,
        finishes: Vec::new(),
        baked_basis: None,
        started: false,
        batch_number: 0,
        last_type: String::new(),
        broken: false,
    };
    sink.on_batch(&meshes, 400, 400);
    assert!(sink.broken);
    assert_eq!(emit.0.load(Ordering::Relaxed), 1, "frames went on after the client left");
}

/// One 20,000-vertex surface, about 560 KiB encoded.
fn surface(id: u32) -> ifc_lite_processing::MeshData {
    ifc_lite_processing::MeshData::new(id, "IfcSlab".into(), vec![0.5; 3 * 20_000], vec![0.0; 3 * 20_000], (0..20_000).collect(), [0.5; 4])
}

/// #13710 round 12 (hosted review): a stream whose ending (`Complete`, or
/// the error in its place) could not be written told the server nothing: the
/// worker exited 0 and the server took the parse as done. The job now fails,
/// and a worker that cannot write that failure either reports it unsent, to
/// exit non-zero.
#[test]
fn a_stream_whose_ending_is_not_sent_fails() {
    use crate::parse_worker::protocol::from_cbor;
    use std::sync::atomic::AtomicUsize;
    struct Lossy {
        refuse_errors: bool,
        errors: AtomicUsize,
    }
    impl Emit for Lossy {
        fn frame(&self, tag: Tag, payload: &[u8]) -> std::io::Result<()> {
            let ending = tag == Tag::Event && matches!(from_cbor(payload), Ok(StreamEvent::Complete { .. }));
            let error = tag == Tag::Error;
            self.errors.fetch_add(usize::from(error), Ordering::Relaxed);
            if ending || (error && self.refuse_errors) {
                Err(std::io::ErrorKind::BrokenPipe.into())
            } else {
                Ok(())
            }
        }
    }
    let job = Job {
        kind: JobKind::Stream,
        query: String::new(),
        cache_key: String::new(),
        worker_threads: 1,
        initial_batch_size: 1,
        max_batch_size: 1,
        frame_bytes: crate::parse_worker::mesh_codec::BATCH_FRAME_BYTES,
    };
    let cancel = Arc::new(AtomicBool::new(false));
    for refuse_errors in [false, true] {
        let emit = Lossy { refuse_errors, errors: AtomicUsize::new(0) };
        let reported = crate::parse_worker::run_reporting(&job, walls_fixture(2).into_bytes(), &emit, &cancel);
        assert_eq!(reported, !refuse_errors, "refusing errors: {refuse_errors}");
        assert_eq!(emit.errors.into_inner(), 1, "the failure went out as an error frame");
    }
}
