// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13918: evaluating a prebuilt serial `IfcFacetedBrep` shell must allocate
//! one output buffer pair for the whole shell rather than per-face vectors.
//! This standalone integration target survives a production-only revert and
//! measures a resource contract, not elapsed time or an assumed byte threshold.
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::program::OwnedConstructor;
use ifc_lite_geometry::{FacetedBrepProcessor, GeometryProcessor, TessellationQuality};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::fmt::Write;

struct CountingSystem;
thread_local! {
    static ENABLED: Cell<bool> = const { Cell::new(false) };
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

fn record_allocation() {
    if ENABLED.try_with(Cell::get).unwrap_or(false) {
        let _ = ALLOCATIONS.try_with(|count| count.set(count.get() + 1));
    }
}

unsafe impl GlobalAlloc for CountingSystem {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        record_allocation();
        // SAFETY: forward the allocator's original layout unchanged.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        record_allocation();
        // SAFETY: forward the allocator's original layout unchanged.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        record_allocation();
        // SAFETY: preserve pointer ownership, old layout and requested size.
        unsafe { System.realloc(pointer, layout, size) }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        // SAFETY: forward the allocation and its original layout unchanged.
        unsafe { System.dealloc(pointer, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: CountingSystem = CountingSystem;

struct Recording;
impl Drop for Recording {
    fn drop(&mut self) {
        ENABLED.with(|enabled| enabled.set(false));
    }
}

fn count_allocations<T>(work: impl FnOnce() -> T) -> (T, usize) {
    ALLOCATIONS.with(|count| count.set(0));
    ENABLED.with(|enabled| enabled.set(true));
    let recording = Recording;
    let value = std::hint::black_box(work());
    drop(recording);
    (value, ALLOCATIONS.with(Cell::get))
}

const SOLID_ID: u32 = 900_001;

fn build_simple_shell(face_count: usize, rtc: Option<(f64, f64, f64)>) -> OwnedConstructor {
    let x0 = rtc.map_or(0.0, |(x, _, _)| x);
    let mut source = String::new();
    let mut point_id = 1u32;
    let mut face_ids = Vec::with_capacity(face_count);

    for face_index in 0..face_count {
        let z = face_index as f64;
        let ring: &[(f64, f64)] = match face_index % 3 {
            0 => &[(0.0, 0.0), (2.0, 0.0), (0.0, 2.0)],
            1 => &[(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)],
            _ => &[
                (0.0, 0.0),
                (2.0, 0.0),
                (3.0, 1.0),
                (2.0, 2.0),
                (0.0, 2.0),
                (-1.0, 1.0),
            ],
        };
        let first_point = point_id;
        for &(x, y) in ring {
            let px = x0 + x;
            let _ = write!(
                source,
                "#{point_id}=IFCCARTESIANPOINT(({px:.1},{y:.1},{z:.1}));"
            );
            point_id += 1;
        }
        let base = 10_000 + face_index as u32 * 4;
        let _ = write!(source, "#{base}=IFCPOLYLOOP((");
        for offset in 0..ring.len() as u32 {
            if offset > 0 {
                source.push(',');
            }
            let id = first_point + offset;
            let _ = write!(source, "#{id}");
        }
        let bound_id = base + 1;
        let face_id = base + 2;
        let _ = write!(
            source,
            "));#{bound_id}=IFCFACEOUTERBOUND(#{base},.T.);#{face_id}=IFCFACE((#{bound_id}));"
        );
        face_ids.push(face_id);
    }

    let _ = write!(source, "#900000=IFCCLOSEDSHELL((");
    for (idx, face_id) in face_ids.iter().enumerate() {
        if idx > 0 {
            source.push(',');
        }
        let _ = write!(source, "#{face_id}");
    }
    let _ = write!(source, "));#{SOLID_ID}=IFCFACETEDBREP(#900000);");

    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(SOLID_ID).unwrap();
    FacetedBrepProcessor::new()
        .lower_owned(&entity, &mut decoder, TessellationQuality::Medium, rtc)
        .expect("FacetedBrepProcessor implements lower_owned")
        .unwrap()
}

#[test]
fn issue_13918_prebuilt_serial_shell_allocates_one_output_buffer_pair() {
    // Below PAR_FACE_THRESHOLD (64), mixing triangles, quads, and convex
    // hexagons across 1-face and 24-face shells, with and without RTC rebase.
    let cases = [
        (1usize, None, 3usize, 1usize),
        (24usize, None, 104usize, 56usize),
        (24usize, Some((8_000_000.0, 0.0, 0.0)), 104usize, 56usize),
    ];

    for (face_count, rtc, expected_vertices, expected_triangles) in cases {
        let plan = build_simple_shell(face_count, rtc);
        // Warm thread-locals and record reference output before measuring.
        let warmed = plan.clone().evaluate().unwrap();
        let (mesh, allocations) = count_allocations(|| plan.evaluate().unwrap());

        assert_eq!(mesh.positions, warmed.positions);
        assert_eq!(mesh.indices, warmed.indices);
        assert_eq!(mesh.rtc_applied, rtc.is_some());
        assert_eq!(mesh.positions.len(), expected_vertices * 3);
        assert_eq!(mesh.indices.len(), expected_triangles * 3);
        assert_eq!(mesh.positions.capacity(), mesh.positions.len());
        assert_eq!(mesh.indices.capacity(), mesh.indices.len());
        assert_eq!(
            allocations, 2,
            "serial {face_count}-face faceted BREP shell (rtc={rtc:?}) must allocate only its final positions and indices buffers"
        );
    }
}
