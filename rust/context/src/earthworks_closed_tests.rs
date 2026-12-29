// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14197: the drawn surface has no cracks and no walls that stand free, on rough
//! ground too, and what the summary reports is there once it is drawn. The check
//! reads the emitted mesh only.

use super::surface_tests::{faces, height, pad, plan_area, rect, solve, strips};
use super::*;
use crate::earthworks_index::PlaceIndex;
use crate::geom2d::cross_2d;

type Tri = [[f64; 3]; 3];

fn xy(p: [f64; 3]) -> [f64; 2] {
    [p[0], p[1]]
}
fn plane(t: &Tri, p: [f64; 2]) -> f64 {
    crate::earthworks_ground::eval_tri_z(t, p).unwrap()
}
/// Distance of `p` inside the triangle, negative outside.
fn inside(t: &Tri, p: [f64; 2]) -> f64 {
    (0..3)
        .map(|i| {
            let (a, b) = (xy(t[i]), xy(t[(i + 1) % 3]));
            cross_2d(a, b, p) / (b[0] - a[0]).hypot(b[1] - a[1])
        })
        .fold(f64::INFINITY, f64::min)
}

fn near(index: &PlaceIndex, area: [f64; 4]) -> Vec<usize> {
    index.near(area, &mut ClipBudget::reserve(&[], 0).unwrap()).unwrap()
}
fn index(faces: &[Tri]) -> PlaceIndex {
    PlaceIndex::new(faces.len(), |i| faces[i].map(xy).to_vec()).unwrap()
}

/// Walk along every edge of the surface. Where the next face lies at another
/// height, a wall has to fill the step, and no wall may reach past it.
fn assert_closed(mesh: &GradedTerrainMesh, what: &str) {
    assert_closed_in(mesh, what, [f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY]);
}
fn assert_closed_in(mesh: &GradedTerrainMesh, what: &str, area: [f64; 4]) {
    const BESIDE: f64 = 1e-4;
    let (mut walls, mut ground) = (Vec::new(), Vec::new());
    for (t, corners) in faces(mesh).into_iter().zip(mesh.indices.chunks_exact(3)) {
        if mesh.normals[corners[0] as usize * 3 + 2] == 0.0 { walls.push(t) } else { ground.push(t) }
    }
    let near_walls = index(&walls);
    // The heights that the walls cover between `p` and the point beside it. `d` is
    // the direction of the edge through `p`.
    let covered = |p: [f64; 2], d: [f64; 2]| {
        let mut spans = Vec::new();
        for j in near(&near_walls, [p[0] - 1e-3, p[1] - 1e-3, p[0] + 1e-3, p[1] + 1e-3]) {
            let w = walls[j];
            let at = w.map(|q| ((q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1], (q[0] - p[0]) * d[1] - (q[1] - p[1]) * d[0], q[2]));
            let cuts: Vec<[f64; 2]> = (0..3)
                .filter_map(|i| {
                    let (a, b) = (at[i], at[(i + 1) % 3]);
                    ((a.0 > 0.0) != (b.0 > 0.0)).then(|| [a.2 + (b.2 - a.2) * a.0 / (a.0 - b.0), a.1 + (b.1 - a.1) * a.0 / (a.0 - b.0)])
                })
                .collect();
            let between = cuts.iter().all(|c| c[1] > -2e-5 && c[1] < BESIDE + 2e-5);
            if cuts.len() == 2 && between { spans.push([cuts[0][0].min(cuts[1][0]), cuts[0][0].max(cuts[1][0])]); }
        }
        spans.sort_by(|a, b| a[0].total_cmp(&b[0]));
        spans
    };
    let near_ground = index(&ground);
    for (i, t) in ground.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (xy(t[k]), xy(t[(k + 1) % 3]));
            let length = (b[0] - a[0]).hypot(b[1] - a[1]);
            let within = a[0] > area[0] && a[1] > area[1] && a[0] < area[2] && a[1] < area[3];
            if length < 0.05 || !within { continue; }
            let d = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
            for s in [0.137, 0.389, 0.613, 0.871] {
                let m = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
                let beside = [m[0] + d[1] * BESIDE, m[1] - d[0] * BESIDE];
                let next: Vec<&Tri> = near(&near_ground, [beside[0], beside[1], beside[0], beside[1]]).into_iter().filter(|&j| j != i && inside(&ground[j], beside) > 5e-6).map(|j| &ground[j]).collect();
                let spans = covered(m, d);
                assert!(next.len() <= 1, "{what}: {} faces beside {m:?}", next.len());
                let Some(next) = next.first() else { continue };
                let (z, other) = (plane(t, m), plane(next, m));
                let (low, high) = (z.min(other), z.max(other));
                let tolerance = 2e-3;
                let mut top = low;
                for s in &spans {
                    if s[0] <= top + tolerance { top = top.max(s[1]); }
                }
                assert!(top >= high - tolerance, "{what}: a crack from {low} to {high} at {m:?}");
                // The point of a third face may lie between the two, and has walls too.
                let (low, high) = near(&near_ground, crate::geom2d_clip::bounds_2d([m, beside]))
                    .into_iter()
                    .map(|j| &ground[j])
                    .filter(|g| inside(g, m) > -3e-5 || inside(g, beside) > -3e-5)
                    .map(|g| plane(g, m))
                    .fold((low, high), |(low, high), z| (low.min(z), high.max(z)));
                for s in &spans {
                    assert!(s[0] >= low - tolerance && s[1] <= high + tolerance, "{what}: a wall {s:?} beyond {low}..{high} at {m:?}");
                }
            }
        }
    }
}

