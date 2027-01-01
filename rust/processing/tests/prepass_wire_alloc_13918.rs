// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #13918: verify that `flat_voids` sorts compact `u32` host keys (`4 * N` bytes)
//! rather than `(&u32, &Vec<u32>)` pointer pairs (`2 * size_of::<usize>() * N`
//! bytes), and that style finalization preserves ascending IDs, geometry-first
//! tie-breaking, byte-identical colours/finishes, and compact `u32` geometry
//! indexing without extra proportional scratch.

use ifc_lite_core::EntityDecoder;
use ifc_lite_processing::flat_styles_rgba8_from_geometry_columns;
use ifc_lite_processing::prepass::{
    flat_styles_rgba8, flat_styles_with_finishes, flat_voids, ResolvedPrepass,
};
use ifc_lite_processing::style::{GeometryStyleInfo, SpecularMaterial};
use rustc_hash::FxHashMap;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct ThreadTrackingAlloc;

thread_local! {
    static TRACKING: Cell<bool> = const { Cell::new(false) };
    static MAX_REQUEST: Cell<usize> = const { Cell::new(0) };
    static REQUEST_COUNT: Cell<usize> = const { Cell::new(0) };
}

fn record_request(bytes: usize) {
    let _ = TRACKING.try_with(|active| {
        if active.get() {
            let _ = MAX_REQUEST.try_with(|max| {
                if bytes > max.get() {
                    max.set(bytes);
                }
            });
            let _ = REQUEST_COUNT.try_with(|count| {
                count.set(count.get().saturating_add(1));
            });
        }
    });
}

#[global_allocator]
static ALLOC: ThreadTrackingAlloc = ThreadTrackingAlloc;

unsafe impl GlobalAlloc for ThreadTrackingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        record_request(layout.size());
        System.alloc(layout)
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        record_request(layout.size());
        System.alloc_zeroed(layout)
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        record_request(new_size);
        System.realloc(ptr, layout, new_size)
    }
}

struct TrackGuard;

impl TrackGuard {
    fn start() -> Self {
        MAX_REQUEST.with(|max| max.set(0));
        REQUEST_COUNT.with(|count| count.set(0));
        TRACKING.with(|active| active.set(true));
        Self
    }

    fn finish(self) -> (usize, usize) {
        TRACKING.with(|active| active.set(false));
        let stats = (MAX_REQUEST.with(Cell::get), REQUEST_COUNT.with(Cell::get));
        std::mem::forget(self);
        stats
    }
}

impl Drop for TrackGuard {
    fn drop(&mut self) {
        TRACKING.with(|active| active.set(false));
    }
}

fn track_thread_allocs<T>(f: impl FnOnce() -> T) -> (T, usize, usize) {
    let guard = TrackGuard::start();
    let out = f();
    let (max_request, request_count) = guard.finish();
    (out, max_request, request_count)
}

#[test]
fn flat_voids_uses_compact_u32_key_sort_allocation() {
    const N: usize = 65_536;
    const MASK: u32 = (N as u32) - 1;
    let mut void_index: FxHashMap<u32, Vec<u32>> =
        FxHashMap::with_capacity_and_hasher(N, Default::default());
    for i in 0..N {
        // Odd multiplier mod 2^16 is a bijection over 0..N, giving shuffled host IDs.
        let perm = (i as u32).wrapping_mul(26_543).wrapping_add(17) & MASK;
        let host_id = perm * 2 + 100;
        let opening_id = host_id ^ 0x5A5A_0001;
        void_index.insert(host_id, vec![opening_id]);
    }
    assert_eq!(void_index.len(), N);

    let ((keys, counts, values), max_request, request_count) =
        track_thread_allocs(|| flat_voids(&void_index));

    assert_eq!(keys.len(), N);
    assert_eq!(counts.len(), N);
    assert_eq!(values.len(), N);
    for (i, ((&key, &count), &val)) in keys.iter().zip(&counts).zip(&values).enumerate() {
        let expected_host = (i as u32) * 2 + 100;
        assert_eq!(
            key, expected_host,
            "host key at {i} must be strictly ascending"
        );
        assert_eq!(count, 1, "each host has exactly one opening");
        assert_eq!(
            val,
            expected_host ^ 0x5A5A_0001,
            "opening at {i} must stay paired with host {expected_host}"
        );
    }

    assert!(
        request_count > 0,
        "thread-scoped allocator tracker must observe flat_voids allocations"
    );
    assert!(
        max_request <= 6 * N,
        "largest single allocation during flat_voids was {max_request} B, exceeding 6*N ({} B);          compact u32 key sort peaks at 4*N ({} B), whereas sorting (&u32, &Vec<u32>) pairs          requests 2*size_of::<usize>()*N ({} B)",
        6 * N,
        4 * N,
        2 * std::mem::size_of::<usize>() * N,
    );
}

