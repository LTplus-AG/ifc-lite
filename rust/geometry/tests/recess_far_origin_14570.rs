// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14570: a recess in a turned wall 200 m or more from the origin must keep
//! the wall core and an open mouth in both native and browser storage frames,
//! without widening perpendicular shifts (#7921).

mod voids_common;

use ifc_lite_geometry::mesh_check::{strictly_paired_at, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;
use ifc_lite_testkit::mesh::signed_volume;
use voids_common::turned_wall::TurnedWall;

/// Wall-local depth (`y` in metres, `0` = back face, `t` = mouth face) of every
/// triangle hit along a normal ray shot from outside the mouth (`y = t + 0.05`)
/// through `(x_m, z_m)` toward the back face.
fn ray_hits_along_wall_depth(mesh: &Mesh, wall: &TurnedWall, x_m: f64, z_m: f64) -> Vec<f64> {
    let [cos, sin] = wall.run;
    let [at_x, at_y] = [wall.at[0] / 1000.0, wall.at[1] / 1000.0];
    let start_y = wall.size[1] / 1000.0 + 0.05;
    let origin = [at_x + x_m * cos - start_y * sin, at_y + x_m * sin + start_y * cos, z_m];
    let dir = [sin, -cos, 0.0];
    let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let vert = |idx: u32| {
        let i = idx as usize * 3;
        [f64::from(mesh.positions[i]), f64::from(mesh.positions[i + 1]), f64::from(mesh.positions[i + 2])]
    };
    let mut hits = Vec::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (v0, v1, v2) = (vert(tri[0]), vert(tri[1]), vert(tri[2]));
        let e1 = sub(v1, v0);
        let e2 = sub(v2, v0);
        let h = cross(dir, e2);
        let det = dot(e1, h);
        if det.abs() < 1.0e-12 {
            continue;
        }
        let inv_det = 1.0 / det;
        let s = sub(origin, v0);
        let u = inv_det * dot(s, h);
        if !(-1.0e-9..=1.0 + 1.0e-9).contains(&u) {
            continue;
        }
        let q = cross(s, e1);
        let v = inv_det * dot(dir, q);
        if v < -1.0e-9 || u + v > 1.0 + 1.0e-9 {
            continue;
        }
        let t = inv_det * dot(e2, q);
        if t > 0.0 {
            hits.push(start_y - t);
        }
    }
    hits.sort_by(|a, b| b.total_cmp(a));
    hits
}

// #14570: two recess corners 0.5 mm apart can occupy one 1 mm edge key.
// Check every emitted edge first, including triangles that only collapse on
// the grid. Exact pairing rejects both open seams and balanced duplicate uses.
fn recess_edges_paired(mesh: &Mesh) -> bool {
    let exact = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    if exact.is_empty() || !exact.strictly_paired() {
        return false;
    }
    let grid = VertexKey::GridMul(1000.0);
    let mm = EdgeLedger::build(mesh, grid, Degenerate::SkipTriangle);
    if mm.is_empty() || !mm.directed_closed() {
        return false;
    }
    if mm.strictly_paired() {
        return true;
    }
    // At most one grid collision. Require precisely two distinct directed
    // subpairs among the uses that survive the same SkipTriangle rule.
    if mm.undirected_defects() != 1 {
        return false;
    }
    let mut uses = std::collections::BTreeMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        let xyz = [tri[0], tri[1], tri[2]].map(|v| {
            let i = v as usize * 3;
            [
                mesh.positions[i],
                mesh.positions[i + 1],
                mesh.positions[i + 2],
            ]
        });
        let keys = xyz.map(|p| grid.point(p).unwrap());
        if keys[0] == keys[1] || keys[1] == keys[2] || keys[2] == keys[0] {
            continue;
        }
        let raw = xyz.map(|p| VertexKey::BitsZeroFolded.point(p).unwrap());
        for (i, j) in [(0, 1), (1, 2), (2, 0)] {
            uses.entry((keys[i], keys[j]))
                .or_insert_with(Vec::new)
                .push((raw[i], raw[j]));
        }
    }
    let Some((&(a, b), forward)) = uses.iter().find(|(_, edges)| edges.len() > 1) else {
        return false;
    };
    let Some(reverse) = uses.get(&(b, a)) else {
        return false;
    };
    forward.len() == 2
        && reverse.len() == 2
        && forward[0] != forward[1]
        && forward.iter().all(|&(p, q)| reverse.contains(&(q, p)))
}

