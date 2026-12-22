// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::bvh::Bvh;

fn next_rand(state: &mut u64) -> f32 {
    *state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    let bits = ((*state >> 33) as u32) as f32 / (u32::MAX as f32);
    bits * 200.0 - 100.0
}

#[test]
fn tri_bvh_matches_bvh_ordered_aabb_and_ray_hits() {
    let mut rng = 0x1234_5678_9abc_def0u64;
    let mut tri_boxes: Vec<[f32; 6]> = Vec::with_capacity(200);
    let mut wide_items: Vec<(u32, Aabb)> = Vec::with_capacity(200);

    for i in 0..180u32 {
        let mut lo = [0.0f32; 3];
        let mut hi = [0.0f32; 3];
        for a in 0..3 {
            let v0 = next_rand(&mut rng);
            let v1 = next_rand(&mut rng);
            lo[a] = if v0 < v1 { v0 } else { v1 };
            hi[a] = if v0 > v1 { v0 } else { v1 };
        }
        // Inject tied centers and signed zeros
        if i % 15 == 0 {
            lo = [-0.0, 0.0, -0.0];
            hi = [0.0, -0.0, 0.0];
        }
        let a = Aabb::new([lo[0] as f64, lo[1] as f64, lo[2] as f64], [hi[0] as f64, hi[1] as f64, hi[2] as f64]);
        tri_boxes.push([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]);
        wide_items.push((i, a));
    }
    // Inject poisoned NaN leaves and boundary boxes
    for i in 180..200u32 {
        let b = if i % 2 == 0 { [f32::NAN, 0.0, 0.0, f32::NAN, 1.0, 1.0] } else { [10.0; 6] };
        tri_boxes.push(b);
        wide_items.push((i, Aabb::new([b[0] as f64, b[1] as f64, b[2] as f64], [b[3] as f64, b[4] as f64, b[5] as f64])));
    }

    let mut scratch = Vec::new();
    let compact = TriBvh::build_with_scratch(&tri_boxes, &mut scratch);
    let wide = Bvh::build(&wide_items);
    assert!(compact.mem_bytes() < wide.mem_bytes());

    let mut out = Vec::new();
    for _ in 0..100 {
        let mut qmin = [0.0f64; 3];
        let mut qmax = [0.0f64; 3];
        for a in 0..3 {
            let v0 = next_rand(&mut rng) as f64;
            let v1 = next_rand(&mut rng) as f64;
            qmin[a] = v0.min(v1);
            qmax[a] = v0.max(v1);
        }
        let q = Aabb::new(qmin, qmax);
        out.clear();
        compact.query_aabb_into(&q, &mut out);
        assert_eq!(out, wide.query_aabb(&q), "AABB hit order mismatch");
    }

    // Raycast parity including parallel ±0 directions & exact boundary origins
    let dirs = [
        [0.3333333333333333, 0.5773502691896257, 0.7453559924999299],
        [1.0, 0.0, -0.0], [-0.0, -1.0, 0.0], [0.0, -0.0, 1.0],
        [-0.5, 0.5, -0.7071067811865475],
    ];
    let origins = [
        [0.0, 0.0, 0.0], [-0.0, 0.0, -0.0], [10.0, 10.0, 10.0],
        [-50.0, -25.0, 12.5], [50.0, 50.0, 50.0],
    ];
    for &origin in &origins {
        for &dir in &dirs {
            out.clear();
            compact.raycast_into(origin, dir, &mut out);
            assert_eq!(out, wide.raycast(origin, dir), "raycast hit order mismatch");
        }
    }
}

#[test]
fn dual_bvh_collect_matches_per_triangle_query() {
    let mut rng = 0xfeed_face_cafe_babe_u64;
    let mut make_boxes = |n: usize, offset: [f32; 3]| -> Vec<[f32; 6]> {
        let mut boxes = Vec::with_capacity(n);
        for i in 0..n {
            if i == n - 1 {
                boxes.push([f32::NAN, 0.0, 0.0, f32::NAN, 1.0, 1.0]);
                continue;
            }
            let cx = (i as f32) * 0.05 + offset[0];
            let cy = (i as f32) * 0.05 + offset[1];
            let cz = next_rand(&mut rng) * 0.01 + offset[2];
            boxes.push([cx - 0.1, cy - 0.1, cz - 0.1, cx + 0.1, cy + 0.1, cz + 0.1]);
        }
        boxes
    };
    let mut scratch = Vec::new();
    let boxes_a = make_boxes(140, [0.0, 0.0, 0.0]);
    let bvh_a = TriBvh::build_with_scratch(&boxes_a, &mut scratch);

    for &(offset, margin) in &[
        ([0.8, -0.8, 0.0], 0.002_f64),   // parallel disjoint diagonals (0 hits)
        ([0.15, -0.15, 0.0], 0.002_f64), // partial overlap
        ([0.0, 0.0, 0.202], 0.002_f64),  // exact boundary touch
        ([0.0, 0.0, 0.0], 0.05_f64),     // heavy overlap with clearance
    ] {
        let boxes_b = make_boxes(160, offset);
        let bvh_b = TriBvh::build_with_scratch(&boxes_b, &mut scratch);
        let mut dual = Vec::new();
        bvh_a.collect_overlapping_small_tris(&bvh_b, margin, &mut dual);
        // #14308: the narrow phase consumes these IDs directly, in order.
        // Sorting or deduplicating here would hide extra contact samples.

        let mut brute = Vec::new();
        let mut hits = Vec::new();
        for (ts, b) in boxes_a.iter().enumerate() {
            hits.clear();
            let q = Aabb::new(
                [b[0] as f64, b[1] as f64, b[2] as f64],
                [b[3] as f64, b[4] as f64, b[5] as f64],
            ).inflate(margin);
            bvh_b.query_aabb_into(&q, &mut hits);
            if !hits.is_empty() {
                brute.push(ts as u32);
            }
        }
        assert_eq!(dual, brute, "dual-BVH mismatch for offset={offset:?} margin={margin}");
    }
}

