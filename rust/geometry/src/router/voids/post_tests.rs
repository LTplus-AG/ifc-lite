// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::ClippingProcessor;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::mesh_check::edge_multiplicity_defects;

fn tilted_unit_box(tilt_deg: f64) -> Mesh {
    let mut mesh = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    let (s, c) = tilt_deg.to_radians().sin_cos();
    for p in mesh.positions.chunks_exact_mut(3) {
        let (x, z) = (f64::from(p[0]), f64::from(p[2]));
        p[0] = (c * x + s * z) as f32;
        p[2] = (-s * x + c * z) as f32;
    }
    for n in mesh.normals.chunks_exact_mut(3) {
        let (x, z) = (f64::from(n[0]), f64::from(n[2]));
        n[0] = (c * x + s * z) as f32;
        n[2] = (-s * x + c * z) as f32;
    }
    mesh
}

#[test]
fn exact_cut_keeps_edges_that_canonicalization_would_join_10511() {
    let mut cut = Mesh::new();
    for offset in [0.0_f32, 2.0e-5, 4.0e-5] {
        cut.positions
            .extend_from_slice(&[0.0, offset, 0.0, 4.0, offset, 0.0, 0.0, offset, 0.1]);
    }
    cut.indices.extend(0..9);
    assert_eq!(edge_multiplicity_defects(&cut).over_used, 0);
    let rebuilt = crate::facet_weld::canonicalize_cut_vertices(&cut, None).unwrap();
    assert!(edge_multiplicity_defects(&rebuilt).over_used > 0);

    let execution = Execution::new(Default::default());
    let clipper = ClippingProcessor::new();
    let context = VoidContext {
        openings: vec![],
        merged_openings: vec![],
        param: None,
        bool2d: None,
    };
    let result = finish(
        cut.clone(),
        PostContext {
            execution: &execution,
            kernel_failures: execution.capture_failures(&clipper, 1),
            ctx: &context,
            element_id: 1,
            tris_before: 3,
            host_bounds_capture: ((-1.0, -1.0, -1.0), (5.0, 1.0, 1.0)),
            wall_min: Point3::new(-1.0, -1.0, -1.0),
            wall_max: Point3::new(5.0, 1.0, 1.0),
            original_host: &cut,
            host_mutated: false,
            pocket_host: false,
        },
    );
    assert_eq!(result.positions, cut.positions);
    assert_eq!(result.indices, cut.indices);
}

#[test]
fn fast_gates_skip_level_vertical_and_closed_meshes_15128() {
    let level = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    assert!(!has_sloped_face(&level));
    assert!(!has_unbalanced_exact_edge(&level));

    // A vertical wall rotated 33° in plan has only horizontal caps and vertical
    // side faces, so `has_sloped_face` skips it without scanning `result`.
    let mut plan_rotated = level.clone();
    let (s, c) = 33.0_f64.to_radians().sin_cos();
    for p in plan_rotated.positions.chunks_exact_mut(3) {
        let (x, y) = (f64::from(p[0]), f64::from(p[1]));
        p[0] = (c * x - s * y) as f32;
        p[1] = (s * x + c * y) as f32;
    }
    for n in plan_rotated.normals.chunks_exact_mut(3) {
        let (x, y) = (f64::from(n[0]), f64::from(n[1]));
        n[0] = (c * x - s * y) as f32;
        n[1] = (s * x + c * y) as f32;
    }
    assert!(!has_sloped_face(&plan_rotated));

    let tilted = tilted_unit_box(1.0);
    assert!(has_sloped_face(&tilted));
    assert!(!has_unbalanced_exact_edge(&tilted));

    // A single open triangle has wide gaps (> 4 ulps), so `has_ulp_near_pair` skips welding.
    let mut wide_open = Mesh::new();
    wide_open
        .positions
        .extend_from_slice(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.1]);
    wide_open.indices.extend_from_slice(&[0, 1, 2]);
    assert!(has_sloped_face(&wide_open));
    assert!(has_unbalanced_exact_edge(&wide_open));
    let ledger = EdgeLedger::build(
        &wide_open,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipTriangle,
    );
    assert!(!has_ulp_near_pair(
        &ledger,
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, 1.0)
    ));
}