#[test]
fn recess_14570_alias_requires_two_distinct_opposite_pairs() {
    // Two closed tetrahedra with the measured depth edges of the 10° cut.
    // Their other edges have disjoint grid keys.
    let mut mesh = Mesh::new();
    mesh.positions = [
        [1.735843, 0.52134925, 2.0],
        [1.7379283, 0.50952303, 2.0],
        [1.70, 0.52, 2.0],
        [1.70, 0.51, 1.9],
        [1.7363389, 0.5214367, 2.0],
        [1.7384242, 0.5096105, 2.0],
        [1.77, 0.52, 2.0],
        [1.77, 0.51, 2.1],
    ]
    .concat();
    for i in [0, 4] {
        for [a, b, c] in [[0, 1, 2], [1, 0, 3], [0, 2, 3], [2, 1, 3]] {
            mesh.add_triangle(i + a, i + b, i + c);
        }
    }
    assert!(!strictly_paired_at(&mesh, 1000.0));
    assert!(recess_edges_paired(&mesh));

    // Split one reverse use by one f32 step without changing any grid keys.
    let mut split = mesh.clone();
    split
        .positions
        .extend_from_slice(&[mesh.positions[0].next_up(), mesh.positions[1], 2.0]);
    split.indices[4] = 8;
    assert!(!recess_edges_paired(&split));

    // Make the two tetrahedra share one real edge, still balanced 2+2.
    mesh.positions.copy_within(0..6, 12);
    assert!(!recess_edges_paired(&mesh));
}

/// A single-item turned wall (200 mm core + 12 mm finish) with two nearby
/// finish-layer recesses of different heights at 0, 200, 500 and 900 m.
/// Asserts closedness, authored volume, open mouth access (no outer skin
/// sealing the recess), and retained 200 mm core in both storage frames.
fn check_recess(distance_m: f64, degrees: f64, local_frame: bool) {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let wall = TurnedWall {
        run: [cos, sin],
        at: [distance_m * 1000.0, distance_m * 1000.0],
        size: [4000.0, 212.0, 3000.0],
        openings: vec![
            [1000.0, 1800.0, 200.0, 212.0, 1000.0, 2000.0],
            [1800.5, 2600.0, 200.0, 212.0, 2000.0, 3100.0],
        ],
    };
    let expected = wall.volume();
    // Off-diagonal interior sample points inside each recess footprint.
    let probes = [(1.25, 1.43), (2.05, 2.43)];
    let mesh = wall.cut(local_frame);
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        (volume - expected).abs() <= expected * 5.0e-4,
        "recess volume mismatch at {distance_m} m, {degrees} deg, local_frame={local_frame}: got {volume:.6} m3, expected {expected:.6} m3"
    );
    assert!(
        recess_edges_paired(&mesh),
        "non-manifold cut at {distance_m} m, {degrees} deg, local_frame={local_frame}"
    );
    for (px, pz) in probes {
        let hits = ray_hits_along_wall_depth(&mesh, &wall, px, pz);
        assert!(
            hits.iter().all(|&y| y <= 0.201),
            "recess mouth sealed by outer skin at {distance_m} m, {degrees} deg, local_frame={local_frame}, probe=({px},{pz}): hits={hits:?}"
        );
        let has_core_front = hits.iter().any(|&y| (y - 0.200).abs() < 1.0e-3);
        let has_core_back = hits.iter().any(|&y| y.abs() < 1.0e-3);
        assert!(
            has_core_front && has_core_back,
            "recess core missing at {distance_m} m, {degrees} deg, local_frame={local_frame}, probe=({px},{pz}): hits={hits:?}"
        );
    }
}

#[test]
fn recess_14570_local_false_0m_10deg() {
    check_recess(0.0, 10.0, false);
}

#[test]
fn recess_14570_local_true_0m_10deg() {
    check_recess(0.0, 10.0, true);
}

#[test]
fn recess_14570_local_false_0m_33deg() {
    check_recess(0.0, 33.0, false);
}

