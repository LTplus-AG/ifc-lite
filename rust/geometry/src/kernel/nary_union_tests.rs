// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::ClippingProcessor;
use nalgebra::{Point3, Rotation3, Unit, Vector3};
use std::collections::HashMap;

/// #3917: outward-wound axis-aligned box, optionally rigidly rotated about
/// `about`. Verbatim copy of `issue_3913_sweep_tests::boxed` (itself a copy
/// of `issue_3353_nary_near_coplanar::boxed`) — each `issue_3353_*`/
/// `issue_3913_*`/`issue_3917_*` fixture keeps its own per that family's
/// documented convention, rather than sharing one across files.
fn boxed_3917(min: [f64; 3], size: [f64; 3], rot: Option<(Vector3<f64>, f64, [f64; 3])>) -> Mesh {
    let mx = [min[0] + size[0], min[1] + size[1], min[2] + size[2]];
    let c = |i: usize| -> [f64; 2] { [min[i], mx[i]] };
    let mut corners: Vec<Point3<f64>> = [
        (0, 0, 0),
        (1, 0, 0),
        (1, 1, 0),
        (0, 1, 0),
        (0, 0, 1),
        (1, 0, 1),
        (1, 1, 1),
        (0, 1, 1),
    ]
    .iter()
    .map(|&(i, j, k)| Point3::new(c(0)[i], c(1)[j], c(2)[k]))
    .collect();
    if let Some((axis, angle, about)) = rot {
        let r = Rotation3::from_axis_angle(&Unit::new_normalize(axis), angle);
        let o = Point3::new(about[0], about[1], about[2]);
        for p in corners.iter_mut() {
            *p = o + r * (*p - o);
        }
    }
    let faces: [[usize; 4]; 6] = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
        [0, 4, 7, 3],
        [1, 2, 6, 5],
    ];
    let mut m = Mesh::with_capacity(24, 36);
    for f in &faces {
        let e1 = corners[f[1]] - corners[f[0]];
        let e2 = corners[f[2]] - corners[f[0]];
        let n = e1.cross(&e2).try_normalize(1e-12).unwrap_or(Vector3::z());
        let b = m.vertex_count() as u32;
        for &i in f {
            m.add_vertex(corners[i], n);
        }
        m.add_triangle(b, b + 1, b + 2);
        m.add_triangle(b, b + 2, b + 3);
    }
    m
}

/// #3917: unmatched directed edges after welding by position at 0.1 mm —
/// identical convention to `issue_3913_sweep_tests::open_edges`.
fn open_edges_3917(m: &Mesh) -> usize {
    if m.is_empty() {
        return usize::MAX;
    }
    let w = m.welded_by_position(1e-4);
    let mut edges: HashMap<(u32, u32), (u32, u32)> = HashMap::new();
    for t in w.indices.chunks_exact(3) {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            if a == b {
                return usize::MAX;
            }
            let e = edges.entry((a.min(b), a.max(b))).or_insert((0, 0));
            if a < b {
                e.0 += 1;
            } else {
                e.1 += 1;
            }
        }
    }
    edges.values().filter(|&&(f, r)| f != 1 || r != 1).count()
}

/// #3917's historical three-box union: +SNAP_GRID in CAB order formerly
/// needed a different ordering to close. Exact overlapping-face preservation
/// (#7292) now closes the first candidate. Keep this case as the all-order
/// positive control; the -SNAP_GRID BAC case below still exercises recovery.
fn issue_3917_boxes() -> [Mesh; 3] {
    issue_3917_boxes_at_height(1.0 / 65_536.0)
}

fn issue_3917_boxes_at_height(dz: f64) -> [Mesh; 3] {
    let (bx, by) = (0.5, 0.5);
    let a = boxed_3917([0.0, 0.0, 0.0], [1.0, 1.0, 1.0], None);
    let b = boxed_3917(
        [bx, by, dz],
        [1.0, 1.0, 1.0],
        Some((
            Vector3::z(),
            30.0f64.to_radians(),
            [bx + 0.5, by + 0.5, 0.5 + dz],
        )),
    );
    let c = boxed_3917(
        [-bx, by, dz],
        [1.0, 1.0, 1.0],
        Some((
            Vector3::z(),
            -20.0f64.to_radians(),
            [-bx + 0.5, by + 0.5, 0.5 + dz],
        )),
    );
    [a, b, c]
}