#[test]
fn ulp_scattered_exact_cut_closes_without_sliver_15128() {
    let host = tilted_unit_box(1.0);
    let mut cut = host.clone();
    let (perturbed_idx, orig_x) = cut
        .positions
        .chunks_exact(3)
        .enumerate()
        .max_by(|a, b| a.1[0].total_cmp(&b.1[0]))
        .map(|(i, p)| (i, p[0]))
        .expect("tilted box has vertices");
    // Perturb one shared corner copy by 2 f32 ulps inward (below any sliver aspect
    // threshold, mirroring per-bucket consolidation scatter on a tilted face).
    cut.positions[perturbed_idx * 3] = f32::from_bits(orig_x.to_bits() - 2);
    assert!(
        crate::facet_weld::canonicalize_cut_vertices(&cut, None).is_none(),
        "premise: well-shaped cut skips sliver canonicalization"
    );
    assert!(
        has_unbalanced_exact_edge(&cut),
        "premise: 2-ulp corner drift triggers fast exact-edge check"
    );
    let (mn, mx) = host.bounds();
    let execution = Execution::new(Default::default());
    let clipper = ClippingProcessor::new();
    let context = VoidContext {
        openings: vec![],
        merged_openings: vec![],
        param: None,
        bool2d: None,
    };
    let result = finish(
        cut,
        PostContext {
            execution: &execution,
            kernel_failures: execution.capture_failures(&clipper, 1),
            ctx: &context,
            element_id: 1,
            tris_before: host.triangle_count(),
            host_bounds_capture: ((mn.x, mn.y, mn.z), (mx.x, mx.y, mx.z)),
            wall_min: Point3::new(f64::from(mn.x), f64::from(mn.y), f64::from(mn.z)),
            wall_max: Point3::new(f64::from(mx.x), f64::from(mx.y), f64::from(mx.z)),
            original_host: &host,
            host_mutated: true,
            pocket_host: false,
        },
    );
    assert!(strict_closed_mesh(&result));
    assert_eq!(result.positions[perturbed_idx * 3], orig_x);
    assert!(result.plane_tags.is_none());
}

#[test]
fn ulp_weld_refuses_to_create_over_used_edges_15128() {
    let dy = f32::from_bits(1.0_f32.to_bits() + 1) - 1.0_f32;
    let mut cut = Mesh::new();
    cut.positions.extend_from_slice(&[
        // Two triangles sharing (0,0,0)-(1,0,0) in opposite directions.
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0,
        // Third triangle 1 ulp away in Y: welding would make (0,0,0)-(1,0,0) over-used.
        0.0, dy, 0.0, 1.0, dy, 0.0, 0.0, dy, 1.0,
    ]);
    cut.indices.extend(0..9);
    assert_eq!(edge_multiplicity_defects(&cut).over_used, 0);

    let out = close_ulp_seams(
        cut.clone(),
        &Mesh::new(),
        Point3::new(0.0, 0.0, -1.0),
        Point3::new(1.0, 1.0, 1.0),
    );
    assert_eq!(out.positions, cut.positions);
    assert_eq!(out.indices, cut.indices);
    assert_eq!(edge_multiplicity_defects(&out).over_used, 0);
}

#[test]
fn ulp_weld_strips_collapsed_triangle_and_stays_strict_closed_15128() {
    let host = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    let mut cut = host.clone();
    let x_ulp = f32::from_bits(1.0_f32.to_bits() - 2);
    let mut bridged_partner = None;
    for tri in cut.indices.chunks_exact(3) {
        let pts = [tri[0], tri[1], tri[2]].map(|i| {
            let b = i as usize * 3;
            [cut.positions[b], cut.positions[b + 1], cut.positions[b + 2]]
        });
        if let Some(pos) = pts.iter().position(|&p| p == [1.0, 1.0, 1.0]) {
            let next = (pos + 1) % 3;
            cut.positions[tri[pos] as usize * 3] = x_ulp;
            bridged_partner = Some(pts[next]);
            break;
        }
    }
    let partner = bridged_partner.expect("box has a triangle at (1, 1, 1)");
    // Add a 2-ulp bridging sliver (P, Q, P') that pairs P->Q and Q->P' and
    // collapses to (P, Q, P) once x_ulp welds back to 1.0.
    let base = (cut.positions.len() / 3) as u32;
    cut.positions.extend_from_slice(&[
        1.0, 1.0, 1.0, partner[0], partner[1], partner[2], x_ulp, 1.0, 1.0,
    ]);
    cut.normals
        .extend_from_slice(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
    cut.indices.extend_from_slice(&[base, base + 1, base + 2]);
    assert_eq!(cut.triangle_count(), 13);
    assert_eq!(edge_multiplicity_defects(&cut).over_used, 0);
    assert_eq!(edge_multiplicity_defects(&cut).same_direction, 0);

    let closed = close_ulp_seams(
        cut,
        &host,
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, 1.0),
    );
    assert_eq!(closed.triangle_count(), 12);
    assert!(strict_closed_mesh(&closed));
    assert!(closed.plane_tags.is_none());
}