#[test]
fn recess_14570_local_true_0m_33deg() {
    check_recess(0.0, 33.0, true);
}

#[test]
fn recess_14570_local_false_0m_36deg() {
    check_recess(0.0, 36.0, false);
}

#[test]
fn recess_14570_local_true_0m_36deg() {
    check_recess(0.0, 36.0, true);
}

#[test]
fn recess_14570_local_false_0m_43deg() {
    check_recess(0.0, 43.0, false);
}

#[test]
fn recess_14570_local_true_0m_43deg() {
    check_recess(0.0, 43.0, true);
}

#[test]
fn recess_14570_local_false_0m_63deg() {
    check_recess(0.0, 63.0, false);
}

#[test]
fn recess_14570_local_true_0m_63deg() {
    check_recess(0.0, 63.0, true);
}

#[test]
fn recess_14570_local_false_0m_80deg() {
    check_recess(0.0, 80.0, false);
}

#[test]
fn recess_14570_local_true_0m_80deg() {
    check_recess(0.0, 80.0, true);
}

#[test]
fn recess_14570_local_false_200m_10deg() {
    check_recess(200.0, 10.0, false);
}

#[test]
fn recess_14570_local_true_200m_10deg() {
    check_recess(200.0, 10.0, true);
}

#[test]
fn recess_14570_local_false_200m_33deg() {
    check_recess(200.0, 33.0, false);
}

#[test]
fn recess_14570_local_true_200m_33deg() {
    check_recess(200.0, 33.0, true);
}

#[test]
fn recess_14570_local_false_200m_36deg() {
    check_recess(200.0, 36.0, false);
}

#[test]
fn recess_14570_local_true_200m_36deg() {
    check_recess(200.0, 36.0, true);
}

#[test]
fn recess_14570_local_false_200m_43deg() {
    check_recess(200.0, 43.0, false);
}

#[test]
fn recess_14570_local_true_200m_43deg() {
    check_recess(200.0, 43.0, true);
}

#[test]
fn recess_14570_local_false_200m_63deg() {
    check_recess(200.0, 63.0, false);
}

#[test]
fn recess_14570_local_true_200m_63deg() {
    check_recess(200.0, 63.0, true);
}

#[test]
fn recess_14570_local_false_200m_80deg() {
    check_recess(200.0, 80.0, false);
}

#[test]
fn recess_14570_local_true_200m_80deg() {
    check_recess(200.0, 80.0, true);
}

#[test]
fn recess_14570_local_false_500m_10deg() {
    check_recess(500.0, 10.0, false);
}

#[test]
fn recess_14570_local_true_500m_10deg() {
    check_recess(500.0, 10.0, true);
}

#[test]
fn recess_14570_local_false_500m_33deg() {
    check_recess(500.0, 33.0, false);
}

#[test]
fn recess_14570_local_true_500m_33deg() {
    check_recess(500.0, 33.0, true);
}

#[test]
fn recess_14570_local_false_500m_36deg() {
    check_recess(500.0, 36.0, false);
}

#[test]
fn recess_14570_local_true_500m_36deg() {
    check_recess(500.0, 36.0, true);
}

#[test]
fn recess_14570_local_false_500m_43deg() {
    check_recess(500.0, 43.0, false);
}

#[test]
fn recess_14570_local_true_500m_43deg() {
    check_recess(500.0, 43.0, true);
}

#[test]
fn recess_14570_local_false_500m_63deg() {
    check_recess(500.0, 63.0, false);
}

#[test]
fn recess_14570_local_true_500m_63deg() {
    check_recess(500.0, 63.0, true);
}

#[test]
fn recess_14570_local_false_500m_80deg() {
    check_recess(500.0, 80.0, false);
}

#[test]
fn recess_14570_local_true_500m_80deg() {
    check_recess(500.0, 80.0, true);
}

#[test]
fn recess_14570_local_false_900m_10deg() {
    check_recess(900.0, 10.0, false);
}

#[test]
fn recess_14570_local_true_900m_10deg() {
    check_recess(900.0, 10.0, true);
}

#[test]
fn recess_14570_local_false_900m_33deg() {
    check_recess(900.0, 33.0, false);
}