/// Every corner of the terrain, row by row, on a square grid.
pub(super) fn rough(size: usize, step: f64, height: impl Fn(f64, f64) -> f64) -> TerrainMeshInput {
    let at = |i: usize| i as f64 * step;
    let n = size as u32 + 1;
    TerrainMeshInput {
        origin: [2_600_000.0, 1_200_000.0, 400.0],
        positions: (0..=size).flat_map(|j| (0..=size).map(move |i| (i, j))).flat_map(|(i, j)| [at(i), at(j), height(at(i), at(j))]).collect(),
        indices: (0..size as u32)
            .flat_map(|j| (0..size as u32).map(move |i| j * n + i))
            .flat_map(|a| [a, a + 1, a + n + 1, a, a + n + 1, a + n])
            .collect(),
    }
}

pub(super) struct Random(pub u64);
impl Random {
    pub(super) fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as f64 / (1u64 << 31) as f64
    }
    pub(super) fn within(&mut self, from: f64, to: f64) -> f64 {
        from + (to - from) * self.next()
    }
}

/// The toes of one edge lay on two terrain faces and were joined by a straight
/// line across both, 0.8 m above the ground.
#[test]
fn a_toe_turns_at_every_terrain_edge() {
    let terrain = TerrainMeshInput {
        origin: [0.0; 3],
        positions: [
            [0.0, 0.0, 10.0], [0.0, 100.0, 10.0], [30.0, 0.0, 10.0], [30.0, 100.0, 10.0],
            [40.0, 0.0, 10.0], [40.0, 50.0, 2.0], [40.0, 100.0, 10.0],
        ].concat(),
        indices: vec![0, 2, 3, 0, 3, 1, 2, 4, 5, 2, 5, 3, 3, 5, 6],
    };
    let result = solve(terrain, vec![pad("fill", &rect(20.0, 25.0, 30.0, 75.0), 12.0, Some(1.0))]).unwrap();
    assert_eq!(result.pads[0].vertical_batter_length_m, 0.0);
    let mesh = result.graded_mesh.unwrap();
    assert_closed(&mesh, "dip");
    assert!((plan_area(&mesh) - 4000.0).abs() < 1e-2);
    // On the slope until it meets the ground, which is the lower of the two there.
    assert!((height(&mesh, [35.0, 50.01]) - 7.0).abs() < 1e-3);
    assert!((height(&mesh, [39.0, 50.01]) - 3.0).abs() < 1e-3);
    assert!((height(&mesh, [39.0, 75.02]) - 6.003_2).abs() < 1e-3, "past the toe");
}

