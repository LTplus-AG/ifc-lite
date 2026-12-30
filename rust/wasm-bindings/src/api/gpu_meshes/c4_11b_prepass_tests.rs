// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use ifc_lite_core::EntityScanner;

// #7782 C4-11b: metadata must share the live table, then release its lease so
// scanning can resume. A duplicate AFTER meta must win in the exported columns.
#[test]
fn c4_11b_metadata_shares_index_and_scan_resumes_with_complete_last_record_wins() {
    let source = b"DATA;#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCDIRECTION((1.,0.,0.));#1=IFCCARTESIANPOINT((2.,0.,0.));ENDSEC;";
    let mut index = SerialIndex::new(5_000_000);
    let mut scanner = EntityScanner::new(source);
    let (id, _, start, end) = scanner.next_entity().unwrap();
    index.insert(id, start, end);
    {
        let mut decoder = index.decoder(source);
        assert_eq!(
            Arc::strong_count(&index.0),
            2,
            "metadata must lease the scan's table"
        );
        assert!(decoder.decode_by_id(1).is_ok());
    }
    while let Some((id, _, start, end)) = scanner.next_entity() {
        index.insert(id, start, end);
    }
    let actual = index.into_columns().unwrap();
    let expected = ColumnarEntityIndex::from_scan(source).unwrap();
    assert_eq!(actual.ids(), &[1, 2]);
    assert_eq!(actual.ids(), expected.ids());
    assert_eq!(actual.starts(), expected.starts());
    assert_eq!(actual.lengths(), expected.lengths());
    let last = source.windows(4).rposition(|s| s == b"#1=I").unwrap();
    assert_eq!(actual.starts()[0] as usize, last);
}

// #7782: observe the actual scan callback, not just the trigger helper. A
// large scan must emit with a genuinely partial index; a small scan emits
// once with the complete index. Both must finish with every tail record.
#[test]
fn c4_11b_mid_scan_meta_leases_a_partial_index_and_tail_meta_a_complete_one() {
    use ifc_lite_core::UnitScales;
    use ifc_lite_processing::stream_meta::MetaMode;
    for jobs in [10, 61] {
        // #14634: both metadata paths must retain the project's distinct
        // length and angle scales when they finish scanning the tail.
        let mut source = String::from(
            "DATA;\n\
             #9001=IFCPROJECT('0000000000000000009001',$,'Project',$,$,$,$,$,#9002);\n\
             #9002=IFCUNITASSIGNMENT((#9003,#9004));\n\
             #9003=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);\n\
             #9004=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);\n",
        );
        for id in 1..=jobs {
            source.push_str(&format!("#{id}=IFCWALL('wall',$,$,$,$,$,#9998,$,$);\n"));
        }
        source.push_str("#9999=IFCDIRECTION((1.,0.,0.));ENDSEC;");
        let bytes = source.as_bytes();
        let mut calls = 0;
        let scan = super::super::prepass_scan::scan_serial(
            bytes,
            &Default::default(),
            false,
            |discovery, decoder, mode| {
                calls += 1;
                if jobs > 50 {
                    assert!(matches!(mode, MetaMode::StreamingPartial { .. }));
                    assert_eq!(discovery.buffered_jobs.len(), 50);
                    assert!(
                        decoder.decode_by_id(9999).is_err(),
                        "tail cannot already be scanned"
                    );
                } else {
                    assert!(matches!(mode, MetaMode::SmallFileSingle));
                    assert!(decoder.decode_by_id(9999).is_ok());
                }
                Ok(UnitScales::resolve(bytes, discovery.project_id, decoder))
            },
        )
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(
            scan.first_scales,
            UnitScales {
                length_unit_scale: 0.01,
                plane_angle_to_radians: 0.001,
                project_id: Some(9001),
                length_unit_refused: None,
            }
        );
        assert_eq!(
            scan.plane_angle_to_radians,
            scan.first_scales.plane_angle_to_radians
        );
        assert_eq!(scan.discovery.total_jobs, jobs);
        let expected = ColumnarEntityIndex::from_scan(bytes).unwrap();
        assert_eq!(scan.index.ids(), expected.ids());
        assert_eq!(scan.index.starts(), expected.starts());
        assert_eq!(scan.index.lengths(), expected.lengths());
    }
}