#[test]
fn recess_14570_local_true_900m_33deg() {
    check_recess(900.0, 33.0, true);
}

#[test]
fn recess_14570_local_false_900m_36deg() {
    check_recess(900.0, 36.0, false);
}

#[test]
fn recess_14570_local_true_900m_36deg() {
    check_recess(900.0, 36.0, true);
}

#[test]
fn recess_14570_local_false_900m_43deg() {
    check_recess(900.0, 43.0, false);
}

#[test]
fn recess_14570_local_true_900m_43deg() {
    check_recess(900.0, 43.0, true);
}

#[test]
fn recess_14570_local_false_900m_63deg() {
    check_recess(900.0, 63.0, false);
}

#[test]
fn recess_14570_local_true_900m_63deg() {
    check_recess(900.0, 63.0, true);
}

#[test]
fn recess_14570_local_false_900m_80deg() {
    check_recess(900.0, 80.0, false);
}

#[test]
fn recess_14570_local_true_900m_80deg() {
    check_recess(900.0, 80.0, true);
}

/// Positive control: a window floating 2 mm inside both faces of the same
/// turned wall at 500 m must still extend through the full wall thickness.
#[test]
fn floating_through_window_still_cuts_through_far_turned_wall_14570() {
    let (sin, cos) = 63.0_f64.to_radians().sin_cos();
    let wall = TurnedWall {
        run: [cos, sin],
        at: [500_000.0, 500_000.0],
        size: [4000.0, 212.0, 3000.0],
        openings: vec![
            [1000.0, 1800.0, 2.0, 210.0, 1000.0, 2000.0],
            [1800.5, 2600.0, 2.0, 210.0, 2000.0, 3100.0],
        ],
    };
    let expected_through = 4.0 * 0.212 * 3.0 - (0.8 * 1.0 + 0.7995 * 1.0) * 0.212;
    for local_frame in [false, true] {
        let mesh = wall.cut(local_frame);
        assert!(
            strictly_paired_at(&mesh, 1000.0),
            "non-manifold through-cut at 500 m, local_frame={local_frame}"
        );
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!(
            (volume - expected_through).abs() <= expected_through * 5.0e-4,
            "floating window failed to cut through at 500 m, local_frame={local_frame}: got {volume:.6} m3, expected {expected_through:.6} m3"
        );
        for (px, pz) in [(1.25, 1.43), (2.05, 2.43)] {
            let hits = ray_hits_along_wall_depth(&mesh, &wall, px, pz);
            assert!(
                hits.is_empty(),
                "floating window did not clear through-passage at local_frame={local_frame}, probe=({px},{pz}): hits={hits:?}"
            );
        }
    }
}

/// #7921 regression guard: translating a straight wall 100 m along X only
/// (perpendicular to the Y cut normal) must not turn an interior opening
/// starting 11 um inside y = 0 into a recess in either storage frame. It ends
/// half a millimetre short of the other face.
#[test]
fn perpendicular_shift_preserves_interior_opening_in_both_frames_14570() {
    let wall = TurnedWall {
        run: [1.0, 0.0],
        at: [100_000.0, 0.0],
        size: [10_000.0, 1000.0, 3000.0],
        openings: vec![[0.0, 2000.0, 0.011, 999.5, 2000.0, 3100.0]],
    };
    let expected_through = 10.0 * 1.0 * 3.0 - 2.0 * 1.0 * 1.0;
    check_shifted_probes(&wall, expected_through);
    for local_frame in [false, true] {
        let mesh = wall.cut(local_frame);
        assert!(
            strictly_paired_at(&mesh, 1000.0),
            "non-manifold cut on perpendicular shift, local_frame={local_frame}"
        );
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!(
            (volume - expected_through).abs() <= expected_through * 5.0e-4,
            "perpendicular shift turned interior opening into recess at local_frame={local_frame}: got {volume:.6} m3, expected {expected_through:.6} m3"
        );
        if let Some((x, hits)) = shifted_blockage(&mesh, &wall) {
            panic!("perpendicular shift left material at x={x}, local_frame={local_frame}: hits={hits:?}");
        }
    }
}