/// On rough ground a batter meets many faces, jumps past humps and runs into the
/// next batter. Each time the surface is closed and covers the terrain once.
#[test]
fn batters_on_rough_ground_leave_no_crack() {
    let mut random = Random(14197);
    let (mut built, mut refused) = (0, 0);
    for case in 0..60 {
        let (roughness, slope) = (random.within(0.2, 3.0), random.within(-0.3, 0.3));
        let bumps: Vec<f64> = (0..21 * 21).map(|_| random.next() * roughness).collect();
        let terrain = rough(20, 5.0, |x, y| 20.0 + slope * x + bumps[(y / 5.0) as usize * 21 + (x / 5.0) as usize]);
        let (x, y) = (2_600_000.0 + random.within(30.0, 45.0), 1_200_000.0 + random.within(30.0, 45.0));
        let (w, h, turn) = (random.within(5.0, 20.0), random.within(5.0, 20.0), random.within(0.0, 1.5));
        let around = |p: [f64; 2]| [x + p[0] * turn.cos() - p[1] * turn.sin(), y + p[0] * turn.sin() + p[1] * turn.cos()];
        let ring: Vec<[f64; 2]> = if case % 3 == 0 {
            [[0.0, 0.0], [w, 0.0], [w, h / 2.0], [w / 2.0, h / 2.0], [w / 2.0, h], [0.0, h]].map(around).to_vec()
        } else {
            [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]].map(around).to_vec()
        };
        let level = 420.0 + slope * (x - 2_600_000.0) + random.within(-6.0, 6.0);
        let ratio = random.within(0.5, 2.0);
        let mut pads = vec![pad("p", &ring, level, Some(ratio))];
        if case % 4 == 1 {
            // A second pad that touches the first, or stands 3 m beside it.
            let gap = if case % 8 == 1 { 0.0 } else { 3.0 };
            let ring = [[w + gap, 0.0], [w + gap + 6.0, 0.0], [w + gap + 6.0, h * 1.5], [w + gap, h * 1.5]].map(around);
            pads.push(pad("q", &ring, level + random.within(-2.0, 2.0), (case % 16 > 8).then_some(1.0)));
        }
        match solve(terrain, pads) {
            Ok(result) => {
                let mesh = result.graded_mesh.unwrap();
                assert_closed(&mesh, &format!("case {case}"));
                assert!((plan_area(&mesh) - 10_000.0).abs() < 1e-1, "case {case}: {}", plan_area(&mesh));
                built += 1;
            }
            Err(error) => {
                assert!(error.contains("cut batter and a fill batter"), "case {case}: {error}");
                refused += 1;
            }
        }
    }
    assert!(built >= 40, "{built} built, {refused} refused");
}

/// Terraces at different levels, with and without batters, side by side.
#[test]
fn terraces_close_the_steps_between_them() {
    for ratios in [[None, None], [Some(1.0), None], [None, Some(1.0)], [Some(1.0), Some(1.5)]] {
        let pads = vec![
            pad("low", &rect(30.0, 40.0, 45.0, 60.0), 6.0, ratios[0]),
            pad("high", &rect(45.0, 45.0, 60.0, 70.0), 8.0, ratios[1]),
        ];
        let mesh = solve(strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0), pads).unwrap().graded_mesh.unwrap();
        assert_closed(&mesh, &format!("{ratios:?}"));
        assert!((plan_area(&mesh) - 10_000.0).abs() < 1e-2);
    }
}