/// #14308: one triangle overlaps two leaf boxes, but only one of those
/// triangles crosses it. A duplicate visit would count its contact twice.
#[test]
fn dual_bvh_visits_each_crossing_once_in_input_order() {
    use crate::narrow_scan::scan_triangle_pairs;
    use crate::tri_mesh::{TriMesh, TriMeshScratch};

    fn meshes(points: [[f32; 3]; 6]) -> (TriMesh, TriMesh) {
        let xyz = points.as_flattened().to_vec();
        let indices = vec![0, 1, 2, 3, 4, 5];
        let wide = TriMesh::new(xyz.iter().copied().map(f64::from).collect(), indices.clone());
        let compact = TriMesh::from_flat_f32(
            xyz.into(), 0, 18, indices.into(), 0, 6, &mut TriMeshScratch::default(),
        );
        (wide, compact)
    }

    // Put the right triangle first. Spatial traversal visits the left one first.
    let (small, compact_small) = meshes([
        [4., 0., 0.], [6., 0., 0.], [4., 2., 0.],
        [0., 0., 0.], [2., 0., 0.], [0., 2., 0.],
    ]);
    // The second leaf spans x=1..5.5, but at z=0 it starts at x=3.25.
    let (large, compact_large) = meshes([
        [0.5, -1., -5.], [0.5, 4., -5.], [0.5, 0.5, 5.],
        [1., 0.5, -5.], [5.5, 0.5, -5.], [5.5, 0.5, 5.],
    ]);
    let scan = |a: &TriMesh, b: &TriMesh| {
        scan_triangle_pairs(a, b, [0.; 3], [0.5, -1., -5.], false, 0., 0.)
    };
    let reference = scan(&small, &large);
    let actual = scan(&compact_small, &compact_large);
    assert_eq!(reference.contact_n, 2);
    // Each crossing contributes the midpoint of its two triangle centroids.
    assert!((reference.contact_sum[0] / 2.0 - 59.0 / 24.0).abs() < 1e-12);
    assert_eq!(actual.contact_n, reference.contact_n);
    assert_eq!(actual.contact_sum, reference.contact_sum);
    let mut ids = Vec::new();
    assert!(compact_small.collect_overlapping_tris(&compact_large, 0., &mut ids));
    assert_eq!(ids, [0, 1]);
}

#[test]
fn plane_separation_and_dop_never_falsely_reject_within_margin() {
    use crate::mesh_geom::DopSlabs;
    use crate::triangle::{tri_tri_distance, tri_tri_plane_separated};
    let a = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    for &(z, lim, expect_sep) in &[
        (0.0, 0.002, false), (0.0019, 0.002, false), (0.002, 0.002, false),
        (0.01, 0.002, true), (-0.05, 0.002, true),
    ] {
        let b = [[0.0, 0.0, z], [1.0, 0.0, z], [0.0, 1.0, z]];
        let sep = tri_tri_plane_separated(a[0], a[1], a[2], b[0], b[1], b[2], lim);
        let (dist, _, _) = tri_tri_distance(a[0], a[1], a[2], b[0], b[1], b[2]);
        assert_eq!(sep, expect_sep, "z={z} lim={lim} dist={dist}");
        if sep { assert!(dist > lim, "false plane rejection at dist={dist} <= lim={lim}"); }
    }
    let da = DopSlabs::from_f32(&[0.5, 0.8, 2.7, 5.2, 5.5, 2.9]);
    let db = DopSlabs::from_f32(&[1.4, 0.5, 2.7, 5.5, 4.6, 2.9]);
    assert!(da.separated_from(&db, 0.002));
    assert!(!da.separated_from(&db, 1.0));
}