#[test]
fn style_finalization_all_paths_preserve_order_precedence_and_compact_allocs() {
    const G: usize = 4_096;
    const MASK: u32 = (G as u32) - 1;
    let mut geom_ids = Vec::with_capacity(G);
    let mut geom_colors = Vec::with_capacity(G * 4);
    let mut serial_geom = ResolvedPrepass::default();
    for i in 0..G {
        let perm = (i as u32).wrapping_mul(1_237).wrapping_add(11) & MASK;
        let id = perm * 3 + 50;
        let rgba = [
            ((id & 0xFF) as f32) / 255.0,
            (((id >> 8) & 0xFF) as f32) / 255.0,
            0.5,
            1.0,
        ];
        geom_ids.push(id);
        geom_colors.extend_from_slice(&rgba);
        serial_geom
            .geometry_style_index
            .insert(id, GeometryStyleInfo::from_color(rgba));
    }

    let empty = ResolvedPrepass::default();
    let mut decoder = EntityDecoder::new(b"");
    let ((g_ids, g_rgba), max_geom_req, geom_req_count) = track_thread_allocs(|| {
        flat_styles_rgba8_from_geometry_columns(&geom_ids, &geom_colors, &empty, &mut decoder)
    });
    assert!(geom_req_count > 0);
    assert!(
        max_geom_req <= 6 * G,
        "geometry-only style finalize largest allocation was {max_geom_req} B (> 6*G = {} B);          compact u32 geometry order must stay at 4*G ({} B)",
        6 * G,
        4 * G,
    );
    let (sg_ids, sg_rgba) = flat_styles_rgba8(&serial_geom, &mut decoder);
    assert_eq!(
        (&g_ids, &g_rgba),
        (&sg_ids, &sg_rgba),
        "geometry-only column finalize must be byte-identical to serial flatten"
    );
    assert!(
        g_ids.windows(2).all(|w| w[0] < w[1]),
        "geometry-only ids must be strictly ascending"
    );

    // Overlay-only
    let mut overlay_only = ResolvedPrepass::default();
    overlay_only
        .indexed_colour_index
        .insert(300, [1.0, 0.0, 0.0, 1.0]);
    overlay_only
        .indexed_colour_index
        .insert(10, [0.0, 1.0, 0.0, 1.0]);
    overlay_only
        .element_material_colors
        .insert(300, vec![[0.0, 0.0, 1.0, 1.0]]);
    overlay_only
        .element_material_colors
        .insert(200, vec![[0.2, 0.4, 0.6, 1.0]]);
    let (o_ids, o_rgba) =
        flat_styles_rgba8_from_geometry_columns(&[], &[], &overlay_only, &mut decoder);
    let (so_ids, so_rgba) = flat_styles_rgba8(&overlay_only, &mut decoder);
    assert_eq!((&o_ids, &o_rgba), (&so_ids, &so_rgba));
    assert_eq!(o_ids, [10, 200, 300]);
    assert_eq!(
        &o_rgba[8..12],
        &[255, 0, 0, 255],
        "indexed colour beats material fallback"
    );

    // Mixed with ties + serial finishes parity
    let mix_ids = [300, 150];
    let mix_colors = [0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 1.0];
    let (m_ids, m_rgba) =
        flat_styles_rgba8_from_geometry_columns(&mix_ids, &mix_colors, &overlay_only, &mut decoder);
    let mut serial_mixed = ResolvedPrepass {
        indexed_colour_index: overlay_only.indexed_colour_index.clone(),
        element_material_colors: overlay_only.element_material_colors.clone(),
        ..Default::default()
    };
    serial_mixed
        .geometry_style_index
        .insert(300, GeometryStyleInfo::from_color([0.0, 1.0, 1.0, 1.0]));
    serial_mixed
        .geometry_style_index
        .insert(150, GeometryStyleInfo::from_color([1.0, 1.0, 0.0, 1.0]));
    let mut finishes: FxHashMap<u32, SpecularMaterial> = FxHashMap::default();
    finishes.insert(
        300,
        SpecularMaterial {
            metallic: Some(0.8),
            roughness: Some(0.2),
        },
    );
    let (s_ids, s_rgba, s_fin) = flat_styles_with_finishes(&serial_mixed, &finishes, &mut decoder);
    assert_eq!((&m_ids, &m_rgba), (&s_ids, &s_rgba));
    assert_eq!(s_ids, [10, 150, 200, 300]);
    assert_eq!(
        &s_rgba[12..16],
        &[0, 255, 255, 255],
        "geometry wins tie at id 300"
    );
    assert_eq!(
        &s_fin[6..8],
        &[0.8, 0.2],
        "finish aligns with id 300 at slot 3"
    );
    assert!(s_fin[0..6].iter().all(|v| v.is_nan()));
}