/// 0.8 m2 of ground that is there twice made up for 0.8 m2 that is not there.
#[test]
fn refuses_doubled_ground_however_narrow() {
    let mut terrain = strips(&[(0.0, 5.0), (9.9992, 5.0), (10.0, 5.0)], 0.0, 1000.0);
    terrain.indices.extend_from_within(6..);
    let err = solve(terrain, vec![pad("p", &rect(8.0, 0.0, 10.0008, 1000.0), 4.0, None)]).unwrap_err();
    assert!(err.contains("twice"), "{err}");
    let terrain = TerrainMeshInput {
        origin: [0.0; 3],
        positions: vec![0.0, 0.0, 5.0, 1000.0, 0.0, 5.0, 0.0, 0.0008, 5.0],
        indices: vec![0, 1, 2, 0, 1, 2],
    };
    let err = solve(terrain, vec![pad("p", &rect(0.0, 0.0, 1000.0, 0.0008), 4.0, None)]).unwrap_err();
    assert!(err.contains("twice"), "{err}");
    // Too little to notice on the whole terrain, and half of a small pad.
    let mut terrain = strips(&[(0.0, 5.0), (25.0, 5.0)], 0.0, 1000.0);
    let n = (terrain.positions.len() / 3) as u32;
    terrain.positions.extend([24.95, 20.0, 5.0, 25.0, 20.0, 5.0, 25.0, 20.1, 5.0, 24.95, 20.1, 5.0]);
    terrain.indices.extend([n, n + 1, n + 2, n, n + 2, n + 3]);
    let err = solve(terrain, vec![pad("p", &rect(24.95, 20.0, 25.05, 20.1), 4.0, None)]).unwrap_err();
    assert!(err.contains("twice"), "{err}");
}

/// Its three corners round to one line, and 1.5 m2 of ground were gone.
#[test]
fn refuses_ground_that_rounding_folds_up() {
    let terrain = |x: f64| TerrainMeshInput {
        origin: [0.0; 3],
        positions: vec![x, 0.0, 10.0, x + 0.003, 0.0, 15.0, x, 1000.0, 10.0],
        indices: vec![0, 1, 2],
    };
    let ring = |x: f64| [[x + 0.0005, 100.0], [x + 0.001, 100.0], [x + 0.0005, 200.0]];
    assert!(solve(terrain(70_000.0), vec![pad("p", &ring(70_000.0), 9.0, None)]).unwrap_err().contains("f32"));
    assert!(solve(terrain(0.0), vec![pad("p", &ring(0.0), 9.0, None)]).is_ok());
    // The same strip, with the pad on sound ground elsewhere.
    let apart = |x: f64| {
        let mut both = strips(&[(0.0, 10.0), (5.0, 10.0)], 0.0, 5.0);
        both.positions.extend(terrain(x).positions);
        both.indices.extend([4, 5, 6]);
        solve(both, vec![pad("p", &rect(1.0, 1.0, 2.0, 2.0), 9.0, None)])
    };
    assert!(apart(70_000.0).unwrap_err().contains("f32"));
    assert!(apart(10.0).is_ok());
}

/// 0.1 mm of cut at 4000 m: the summary had it, the drawn surface did not.
#[test]
fn refuses_a_depth_that_rounding_hides() {
    let cut = |level: f64, depth: f64, ratio: Option<f64>| {
        let mut terrain = strips(&[(0.0, level), (100.0, level)], 0.0, 100.0);
        terrain.origin = [2_600_000.0, 1_200_000.0, 0.0];
        let ring = rect(2_600_020.0, 1_200_020.0, 2_600_030.0, 1_200_030.0);
        solve(terrain, vec![pad("p", &ring, level - depth, ratio)])
    };
    for ratio in [None, Some(1.0)] {
        assert!(cut(4000.0, 0.0001, ratio).unwrap_err().contains("f32"));
        assert!(cut(4000.0, 0.0, ratio).is_ok());
        let mesh = cut(4000.0, 0.5, ratio).unwrap().graded_mesh.unwrap();
        assert!((height(&mesh, [2_600_025.01, 1_200_025.02]) - 3999.5).abs() < 1e-3);
    }
}