#[test]
fn issue_3917_a_torn_caller_order_is_repaired_without_the_caller_reordering_anything() {
    let [a, b, c] = issue_3917_boxes();

    // Historical CAB ordering: now closed without retry after #7292.
    let cab: [&Mesh; 3] = [&c, &a, &b];
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::take();
    let out = ClippingProcessor::consolidate_coplanar(union_many(&cab));
    // #7292 exact overlapping-face preservation now heals this historical
    // torn caller order before any retry; retain all six closure invariants.
    #[cfg(feature = "opening-perf-trace")]
    {
        let work = crate::opening_perf_trace::take();
        assert_eq!(work.union_calls_by_arity, [0, 0, 0, 1, 0]);
        assert_eq!(work.union_retry_eligible, 1);
        assert_eq!(work.union_retries, 0);
        assert_eq!(work.union_retry_successes, 0);
        assert_eq!(work.union_arrangements, work.union_retries + 1);
        assert_eq!(work.union_closure_checks, work.union_arrangements);
        assert_eq!(work.union_closure_passes, 1);
        assert_eq!(work.union_retries_exhausted, 0);
    }
    assert_eq!(
        open_edges_3917(&out),
        0,
        "the historical CAB union must remain closed after exact face preservation"
    );

    // The other 5 orderings of the SAME physical operands must also close —
    // this is the "order no longer decides the verdict" half of #3917, not
    // just "CAB specifically got luckier."
    for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 1, 0]] {
        let meshes = [&a, &b, &c];
        let permuted: [&Mesh; 3] = [meshes[order[0]], meshes[order[1]], meshes[order[2]]];
        let out = ClippingProcessor::consolidate_coplanar(union_many(&permuted));
        assert_eq!(
            open_edges_3917(&out),
            0,
            "ordering {order:?} of the same 3 physical operands must also close"
        );
    }
}

/// The retry candidates belong to one public boolean operation. Resetting the
/// per-operation counter for each permutation would let one `union_many` call
/// spend up to six times the configured exact-predicate cap (#1109).
#[test]
fn issue_3917_retries_share_one_boolean_budget() {
    let _caps = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let _element = budget::enter_element();
    // Prove that this fixture still needs recovery, then compare the operation
    // counter with the independent element accumulator. A reset between retry
    // candidates loses work only from the former. This checks the shared-budget
    // contract without pinning an incidental predicate count (#7292).
    // #7292: the original +SNAP_GRID CAB case now closes immediately.
    // This nearby real union places B/C one snap step BELOW A and presents
    // BAC: its first candidate remains nonconforming, but another order closes.
    let boxes = issue_3917_boxes_at_height(-1.0 / 65_536.0);
    let input = [&boxes[1], &boxes[0], &boxes[2]];
    budget::begin();
    let first = arrange_once(&input, true).0;
    assert!(!budget::tripped());
    assert!(!first.is_empty());
    assert!(budget::count() > 0, "the discarded candidate must consume budget");
    assert!(
        !survives_consolidation_closed(&first),
        "the caller's first candidate must need a retry"
    );
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::take();
    let before = budget::element_count();
    let out = union_many(&input);
    let count = budget::count();
    #[cfg(feature = "opening-perf-trace")]
    {
        let work = crate::opening_perf_trace::take();
        assert_eq!(work.union_calls_by_arity, [0, 0, 0, 1, 0]);
        assert_eq!(work.union_retry_eligible, 1);
        assert!(work.union_retries > 0);
        assert_eq!(work.union_retry_successes, 1);
        assert_eq!(work.union_arrangements, work.union_retries + 1);
        assert_eq!(work.union_closure_checks, work.union_arrangements);
        assert_eq!(work.union_closure_passes, 1);
        assert_eq!(work.union_retries_exhausted, 0);
    }

    assert!(!out.is_empty());
    assert!(!budget::tripped(), "recovery must complete within the real budget");
    assert!(count > 0, "the real retry must perform exact predicate work");
    assert_eq!(
        count,
        budget::element_count() - before,
        "the public union must retain all retry candidates' accumulated work"
    );
    assert!(survives_consolidation_closed(&out));
}

fn tetrahedron(offset: [f32; 3]) -> Mesh {
    let mut mesh = Mesh::new();
    for p in [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    ] {
        mesh.positions.extend((0..3).map(|i| p[i] + offset[i]));
    }
    mesh.indices = vec![0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh
}

#[test]
fn issue_3925_coordinate_preserving_candidate_does_not_move_disjoint_vertices() {
    let a = tetrahedron([0.0; 3]);
    let b = tetrahedron([2.0, 0.0, super::super::SNAP_GRID as f32]);
    let operands = [&a, &b];
    let original_vertices: Vec<_> = operands
        .iter()
        .flat_map(|m| m.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]]))
        .collect();
    let plain = union_many_preserving_coordinates(&operands);
    assert!(!plain.is_empty());
    assert!(
        plain
            .positions
            .chunks_exact(3)
            .all(|p| original_vertices.contains(&[p[0], p[1], p[2]])),
        "disjoint solids have no intersection vertices to construct or move"
    );
    let moved = union_many(&operands);
    assert!(
        moved
            .positions
            .chunks_exact(3)
            .any(|p| !original_vertices.contains(&[p[0], p[1], p[2]])),
        "control must expose the mutually reconciled candidate"
    );
}