#[test]
fn exact_cut_keeps_a_thin_plate_beside_a_cube_even_when_its_flattened_faces_pair_14988() {
    let mut cut = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
    // Fan the top from near a corner. After the 100 µm weld this
    // triggers a rebuild, but no diagonal is used by both sheets.
    let z = 4e-6;
    let mut plate = box_mesh([2.0, 0.0, 0.0], [3.0, 1.0, z]);
    let [a, b, c] = plate[2];
    let d = plate[3][2];
    let centre = [2.01, 0.02, z];
    plate.splice(2..4, [[a, b, centre], [b, c, centre], [c, d, centre], [d, a, centre]]);
    cut.merge(&tris_to_mesh(&plate));
    assert!(strict_closed_mesh(&cut));
    let flat = crate::facet_weld::canonicalize_cut_vertices(&cut, None).unwrap();
    assert!(strict_closed_mesh(&flat), "the two flat sheets still pair");
    assert!(flat.triangle_count() < cut.triangle_count());

    let execution = Execution::new(Default::default());
    let clipper = ClippingProcessor::new();
    let ctx = VoidContext { openings: vec![], merged_openings: vec![], param: None, bool2d: None };
    let result = finish(
        cut.clone(),
        PostContext {
            execution: &execution,
            kernel_failures: execution.capture_failures(&clipper, 1),
            ctx: &ctx,
            element_id: 1,
            tris_before: cut.triangle_count(),
            host_bounds_capture: ((0.0, 0.0, 0.0), (3.0, 1.0, 1.0)),
            wall_min: Point3::origin(),
            wall_max: Point3::new(3.0, 1.0, 1.0),
            original_host: &cut,
            host_mutated: true,
            pocket_host: false,
        },
    );
    assert!(strict_closed_mesh(&result));
    assert_eq!(result.triangle_count(), cut.triangle_count());
    assert!(result.positions.chunks_exact(3).any(|p| p[0] >= 2.0 && p[2] == z as f32));
}

#[test]
fn exact_cut_welds_short_seams_without_flattening_the_solid_14988() {
    // Three redundant edge splits on a thick slab. Each short edge has two
    // opposite uses, but its ends coincide at the 10 µm pitch of #14136.
    let mut slab = box_mesh([0.0; 3], [4.0, 1.0, 0.2]);
    // Put the intact end first so its corners are the cell representatives.
    slab.sort_by_key(|t| !t.iter().all(|p| p[0] == 0.0));
    let mut split = Vec::new();
    for t in slab {
        let edge = (0..3).find(|&i| {
            let (a, b) = (t[i], t[(i + 1) % 3]);
            a[0] != b[0] && a[1] == b[1] && a[2] == b[2] && (a[1] == 0.0 || a[2] == 0.0)
        });
        if let Some(i) = edge {
            let (a, b, c) = (t[i], t[(i + 1) % 3], t[(i + 2) % 3]);
            let p = [4e-6, a[1], a[2]];
            split.extend([[a, p, c], [p, b, c]]);
        } else {
            split.push(t);
        }
    }
    let cut = tris_to_mesh(&split);
    let collapsed_uses = |mesh: &Mesh| {
        let key = |i: u32| {
            let start = 3 * i as usize;
            VertexKey::GridDiv(1e-5).point([0, 1, 2].map(|k| mesh.positions[start + k]))
        };
        mesh.indices
            .chunks_exact(3)
            .map(|t| (0..3).filter(|&i| key(t[i]) == key(t[(i + 1) % 3])).count())
            .sum::<usize>()
    };
    assert!(strict_closed_mesh(&cut));
    assert_eq!(collapsed_uses(&cut), 6);

    let execution = Execution::new(Default::default());
    let clipper = ClippingProcessor::new();
    let ctx = VoidContext { openings: vec![], merged_openings: vec![], param: None, bool2d: None };
    let result = finish(
        cut.clone(),
        PostContext {
            execution: &execution,
            kernel_failures: execution.capture_failures(&clipper, 1),
            ctx: &ctx,
            element_id: 1,
            tris_before: cut.triangle_count(),
            host_bounds_capture: ((0.0, 0.0, 0.0), (4.0, 1.0, 0.2)),
            wall_min: Point3::origin(),
            wall_max: Point3::new(4.0, 1.0, 0.2),
            original_host: &cut,
            host_mutated: false,
            pocket_host: false,
        },
    );
    assert_eq!(collapsed_uses(&result), 0);
    assert!(strict_closed_mesh(&result));
    assert!((crate::mesh_check::signed_volume(&result) - 0.8).abs() < 1e-7);
}