/// The corners of the terrain are exact, but f32 has no 65536.2.
#[test]
fn refuses_heights_that_only_clipping_made() {
    let rising = |origin: f64| {
        let mut terrain = strips(&[(0.0, 65_536.0 - origin), (100.0, 65_537.0 - origin)], 0.0, 100.0);
        terrain.origin[2] = origin;
        solve(terrain, vec![pad("p", &rect(20.0, 20.0, 30.0, 30.0), 65_530.0, None)])
    };
    assert!(rising(0.0).unwrap_err().contains("f32"));
    assert!(rising(65_536.0).is_ok());
}

/// Batters that the mesh refuses gave a summary all the same.
#[test]
fn a_summary_needs_batters_that_can_be_built() {
    let request = |include_graded_mesh: bool| EarthworksRequest {
        terrain: strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0),
        pads: vec![
            pad("cut", &rect(30.0, 40.0, 40.0, 60.0), 5.0, Some(1.0)),
            pad("fill", &rect(47.0, 40.0, 57.0, 60.0), 15.0, Some(1.0)),
        ],
        include_graded_mesh,
        include_landxml: false,
        landxml_date: None,
        landxml_time: None,
    };
    assert_eq!(compute_earthworks(&request(false)).unwrap_err(), compute_earthworks(&request(true)).unwrap_err());
}

/// Clipping left slivers that f32 could still hold near the origin, but a file could not.
#[test]
fn landxml_takes_a_pad_near_the_origin() {
    let mut random = Random(7);
    let size = 201;
    let mut positions = Vec::new();
    for j in 0..size {
        for i in 0..size {
            let inner = i > 0 && j > 0 && i < size - 1 && j < size - 1;
            let mut jitter = || if inner { random.within(-0.15, 0.15) } else { 0.0 };
            let (x, y) = (i as f64 - 100.0 + jitter(), j as f64 - 100.0 + jitter());
            positions.extend([x, y, 412.0 + 0.03 * x + 0.02 * y + (x * 0.05).sin()]);
        }
    }
    let quads = (0..size as u32 - 1).flat_map(|j| (0..size as u32 - 1).map(move |i| j * size as u32 + i));
    let n = size as u32;
    let indices = quads.flat_map(|a| [a, a + 1, a + n + 1, a, a + n + 1, a + n]).collect();
    let origin = [2_600_100.0, 1_200_100.0, 0.0];
    let ring = [[-6.916, -9.219], [10.877, -6.497], [9.062, 5.365], [-8.731, 2.643]].map(|p| [p[0] + origin[0], p[1] + origin[1]]);
    for moved in 0..3 {
        let ring = ring.map(|p| [p[0] + 0.37 * f64::from(moved), p[1] - 0.21 * f64::from(moved)]);
        let terrain = TerrainMeshInput { origin, positions: positions.clone(), indices: Vec::clone(&indices) };
        let result = solve(terrain, vec![pad("p", &ring, 412.31, Some(1.5))]).unwrap();
        let mesh = result.graded_mesh.unwrap();
        assert_closed_in(&mesh, "near the origin", [origin[0] - 25.0, origin[1] - 25.0, origin[0] + 25.0, origin[1] + 25.0]);
        assert_eq!(written(&result.landxml_surface.unwrap()).len(), mesh.indices.len() / 3);
    }
}

/// The points as a reader of the file gets them, face by face.
fn written(xml: &str) -> Vec<Tri> {
    let points: Vec<[f64; 3]> = xml
        .lines()
        .filter_map(|l| l.strip_prefix("<P id=")?.split_once('>')?.1.strip_suffix("</P>"))
        .map(|l| { let v: Vec<f64> = l.split(' ').map(|v| v.parse().unwrap()).collect(); [v[1], v[0], v[2]] })
        .collect();
    xml.lines()
        .filter_map(|l| l.strip_prefix("<F>")?.strip_suffix("</F>"))
        .map(|l| { let i: Vec<usize> = l.split(' ').map(|v| v.parse().unwrap()).collect(); [0, 1, 2].map(|k| points[i[k] - 1]) })
        .collect()
}

