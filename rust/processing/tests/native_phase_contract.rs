// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! C4-4b (#7782): sink cancellation bounds the pass before the next chunk.
mod common;
use common::entry_trace::{assert_ordering_contract, Event, Recorder};
use ifc_lite_processing::{process, Batching, ProcessingRequest};
use std::sync::Arc;

fn load(rel: &str) -> Vec<u8> {
    let path = format!("{}/{rel}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
}

/// #7782: cancellation raised by a real sink must stop the next chunk,
/// preserving the already-published geometry with either retention policy.
#[test]
fn issue_7782_sink_cancellation_keeps_only_the_completed_chunk() {
    use ifc_lite_processing::{MeshData, ProcessingSink};
    use std::sync::atomic::{AtomicBool, Ordering};

    struct CancelAfterBatch {
        recorder: Recorder,
        cancel: Arc<AtomicBool>,
        payloads: Vec<String>,
    }
    impl ProcessingSink for CancelAfterBatch {
        fn on_frame(&mut self, frame: &ifc_lite_processing::FrameEvent) {
            self.recorder.on_frame(frame);
        }
        fn on_batch(&mut self, meshes: &[MeshData], processed: usize, total: usize) {
            self.recorder.on_batch(meshes, processed, total);
            self.payloads
                .extend(meshes.iter().map(|mesh| format!("{mesh:?}")));
            self.cancel.store(true, Ordering::Relaxed);
        }
    }

    let content = load("../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    let full = process(&content, &ProcessingRequest::full_pass(), &mut ());
    assert!(full.meshes.len() > 1, "fixture must require a second chunk");
    for retain in [true, false] {
        let cancel = Arc::new(AtomicBool::new(false));
        let request = ProcessingRequest::default()
            .batching(Batching::new(1, 1))
            .retain_meshes(retain)
            .cancel(cancel.clone());
        let mut sink = CancelAfterBatch {
            recorder: Recorder::default(),
            cancel,
            payloads: Vec::new(),
        };
        let partial = process(&content, &request, &mut sink);
        assert_ordering_contract(&sink.recorder.events, "sink cancellation");
        let batches: Vec<_> = sink
            .recorder
            .events
            .iter()
            .filter_map(|event| match event {
                Event::Batch {
                    processed, total, ..
                } => Some((*processed, *total)),
                _ => None,
            })
            .collect();
        assert_eq!(batches.len(), 1, "no later chunk may be published");
        // This fixture schedules two meshless jobs before the first proxy.
        // Progress counts jobs, including chunks that never call on_batch.
        assert_eq!(batches[0].0, 3);
        assert!(batches[0].1 > batches[0].0);
        assert_eq!(sink.payloads, vec![format!("{:?}", full.meshes[0])]);
        assert_eq!(partial.stats.total_meshes, 1);
        assert_eq!(partial.stats.total_vertices, full.meshes[0].vertex_count());
        assert_eq!(
            partial.stats.total_triangles,
            full.meshes[0].triangle_count()
        );
        assert_eq!(partial.frame, full.frame);
        if retain {
            assert_eq!(
                partial
                    .meshes
                    .iter()
                    .map(|m| format!("{m:?}"))
                    .collect::<Vec<_>>(),
                sink.payloads
            );
        } else {
            assert!(partial.meshes.is_empty());
        }
    }
}

/// Security finding acf_8d4e6f00fe2504cb1ed1f0782585637f: a request already
/// cancelled by its transport must not scan the model or mesh it, while the
/// same source stays processable by a fresh request.
#[test]
fn cancelled_native_request_stops_without_poisoning_the_source() {
    use std::sync::atomic::AtomicBool;

    let content = load("../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    let cancel = Arc::new(AtomicBool::new(true));
    let stopped = process(
        &content,
        &ProcessingRequest::full_pass().cancel(cancel),
        &mut (),
    );
    assert!(stopped.meshes.is_empty());
    assert_eq!(stopped.metadata.entity_count, 0, "a cancelled request scanned the model");
    assert_eq!(stopped.metadata.geometry_entity_count, 0);

    let fresh = process(&content, &ProcessingRequest::full_pass(), &mut ());
    assert!(!fresh.meshes.is_empty());
    assert!(fresh.metadata.entity_count > 0);
}

/// A chunk cancelled while it runs stops meshing remaining elements and is
/// dropped whole, so nothing it meshed may reach the result: its instanced
/// occurrences must not come back as orphan meshes (#13611).
#[test]
fn a_chunk_cancelled_mid_run_leaves_no_orphan_instances() {
    use ifc_lite_processing::{FrameEvent, MeshData, ProcessingSink, ProductGeometryAudit};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    #[derive(Default)]
    struct Sink { audit: ProductGeometryAudit, frames: usize, batches: usize }
    impl ProcessingSink for Sink {
        fn product_geometry_audit(&self) -> Option<ProductGeometryAudit> { Some(self.audit.clone()) }
        fn on_frame(&mut self, _: &FrameEvent) { self.frames += 1; }
        fn on_batch(&mut self, _: &[MeshData], _: usize, _: usize) { self.batches += 1; }
    }

    let content = load("../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    // One worker, so the chunk is usually still running when the cancel lands.
    let pool = rayon::ThreadPoolBuilder::new().num_threads(1).build().unwrap();
    let attempt = || pool.install(|| {
        let mut sink = Sink::default();
        let cancel = Arc::new(AtomicBool::new(false));
        let (audit, flag) = (sink.audit.clone(), cancel.clone());
        // Raise the cancel once product #59, mid-chunk, has been meshed.
        let canceller = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            while audit.require_complete(59).is_err_and(|e| e.contains("no completed")) {
                assert!(Instant::now() < deadline, "product #59 was never meshed");
                std::thread::yield_now();
            }
            flag.store(true, Ordering::Release);
        });
        let request = ProcessingRequest::full_pass().instancing(true).cancel(cancel);
        let partial = process(&content, &request, &mut sink);
        canceller.join().unwrap();
        (sink, partial)
    });
    // A canceller descheduled past the chunk's end loses the race (either the
    // chunk emits whole, or the cancel lands after the last product #472 has
    // already been meshed); require an attempt where the pass actually skipped
    // remaining work mid-chunk rather than merely dropping the chunk at the end.
    let (sink, partial) = (0..50)
        .map(|_| attempt())
        .find(|(sink, _)| {
            sink.batches == 0
                && sink
                    .audit
                    .require_complete(472)
                    .is_err_and(|e| e.contains("no completed"))
        })
        .expect("the cancel never stopped meshing before product #472 in 50 attempts");
    assert_eq!(sink.frames, 1);
    assert!(partial.meshes.is_empty(), "{} orphan meshes", partial.meshes.len());
    assert!(partial.instances.is_empty());
}

/// A pass cancelled before meshing must not resolve the finish join, which is
/// model-sized work the cancelled pass would only throw away (#13611).
#[test]
fn a_cancelled_pass_skips_the_finish_join() {
    use ifc_lite_processing::{FrameEvent, ProcessingSink};
    use std::fmt::Write;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    struct CancelAtFrame(Option<Arc<AtomicBool>>, Option<Instant>);
    impl ProcessingSink for CancelAtFrame {
        fn on_frame(&mut self, _: &FrameEvent) {
            self.1 = Some(Instant::now());
            if let Some(cancel) = &self.0 { cancel.store(true, Ordering::Release); }
        }
    }
    let fixture = load("../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    let mut model = String::from_utf8(fixture).unwrap().split("ENDSEC;\nEND-ISO").next().unwrap().to_string();
    model.push_str("#501=IFCSURFACESTYLE($,.BOTH.,(#502));\n#502=IFCSURFACESTYLERENDERING(#503,$,$,$,$,$,IFCNORMALISEDRATIOMEASURE(0.75),$,.NOTDEFINED.);\n#503=IFCCOLOURRGB($,0.5,0.5,0.5);\n");
    for id in 1000..61000 { writeln!(model, "#{id}=IFCSTYLEDITEM(#12,(#501),$);").unwrap(); }
    model.push_str("ENDSEC;\nEND-ISO-10303-21;\n");

    // How long the pass runs after its frame, finishes on, with or without a cancel.
    let after_frame = |cancel: Option<Arc<AtomicBool>>| -> Duration {
        let mut request = ProcessingRequest::full_pass();
        let features = request.features.finishes(true);
        request = request.features(features);
        if let Some(cancel) = &cancel { request = request.cancel(cancel.clone()); }
        let mut sink = CancelAtFrame(cancel, None);
        process(model.as_bytes(), &request, &mut sink);
        sink.1.expect("the pass announced a frame").elapsed()
    };
    let complete = after_frame(None);
    let cancelled = after_frame(Some(Arc::new(AtomicBool::new(false))));
    assert!(cancelled * 4 < complete, "the cancelled pass ran {cancelled:?} past its frame; a complete one {complete:?}");
}
