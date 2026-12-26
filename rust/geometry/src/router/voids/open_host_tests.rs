// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A window in a wall whose faces do not close (#14572).
//!
//! The box is 4 x 0.2 x 3 m, but each face keeps only 40 % of one of its sides:
//! a tube from x = 0 to 1.6 m that is open towards x, and a strip of each end
//! face. The faces enclose 40 % of the box, so no fast path rebuilds it. A
//! window past x = 1.6 used to lose half of its sill and head faces.

use super::*;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

const ID: u32 = 7;
/// Where the front, back, top and bottom faces end.
const FACE_END: f64 = 1.6;
const THICKNESS: f64 = 0.2;
const SILL: f64 = 0.5;
const HEAD: f64 = 2.0;

fn open_wall() -> Mesh {
    let mut host = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, THICKNESS, 3.0));
    for face in host.positions.chunks_exact_mut(12) {
        let across = (0..3).find(|&k| (1..4).any(|v| face[v * 3 + k] != face[k])).expect("a face");
        (0..4).for_each(|v| face[v * 3 + across] *= 0.4);
    }
    host
}

/// A window from `x0` to `x1`, through the whole thickness, as a box the
/// rectangle paths read or as a mesh for the exact kernel.
fn window(x0: f64, x1: f64, as_mesh: bool) -> VoidContext {
    let (mn, mx) = (Point3::new(x0, -0.1, SILL), Point3::new(x1, 0.3, HEAD));
    let opening = if as_mesh {
        CutterKind::NonRectangular(GeometryRouter::make_box_mesh(mn, mx), mn, mx, Some(Vector3::y()))
    } else {
        CutterKind::Rectangular(mn, mx, Some(Vector3::y()))
    };
    let openings = vec![opening];
    VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: None,
        bool2d: None,
    }
}

fn open_edges(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle).unbalanced().count()
}

/// Area of the triangles in the plane `axis = at`, up to x = [`FACE_END`].
fn area_in_plane(mesh: &Mesh, axis: usize, at: f64) -> f64 {
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let point = |i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k])) };
    let mut area = 0.0;
    for t in mesh.indices.chunks_exact(3) {
        let corners = [point(t[0]), point(t[1]), point(t[2])];
        if corners.iter().any(|p| (p[axis] - at).abs() > 1e-4) {
            continue;
        }
        let mut kept: Vec<[f64; 3]> = Vec::new();
        for (i, a) in corners.iter().enumerate() {
            let b = corners[(i + 1) % 3];
            if a[0] <= FACE_END {
                kept.push(*a);
            }
            if (a[0] <= FACE_END) != (b[0] <= FACE_END) {
                let s = (FACE_END - a[0]) / (b[0] - a[0]);
                kept.push(std::array::from_fn(|k| a[k] + s * (b[k] - a[k])));
            }
        }
        let twice: f64 = (0..kept.len())
            .map(|i| (kept[i], kept[(i + 1) % kept.len()]))
            .map(|(a, b)| a[u] * b[v] - b[u] * a[v])
            .sum();
        area += twice.abs() * 0.5;
    }
    area
}

/// Cut a window from `x0` to `x1`: whether every face of the wall that borders
/// it is complete (or the cut is reported as refused), and a line with what was measured.
fn cut(x0: f64, x1: f64, as_mesh: bool) -> (bool, String) {
    let router = GeometryRouter::new();
    let out = router.apply_void_context(open_wall(), &window(x0, x1, as_mesh), ID);
    let end = x1.min(FACE_END);
    let holes = if x1 < FACE_END { 2.0 } else { 1.0 };
    let checks = [
        ("sill", area_in_plane(&out, 2, SILL), (end - x0) * THICKNESS),
        ("head", area_in_plane(&out, 2, HEAD), (end - x0) * THICKNESS),
        ("front", area_in_plane(&out, 1, 0.0), FACE_END * 3.0 - (end - x0) * (HEAD - SILL)),
        ("back", area_in_plane(&out, 1, THICKNESS), FACE_END * 3.0 - (end - x0) * (HEAD - SILL)),
        (
            "jambs",
            area_in_plane(&out, 0, x0) + if holes > 1.0 { area_in_plane(&out, 0, x1) } else { 0.0 },
            holes * THICKNESS * (HEAD - SILL),
        ),
    ];
    let complete = checks.iter().all(|(_, got, exact)| (got - exact).abs() < 1e-3);
    let failures = router.take_csg_failures();
    // This gate refuses every open result, so an open wall is never cut, and the
    // refusal is on record.
    let refused = cfg!(feature = "csg_topology_gate")
        && failures.get(&ID).is_some_and(|all| all.iter().any(|f| matches!(f.reason, crate::BoolFailureReason::OpenTopologyRejected)));
    let areas: Vec<String> =
        checks.iter().map(|(name, got, exact)| format!("{name} {got:.4} (exact {exact:.4})")).collect();
    let line = format!(
        "window {x0}..{x1}, mesh cutter {as_mesh}: {}, open edges {} before and {} after, {} triangles, rect_fast {}, failures {:?}",
        areas.join(", "),
        open_edges(&open_wall()),
        open_edges(&out),
        out.triangle_count(),
        router.take_rect_fast_stats().fired,
        failures.get(&ID)
    );
    (complete || refused, line)
}

#[test]
fn the_open_wall_encloses_less_than_half_of_its_box_14572() {
    let share = crate::mesh_check::signed_volume(&open_wall()) / (4.0 * THICKNESS * 3.0);
    assert!((share - 0.4).abs() < 1e-3, "{share}");
    assert_eq!(open_edges(&open_wall()), 14);
}

#[test]
fn a_window_in_an_open_wall_keeps_its_reveal_faces_14572() {
    let mut torn = Vec::new();
    // Inside the faces, then past their end by more and more.
    for (x0, x1) in [(0.4, 1.2), (1.0, 1.7), (1.0, 2.2), (1.0, 3.9), (1.5, 2.2)] {
        for as_mesh in [false, true] {
            let (complete, line) = cut(x0, x1, as_mesh);
            println!("[#14572] {line}");
            if !complete {
                torn.push(line);
            }
        }
    }
    assert!(torn.is_empty(), "{} of 10 windows:\n{}", torn.len(), torn.join("\n"));
}