fn finish_closed_cut(cut: &Mesh) -> Mesh {
    let execution = Execution::new(Default::default());
    let clipper = ClippingProcessor::new();
    let ctx = VoidContext { openings: vec![], merged_openings: vec![], param: None, bool2d: None };
    finish(
        cut.clone(),
        PostContext {
            execution: &execution,
            kernel_failures: execution.capture_failures(&clipper, 1),
            ctx: &ctx,
            element_id: 1,
            tris_before: cut.triangle_count(),
            host_bounds_capture: ((0.0, 0.0, 0.0), (5.0, 2.0, 1.0)),
            wall_min: Point3::origin(),
            wall_max: Point3::new(5.0, 2.0, 1.0),
            original_host: cut,
            host_mutated: false,
            pocket_host: false,
        },
    )
}

#[test]
fn exact_cut_welds_a_ring_of_short_edges_on_a_thick_slab_14988() {
    // The 4 µm band is part of one solid. Its two triangles per side
    // collapse onto the same segment, just like the rim of a plate.
    let x = 4e-6;
    let mut end = box_mesh([0.0; 3], [x, 1.0, 0.2]);
    let mut body = box_mesh([x, 0.0, 0.0], [4.0, 1.0, 0.2]);
    end.retain(|t| !t.iter().all(|p| p[0] == x));
    body.retain(|t| !t.iter().all(|p| p[0] == x));
    end.sort_by_key(|t| !t.iter().all(|p| p[0] == 0.0));
    end.extend(body);
    let cut = tris_to_mesh(&end);
    assert!(strict_closed_mesh(&cut));
    assert_eq!(cut.triangle_count(), 20);

    let result = finish_closed_cut(&cut);
    assert!(strict_closed_mesh(&result));
    assert_eq!(result.triangle_count(), 12);
    assert!((crate::mesh_check::signed_volume(&result) - 0.8).abs() < 1e-7);
}

#[test]
fn exact_cut_keeps_a_strip_touching_a_large_solid_at_one_corner_14988() {
    // Interleave the faces. Neither a stream of consecutive closed runs
    // nor grouping by shared vertices can isolate the thin solid here.
    let slab = box_mesh([0.0; 3], [4.0, 1.0, 0.2]);
    let strip = box_mesh([4.0, 1.0, 0.2], [5.0, 1.0 + 8e-6, 0.2 + 4e-6]);
    let mixed: Vec<_> = slab.into_iter().zip(strip).flat_map(|(a, b)| [a, b]).collect();
    let cut = tris_to_mesh(&mixed);
    assert!(strict_closed_mesh(&cut));
    let lost = crate::facet_weld::canonicalize_cut_vertices(&cut, None).unwrap();
    assert_eq!(lost.triangle_count(), 12);
    assert!(strict_closed_mesh(&lost));

    let result = finish_closed_cut(&cut);
    assert!(strict_closed_mesh(&result));
    assert_eq!(result.triangle_count(), 24);
    assert!(result.positions.chunks_exact(3).any(|p| p[0] == 5.0));
}
