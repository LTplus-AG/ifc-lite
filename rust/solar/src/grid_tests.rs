/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use super::{grid, grid_face, MAX_TRIANGLES, MAX_WORK};
use crate::types::Source;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

thread_local! {
    static ALLOCATION_REQUESTS: Cell<Option<usize>> = const { Cell::new(None) };
}

struct CountingAllocator;

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

fn count_allocation() {
    // The harness runs other solar tests concurrently. Count only the calling
    // test's work, and allow allocator calls during thread-local teardown.
    let _ = ALLOCATION_REQUESTS.try_with(|counter| {
        if let Some(count) = counter.get() {
            counter.set(Some(count + 1));
        }
    });
}

// SAFETY: The counter uses non-allocating thread-local storage. All allocation
// requests and deallocations are forwarded to System with the original inputs.
unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count_allocation();
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count_allocation();
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        count_allocation();
        unsafe { System.realloc(ptr, layout, size) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

fn allocation_requests<T>(run: impl FnOnce() -> T) -> (T, usize) {
    ALLOCATION_REQUESTS.set(Some(0));
    let result = run();
    let requests = ALLOCATION_REQUESTS.replace(None).unwrap();
    (result, requests)
}

fn source(triangles: Vec<f32>, receiver: bool) -> Source {
    Source {
        id: 1,
        model: "model".into(),
        guid: "roof".into(),
        name: "Roof".into(),
        triangles,
        receiver,
    }
}

fn quad(x: f32, z: f32) -> [f32; 18] {
    let a = [x, 4.0, z];
    let b = [x, 4.0, z + 1.0];
    let c = [x + 1.0, 4.0, z + 1.0];
    let d = [x + 1.0, 4.0, z];
    [a, b, c, a, c, d].concat().try_into().unwrap()
}

fn rectangular_roof(width: f32, depth: f32) -> Source {
    let mut triangles = quad(0.0, 0.0).to_vec();
    for vertex in triangles.chunks_exact_mut(3) {
        vertex[0] *= width;
        vertex[2] *= depth;
    }
    source(triangles, true)
}

#[test]
fn grids_a_commercial_roof_without_allocating_per_cell_15259() {
    let site = [rectangular_roof(64.25, 48.5)];
    let (faces, requests) = allocation_requests(|| grid(&site, 1.0).unwrap());
    let [face] = faces.as_slice() else {
        panic!("expected one plane");
    };
    assert_eq!((face.nx, face.ny), (65, 49));
    assert_eq!(face.areas.last(), Some(&0.125));
    assert!((face.areas.iter().sum::<f64>() - 64.25 * 48.5).abs() < 1e-9);
    assert!(
        requests <= face.areas.len() / 8,
        "{requests} allocation requests for {} cells",
        face.areas.len()
    );
}

#[test]
fn grids_tiled_roof_with_an_opening_using_bounded_allocations_15259() {
    let mut face = grid(&[rectangular_roof(32.0, 24.0)], 1.0).unwrap().remove(0);
    let mut polygons = Vec::new();
    let mut expected_areas: Vec<f64> = Vec::new();
    for y in 0..24 {
        for x in 0..32 {
            let opening = (14..18).contains(&x) && (10..14).contains(&y);
            expected_areas.push(if opening { 0.0 } else { 1.0 });
            if !opening {
                let (x, y) = (f64::from(x), f64::from(y));
                let [a, b, c, d] = [[x, y], [x + 1.0, y], [x + 1.0, y + 1.0], [x, y + 1.0]];
                // Opposite windings on either side of the diagonal.
                polygons.extend([[a, b, c], [d, c, a]]);
            }
        }
    }
    face.triangles.clear();
    face.triangles.reserve(polygons.len() * 6);
    let mut work = 0;
    let (result, requests) = allocation_requests(|| grid_face(&mut face, &polygons, &mut work));
    result.unwrap();
    assert!(face
        .areas
        .iter()
        .map(|area| area.to_bits())
        .eq(expected_areas.iter().map(|area| area.to_bits())));
    assert!(face.triangles.iter().eq(polygons.iter().flatten().flatten()));
    // Two bin memberships and one 3-by-3 union comparison per occupied cell.
    assert_eq!(work, (32 * 24 - 16) * 11);
    assert!(requests <= 64, "{requests} allocation requests in grid_face");
}

#[test]
fn refuses_grid_work_at_membership_and_union_charges_15259() {
    let polygons = [
        [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]],
        [[0.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
    ];
    let mut face = grid(&[rectangular_roof(1.0, 1.0)], 1.0).unwrap().remove(0);
    for (remaining, charged) in [(1, 2), (2, 11)] {
        let mut work = MAX_WORK - remaining;
        let error = grid_face(&mut face, &polygons, &mut work).unwrap_err();
        assert_eq!(
            error,
            "Solar grid has too many triangle and cell intersections."
        );
        assert_eq!(work, MAX_WORK - remaining + charged);
    }
}

#[test]
fn grids_connected_roof_with_opening_and_clips_outer_cells() {
    let mut triangles = Vec::new();
    for z in 0..3 {
        for x in 0..3 {
            if (x, z) != (1, 1) {
                triangles.extend(quad(x as f32, z as f32));
            }
        }
    }
    let faces = grid(&[source(triangles, true)], 0.5).unwrap();
    assert_eq!(faces.len(), 1);
    let face = &faces[0];
    assert_eq!(face.areas[2 * face.nx + 2], 0.0);
    assert_eq!(face.areas.iter().sum::<f64>(), 8.0);
    let clipped = grid(&[source(quad(0.0, 0.0).to_vec(), true)], 0.75).unwrap();
    assert_eq!(clipped[0].areas[3], 0.25_f64.powi(2));
}

#[test]
fn separates_disconnected_patches_and_pitched_planes_sharing_a_ridge() {
    let sloped = [1.0, 4.0, 0.0, 1.0, 4.0, 1.0, 2.0, 5.0, 0.0];
    let mut triangles = quad(0.0, 0.0).to_vec();
    triangles.extend(sloped);
    triangles.extend(quad(3.0, 0.0));
    let faces = grid(&[source(triangles, true)], 0.6).unwrap();
    let [flat, pitch, island] = faces.as_slice() else {
        panic!("expected three planes");
    };
    assert_eq!(flat.origin, [0.0, 4.0, 1.0]);
    assert!((pitch.areas.iter().sum::<f64>() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-10);
    assert_eq!(pitch.triangles.iter().copied().reduce(f64::min), Some(0.0));
    assert_eq!(island.origin[0], 3.0);
    assert_eq!(island.key, r#"["model",1,2]"#);
}

#[test]
fn ignores_blockers_and_downward_triangles_and_deduplicates_upward_triangles() {
    let down = [0.0, 3.0, 0.0, 1.0, 3.0, 0.0, 0.0, 3.0, 1.0];
    let mut triangles = quad(0.0, 0.0).to_vec();
    triangles.extend(down);
    triangles.extend(quad(0.0, 0.0));
    let faces = grid(
        &[
            source(quad(5.0, 5.0).to_vec(), false),
            source(triangles, true),
        ],
        1.0,
    )
    .unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(faces[0].areas, [1.0]);
}

#[test]
fn rejects_invalid_spacing_and_unsafe_grids_before_allocating_cells() {
    for step in [0.0, -1.0, f64::INFINITY, f64::NAN, 1e-12, f64::MIN_POSITIVE] {
        assert!(grid(&[source(quad(0.0, 0.0).to_vec(), true)], step).is_err());
    }
    let sources = [
        source(quad(0.0, 0.0).to_vec(), true),
        source(quad(1.0, 0.0).to_vec(), true),
    ];
    assert_eq!(
        grid(&sources, 0.00125).err().as_deref(),
        Some(super::CELLS_ERROR)
    );
}

#[test]
fn limits_receiver_coordinates_before_building_the_triangle_graph() {
    let triangles = vec![0.0; MAX_TRIANGLES * 9 + 1];
    assert_eq!(
        grid(&[source(triangles, true)], 1.0).err().as_deref(),
        Some("Solar grid has too many receiver triangles.")
    );
}

#[test]
fn unions_opposite_diagonals_before_measuring_each_cell() {
    let a = [0.0, 4.0, 0.0];
    let b = [0.0, 4.0, 1.0];
    let c = [1.0, 4.0, 1.0];
    let d = [1.0, 4.0, 0.0];
    let mut triangles = quad(0.0, 0.0).to_vec();
    triangles.extend([a, b, d, b, c, d].concat());
    let roof = source(triangles, true);
    let faces = grid(std::slice::from_ref(&roof), 1.0).unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(faces[0].areas, [1.0]);
    let faces = grid(&[roof], 0.75).unwrap();
    assert_eq!(faces[0].areas, [0.5625, 0.1875, 0.1875, 0.0625]);
}

#[test]
fn connects_subdivided_edges_to_the_long_edge_at_t_junctions() {
    let mut triangles = quad(0.0, 0.0).to_vec();
    for z in [0.0, 0.5] {
        let a = [1.0, 4.0, z];
        let b = [1.0, 4.0, z + 0.5];
        let c = [2.0, 4.0, z + 0.5];
        let d = [2.0, 4.0, z];
        triangles.extend([a, b, c, a, c, d].concat());
    }
    let faces = grid(&[source(triangles, true)], 0.75).unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(faces[0].areas.iter().sum::<f64>(), 2.0);
}

#[test]
fn keeps_nearby_parallel_triangles_on_their_own_plane() {
    let mut triangles = quad(0.0, 0.0).to_vec();
    let mut upper = quad(0.0, 0.0);
    for y in upper.iter_mut().skip(1).step_by(3) {
        *y += 0.00004;
    }
    triangles.extend(upper);
    let faces = grid(&[source(triangles, true)], 1.0).unwrap();
    assert_eq!(faces.len(), 2);
    assert!(faces.iter().all(|face| face.areas == [1.0]));
    assert!(faces[1].origin[1] > faces[0].origin[1]);
}

#[test]
fn rejects_truncated_receiver_instead_of_returning_partial_area() {
    // #13849
    assert!(grid(&[source(quad(0., 0.)[..17].to_vec(), true)], 0.5).is_err());
}

#[test]
fn distinct_fragments_of_one_receiver_have_unique_keys() {
    // #13849
    let sources = [
        source(quad(0., 0.).to_vec(), true),
        source(quad(3., 0.).to_vec(), true),
    ];
    let faces = grid(&sources, 1.).unwrap();
    assert_eq!(faces.len(), 2);
    assert_ne!(faces[0].key, faces[1].key);
}

#[test]
fn nested_triangles_without_shared_edges_count_once_13849() {
    let roof = source(
        vec![
            0., 0., 0., 0., 0., 4., 4., 0., 0., 1., 0., 1., 1., 0., 2., 2., 0., 1.,
        ],
        true,
    );
    let faces = grid(&[roof], 1.).unwrap();
    assert_eq!(faces.len(), 1);
    assert!((faces[0].areas.iter().sum::<f64>() - 8.).abs() < 1e-8);
}

#[test]
fn rejects_partially_invalid_geometry_13849() {
    let mut data = quad(0., 0.);
    data[13] = f32::NAN;
    assert!(grid(&[source(data.to_vec(), true)], 1.).is_err());
}

#[test]
fn joins_fragments_only_within_one_federated_receiver_13849() {
    let square = quad(0., 0.);
    let first = source(square[..9].to_vec(), true);
    let second = source(square[9..].to_vec(), true);
    let mut other = source(square[..9].to_vec(), true);
    other.model = "other".into();
    let faces = grid(&[first, other, second], 1.).unwrap();
    assert_eq!(faces.len(), 2);
    assert_eq!(faces[0].model, "model");
    assert_eq!(faces[0].areas, vec![1.]);
    assert_eq!(faces[1].model, "other");
    assert_eq!(faces[1].areas, vec![0.5]);
}

#[test]
fn collapsed_edges_do_not_connect_point_contacts_13849() {
    let triangles = vec![
        0.,0.,0., 0.,0.,0.00004, 100.,0.,0.,
        0.,0.,0., 0.,0.,-0.00004, -100.,0.,0.,
    ];
    assert_eq!(grid(&[source(triangles, true)], 1.).unwrap().len(), 2);
}

#[test]
fn shared_edge_shorter_than_weld_connects_faces_13849() {
    let triangles = vec![
        0.,0.,0., 0.,0.,0.00004, 1.,0.,0.,
        0.,0.,0.00004, 0.,0.,0., -1.,0.,0.,
    ];
    let faces = grid(&[source(triangles, true)], 1.).unwrap();
    assert_eq!(faces.len(), 1);
    assert!((faces[0].areas.iter().sum::<f64>() - 0.00004).abs() < 1e-10);
}

#[test]
fn short_t_junction_requires_positive_collinear_overlap_13849() {
    let large = [0.,0.,0., 0.,0.,1., 1.,0.,0.];
    for (x, expected) in [(0., 1), (-0.00001, 2)] {
        // Moving one endpoint off the edge leaves just a point contact.
        let small = [-1.,0.,0.5, x,0.,0.50005, 0.,0.,0.5];
        for pair in [[large, small], [small, large]] {
            let faces = grid(&[source(pair.concat(), true)], 1.).unwrap();
            assert_eq!(faces.len(), expected);
        }
    }
}

#[test]
fn divergent_edges_in_one_weld_bucket_only_touch_at_a_point_13849() {
    let a = [0.,0.,0., 0.,0.,1., 1.,0.,0.00004];
    let b = [0.,0.,0., 1.,0.,-0.00004, 0.,0.,-1.];
    for pair in [[a,b], [b,a]] {
        assert_eq!(grid(&[source(pair.concat(), true)], 1.).unwrap().len(), 2);
    }
}

#[test]
fn welds_uneven_seams_and_rounded_t_junctions_13849() {
    let mut right = quad(1., 0.);
    for p in right.chunks_exact_mut(3).filter(|p| p[0] == 1.) {
        p[0] += 0.00001 * (1. + p[2]);
    }
    let seam = [quad(0., 0.).to_vec(), right.to_vec()];
    let junction = [vec![0.,0.,0., 0.,0.,1., 1.,0.,0.7], vec![0.,0.,0., 0.3,0.,0.21, 1.,0.,0.]];
    for [a, b] in [seam, junction] {
        for pair in [[&a, &b], [&b, &a]] {
            let mesh = pair.into_iter().flatten().copied().collect();
            assert_eq!(grid(&[source(mesh, true)], 1.).unwrap().len(), 1);
        }
    }
}