// Native allocation measurement for the exact old/new metadata-index handoff.
// This is NOT an end-to-end timing or browser peak-memory benchmark.
#[cfg(not(target_arch = "wasm32"))]
mod allocations {
    use super::*;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    thread_local! { static COUNTS: Cell<Option<(usize, usize)>> = const { Cell::new(None) }; }
    // Live and peak bytes on this thread since `peak_live` started (#14048).
    thread_local! { static LIVE: Cell<Option<(isize, isize)>> = const { Cell::new(None) }; }
    struct Counting;
    // This installs the allocator for the entire wasm-bindings unit-test binary,
    // not just this module. Reuse it if another test needs allocation counting;
    // Rust permits only one global allocator. COUNTS enables measurement only
    // on the current test thread; all other allocations delegate to System.
    #[global_allocator]
    static ALLOCATOR: Counting = Counting;
    fn record(bytes: usize) {
        let _ = COUNTS.try_with(|c| {
            if let Some((n, size)) = c.get() {
                c.set(Some((n + 1, size + bytes)));
            }
        });
    }
    fn live(delta: isize) {
        let _ = LIVE.try_with(|c| {
            if let Some((live, peak)) = c.get() {
                c.set(Some((live + delta, peak.max(live + delta))));
            }
        });
    }
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            record(layout.size());
            live(layout.size() as isize);
            unsafe { System.alloc(layout) }
        }
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            live(-(layout.size() as isize));
            unsafe { System.dealloc(ptr, layout) }
        }
        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
            record(size);
            // A moving realloc briefly holds both blocks.
            live(size as isize);
            live(-(layout.size() as isize));
            unsafe { System.realloc(ptr, layout, size) }
        }
    }
    /// Peak bytes live on this thread while `f` runs, above its starting level.
    fn peak_live<T>(f: impl FnOnce() -> T) -> (T, usize) {
        LIVE.with(|c| c.set(Some((0, 0))));
        let result = f();
        let peak = LIVE.with(|c| c.replace(None).map_or(0, |(_, peak)| peak));
        (result, peak as usize)
    }
    fn measured<T>(f: impl FnOnce() -> T) -> (T, (usize, usize)) {
        COUNTS.with(|c| c.set(Some((0, 0))));
        let result = f();
        let counts = COUNTS.with(|c| c.replace(None).unwrap());
        (result, counts)
    }
    fn compare(name: &str, source: &[u8]) {
        let mut index = SerialIndex::new(source.len());
        let mut scanner = EntityScanner::new(source);
        while let Some((id, _, start, end)) = scanner.next_entity() {
            index.insert(id, start, end);
        }
        // C4-11a/#8259 copied only populated rows, not reserved capacity.
        let (old, before) = measured(|| {
            let snapshot = index.0.iter().map(|(&id, &span)| (id, span)).collect();
            EntityDecoder::with_index(source, snapshot)
        });
        let (new, after) = measured(|| index.decoder(source));
        assert!(after.0 < before.0 && after.1 < before.1);
        println!(
            "C4_11B_ALLOC {name} rows={} before={before:?} after={after:?}",
            index.0.len()
        );
        drop((old, new));
        let actual = index.into_columns().unwrap();
        let expected = ColumnarEntityIndex::from_scan(source).unwrap();
        assert_eq!(actual.ids(), expected.ids());
        assert_eq!(actual.starts(), expected.starts());
        assert_eq!(actual.lengths(), expected.lengths());
    }
    #[test]
    fn c4_11b_metadata_handoff_allocations() {
        compare(
            "bare-type-map",
            include_bytes!("../../../../processing/tests/fixtures/c4_bare_type_map_7782.ifc"),
        );
        compare(
            "list-type-map",
            include_bytes!("../../../../processing/tests/fixtures/c4_type_geometry_modes_7782.ifc"),
        );
        for name in ["AC20-FZK-Haus.ifc", "duplex.ifc"] {
            if let Some(bytes) = ifc_lite_testkit::fixture_bytes(&format!("ara3d/{name}")) {
                compare(name, &bytes);
            }
        }
    }

    /// #14048: alignment overlays stream, parsing, sampling and dropping one
    /// curve at a time. 200 alignments sharing one 5,000-point axis must peak at
    /// about one parsed curve plus the growing output buffer, not hold all 200
    /// parsed curves (~100 MiB) until the scan ends. Lives here because this
    /// module owns the unit-test binary's only global allocator.
    #[cfg(feature = "core")]
    #[test]
    fn issue_14048_alignment_extraction_streams_one_curve_at_a_time() {
        let mut content = String::from("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X1'));\nENDSEC;\nDATA;\n");
        for i in 0..5_000 {
            content.push_str(&format!("#{}=IFCCARTESIANPOINT(({i}.,{}.,0.));\n", i + 1, i % 2));
        }
        let points: Vec<String> = (1..=5_000).map(|i| format!("#{i}")).collect();
        content.push_str(&format!("#6000=IFCPOLYLINE(({}));\n", points.join(",")));
        for i in 0..200 {
            content.push_str(&format!("#{}=IFCALIGNMENT('{i:022}',$,'A',$,$,$,$,#6000,$);\n", 7_000 + i));
        }
        content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        let frame = Some(ifc_lite_processing::MeshFrame::RawIfc);
        let (verts, peak) = peak_live(|| crate::api::alignment_lines::extract_alignment_line_vertices(&content, frame));
        assert!(!verts.is_empty());
        let output = verts.capacity() * std::mem::size_of::<f32>();
        assert!(peak < 2 * output + (16 << 20), "peak {peak} B for a {output} B output buffer");
    }
}