/// The twin that ends in the middle of the wall: more than 1 mm of cover on one
/// face is enough for the opening to stay as drawn (#16102).
#[test]
fn a_shifted_opening_half_way_into_the_wall_stays_half_way_16102() {
    let wall = TurnedWall {
        run: [1.0, 0.0],
        at: [100_000.0, 0.0],
        size: [10_000.0, 1000.0, 3000.0],
        openings: vec![[0.0, 2000.0, 0.011, 500.0, 2000.0, 3100.0]],
    };
    let expected = 10.0 * 1.0 * 3.0 - 2.0 * (0.5 - 0.000011) * 1.0;
    for local_frame in [false, true] {
        let mesh = wall.cut(local_frame);
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!(
            (volume - expected).abs() <= expected * 5.0e-4,
            "local_frame={local_frame}: got {volume:.6} m3, expected {expected:.6} m3"
        );
        for x in [0.73, 1.5] {
            let hits = ray_hits_along_wall_depth(&mesh, &wall, x, 2.43);
            assert!(
                hits.len() >= 2 && (hits[0] - 1.0).abs() < 5.0e-4 && (hits[1] - 0.5).abs() < 5.0e-4,
                "local_frame={local_frame}, x={x}: the covered half is gone, hits={hits:?}"
            );
        }
    }
}

/// #14570: the volume allowance admits a 10 mm skin across one half.
/// Probe each half off its triangulation diagonal.
fn shifted_blockage(mesh: &Mesh, wall: &TurnedWall) -> Option<(f64, Vec<f64>)> {
    [0.73, 1.5].into_iter().find_map(|x| {
        let hits = ray_hits_along_wall_depth(mesh, wall, x, 2.43);
        (!hits.is_empty()).then_some((x, hits))
    })
}

fn check_shifted_probes(wall: &TurnedWall, expected: f64) {
    for blocked in [false, true] {
        let mesh = shifted_control_mesh(blocked);
        assert!(strictly_paired_at(&mesh, 1000.0));
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - expected).abs() <= expected * 5.0e-4);
        assert!((volume - if blocked { 28.01 } else { 28.0 }).abs() < 1.0e-8);
        // The previous single probe accepts both closed meshes.
        assert!(ray_hits_along_wall_depth(&mesh, wall, 0.73, 2.43).is_empty());
        let obstruction = shifted_blockage(&mesh, wall);
        if blocked {
            let (x, hits) = obstruction.expect("missed the right-half membrane");
            assert_eq!(x, 1.5);
            assert_eq!(hits.len(), 2);
            assert!((hits[0] - 0.01).abs() < 1.0e-8 && hits[1].abs() < 1.0e-8);
        } else {
            assert!(obstruction.is_none(), "clear opening rejected: {obstruction:?}");
        }
    }
}

/// Boundary of the shifted wall with the opening clear or obstructed at
/// x=1..2, y=0..0.01, z=2..3 m in wall coordinates. Omit internal quads.
fn shifted_control_mesh(blocked: bool) -> Mesh {
    let grid: [&[f32]; 3] = [&[100., 101., 102., 110.], &[0., 0.01, 1.], &[0., 2., 3.]];
    let mut cells = Vec::new();
    for x in 0..3 {
        for y in 0..2 {
            for z in 0..2 {
                if z == 0 || x == 2 || (blocked && x == 1 && y == 0) {
                    cells.push([x, y, z]);
                }
            }
        }
    }
    let mut mesh = Mesh::new();
    for &cell in &cells {
        for k in 0..3 {
            for side in [-1, 1] {
                let mut neighbor = cell;
                neighbor[k] += side;
                if cells.contains(&neighbor) {
                    continue;
                }
                let base = (mesh.positions.len() / 3) as u32;
                for (u, v) in [(0, 0), (1, 0), (1, 1), (0, 1)] {
                    let mut p = cell;
                    p[k] += i32::from(side > 0);
                    p[(k + 1) % 3] += u;
                    p[(k + 2) % 3] += v;
                    for (g, coord) in grid.iter().zip(p) {
                        mesh.positions.push(g[coord as usize]);
                    }
                }
                let order = if side > 0 { [0, 1, 2, 0, 2, 3] } else { [0, 2, 1, 0, 3, 2] };
                mesh.indices.extend(order.map(|i| base + i));
            }
        }
    }
    mesh
}
