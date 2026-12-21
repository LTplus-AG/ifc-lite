/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use super::*;
fn request(coverage: Vec<[[f64; 2]; 3]>) -> TerrainClipRequest {
    // The fourth channel is 10 + 3x - 2z, so it cannot be mistaken for the elevation.
    TerrainClipRequest { vertices: vec![vec![0., 0., 0., 10.], vec![2., 2., 0., 16.], vec![2., 4., 2., 12.], vec![0., 2., 2., 6.]],
        indices: vec![0, 1, 2, 0, 2, 3], coverage }
}
fn surface_area(result: &TerrainClipResult) -> f64 {
    result.indices.chunks_exact(3).map(|t| area(&t.iter().map(|&i| result.vertices[i].clone()).collect::<Vec<_>>()) / 2.).sum()
}
// P3 invariant: subtraction follows received triangles, retaining the uncovered
// half of a rectangle and interpolating elevation and arbitrary channels.
#[test]
fn received_triangle_does_not_erase_its_bounding_rectangle() {
    let result = clip_terrain(request(vec![[[0., 0.], [2., 0.], [0., 2.]]])).unwrap();
    assert!((surface_area(&result) - 2.).abs() < 1e-12);
    for p in result.vertices { assert!((p[1] - p[0] - p[2]).abs() < 1e-12); assert!((p[3] - (10. + 3. * p[0] - 2. * p[2])).abs() < 1e-12); }
}
#[test]
fn winding_and_overlapping_received_triangles_do_not_change_union() {
    let clockwise = clip_terrain(request(vec![[[0., 2.], [2., 0.], [0., 0.]]])).unwrap();
    assert!((surface_area(&clockwise) - 2.).abs() < 1e-12);
    let result = clip_terrain(request(vec![[[0., 2.], [2., 0.], [0., 0.]], [[0., 0.], [2., 0.], [0., 2.]]])).unwrap();
    assert!((surface_area(&result) - 2.).abs() < 1e-12);
}
#[test]
fn absent_coverage_and_vertical_skirts_retain_baseline() {
    for masks in [vec![], vec![[[0., 0.], [0., 0.], [0., 2.]]]] {
        assert_eq!(surface_area(&clip_terrain(request(masks)).unwrap()), 4.);
    }
}
#[test]
fn complete_received_surface_removes_only_baseline() {
    let result = clip_terrain(request(vec![[[0., 0.], [2., 0.], [2., 2.]], [[0., 0.], [2., 2.], [0., 2.]]])).unwrap();
    assert!(result.indices.is_empty());
}
#[test]
fn invalid_geometry_refuses_atomic_result() {
    let mut r = request(vec![]); r.indices.push(0); assert!(clip_terrain(r).is_err());
    let mut r = request(vec![]); r.vertices[0][0] = f64::NAN; assert!(clip_terrain(r).is_err());
    let mut r = request(vec![]); r.indices[0] = 999; assert!(clip_terrain(r).is_err());
}

#[test]
fn large_shared_render_origin_does_not_cancel_small_triangle_areas() {
    let mut r = request(vec![[[1e9, 1e9], [1e9 + 2., 1e9], [1e9, 1e9 + 2.]]]);
    for p in &mut r.vertices { p[0] += 1e9; p[2] += 1e9; }
    assert_eq!(surface_area(&clip_terrain(r).unwrap()), 2.);
}