/// Three different X were written as 200.0000, and the face stood upright.
#[test]
fn landxml_keeps_the_ground_under_a_steep_face() {
    let (x0, x1) = (200.000_015_258_789_06_f64, 200.000_045_776_367_2_f64);
    let mesh = GradedTerrainMesh {
        origin: [0.0; 3],
        positions: [x0, 0.0, 10.0, x1, 0.0, 15.0, x0, 1000.0, 10.0].map(|v| v as f32).to_vec(),
        normals: vec![0.0; 9],
        indices: vec![0, 1, 2],
    };
    let faces = written(&crate::landxml_tin::encode_landxml_tin(&mesh, &Stamp::new(Some("2026-12-22"), Some("07:30:00")).unwrap()).unwrap());
    let area = tri_area_2d(faces[0][0], faces[0][1], faces[0][2]);
    let exact = (f64::from(x1 as f32) - f64::from(x0 as f32)) * 500.0;
    assert!((area - exact).abs() < exact * 0.05, "{area} instead of {exact}");
}

/// The file holds the same surface as the mesh.
#[test]
fn landxml_is_the_drawn_surface() {
    let terrain = rough(10, 10.0, |x, y| 10.0 + (x * 0.31).sin() * 2.0 + (y * 0.17).cos());
    let ring = rect(2_600_040.0, 1_200_040.0, 2_600_060.0, 1_200_055.0);
    let result = solve(terrain, vec![pad("p", &ring, 407.0, Some(1.5))]).unwrap();
    let mesh = result.graded_mesh.unwrap();
    assert_closed(&mesh, "file");
    let (drawn, read) = (faces(&mesh), written(&result.landxml_surface.unwrap()));
    assert_eq!(drawn.len(), read.len());
    for (a, b) in drawn.iter().flatten().zip(read.iter().flatten()) {
        assert!((0..3).all(|k| (a[k] - b[k]).abs() < 1e-3), "{a:?} {b:?}");
    }
}

/// #14219: a wall ending mid-edge must share actual edges with both terraces.
#[test]
fn partial_step_has_matching_edges_on_both_pads_and_in_landxml() {
    for reverse in [false, true] {
        let mut pads = vec![
            pad("long", &rect(20.0, 20.0, 40.0, 80.0), 6.0, None),
            pad("short", &rect(40.0, 30.0, 60.0, 50.0), 8.0, None),
        ];
        if reverse { pads.reverse(); }
        let result = solve(strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0), pads).unwrap();
        for surface in [faces(result.graded_mesh.as_ref().unwrap()), written(result.landxml_surface.as_ref().unwrap())] {
            for y in [30.0, 50.0] {
                // #14219: each vertical segment belongs to two walls, with
                // opposite winding. A single 6..10 edge leaves a T-junction.
                let edges = |low, high| {
                    let (a, b) = ([40.0, y, low], [40.0, y, high]);
                    surface.iter().filter(|t| (0..3).any(|i| t[i] == a && t[(i + 1) % 3] == b)).count()
                };
                assert_eq!(edges(6.0, 10.0) + edges(10.0, 6.0), 0, "unsplit wall at y={y}");
                for (low, high) in [(6.0, 8.0), (8.0, 10.0)] {
                    assert_eq!((edges(low, high), edges(high, low)), (1, 1), "wall at y={y}, z={low}..{high}");
                }
            }
            for z in [6.0, 8.0] {
                let (a, b) = ([40.0, 30.0, z], [40.0, 50.0, z]);
                let adjacent: Vec<_> = surface.iter().filter(|t| t.contains(&a) && t.contains(&b)).collect();
                assert_eq!(adjacent.len(), 2, "missing shared edge at {z}: {adjacent:?}");
                assert_eq!(adjacent.iter().filter(|t| t.iter().all(|p| p[2] == z)).count(), 1);
            }
        }
    }
}
