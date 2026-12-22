// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14197: the graded surface covers the terrain exactly once, its batters end
//! where they meet the ground, and LandXML holds every face.

use super::*;

/// Terrain strips along y: `columns` are (x, z).
pub(super) fn strips(columns: &[(f64, f64)], y0: f64, y1: f64) -> TerrainMeshInput {
    TerrainMeshInput {
        origin: [0.0; 3],
        positions: columns.iter().flat_map(|&(x, z)| [x, y0, z, x, y1, z]).collect(),
        indices: (0..columns.len() as u32 - 1)
            .flat_map(|i| [2 * i, 2 * i + 2, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 1])
            .collect(),
    }
}

pub(super) fn pad(id: &str, ring: &[[f64; 2]], z: f64, ratio: Option<f64>) -> GradingPadInput {
    let mut polygon_xy = ring.to_vec();
    polygon_xy.push(ring[0]);
    GradingPadInput { id: id.into(), polygon_xy, target_elevation_m: z, batter_slope_ratio: ratio }
}

pub(super) fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> [[f64; 2]; 4] {
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

pub(super) fn solve(terrain: TerrainMeshInput, pads: Vec<GradingPadInput>) -> Result<EarthworksResult, String> {
    compute_earthworks(&EarthworksRequest {
        terrain,
        pads,
        include_graded_mesh: true,
        include_landxml: true,
        landxml_date: Some("2026-12-22".into()),
        landxml_time: Some("07:30:00".into()),
    })
}

pub(super) fn faces(mesh: &GradedTerrainMesh) -> Vec<[[f64; 3]; 3]> {
    let at = |i: u32| std::array::from_fn(|k| mesh.origin[k] + f64::from(mesh.positions[i as usize * 3 + k]));
    mesh.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect()
}

pub(super) fn plan_area(mesh: &GradedTerrainMesh) -> f64 {
    faces(mesh).iter().map(|t| tri_area_2d(t[0], t[1], t[2])).sum()
}

/// Height of the surface at a point inside exactly one face.
pub(super) fn height(mesh: &GradedTerrainMesh, p: [f64; 2]) -> f64 {
    let found: Vec<f64> = faces(mesh)
        .iter()
        .filter_map(|t| {
            let whole = crate::geom2d::cross_2d([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
            let part = |a: [f64; 3], b: [f64; 3]| crate::geom2d::cross_2d([a[0], a[1]], [b[0], b[1]], p) / whole;
            let w = [part(t[1], t[2]), part(t[2], t[0]), part(t[0], t[1])];
            (whole.abs() > 1e-6 && w.iter().all(|w| *w > 0.0)).then(|| (0..3).map(|i| w[i] * t[i][2]).sum())
        })
        .collect();
    assert_eq!(found.len(), 1, "{p:?} is covered {} times", found.len());
    found[0]
}

/// A doubled triangle made up for the half of the pad that has no terrain.
#[test]
fn refuses_terrain_that_covers_the_same_ground_twice() {
    let mut terrain = strips(&[(0.0, 5.0), (25.0, 5.0)], 0.0, 100.0);
    assert!(solve(terrain.clone(), vec![pad("p", &rect(5.0, 20.0, 15.0, 30.0), 4.0, None)]).is_ok());
    terrain.indices.extend_from_within(..);
    let err = solve(terrain, vec![pad("p", &rect(20.0, 20.0, 30.0, 30.0), 4.0, None)]).unwrap_err();
    assert!(err.contains("twice"), "{err}");
}

/// Two pits 7 m apart, 5 m deep at 1:1. Their batters meet half way, 3.5 m up.
#[test]
fn batters_that_meet_share_the_ground_between_them() {
    let pads = vec![
        pad("west", &rect(30.0, 40.0, 40.0, 60.0), 5.0, Some(1.0)),
        pad("east", &rect(47.0, 40.0, 57.0, 60.0), 5.0, Some(1.0)),
    ];
    let mesh = solve(strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0), pads).unwrap().graded_mesh.unwrap();
    assert!((plan_area(&mesh) - 10_000.0).abs() < 1e-2, "{}", plan_area(&mesh));
    for (x, z) in [(41.01, 6.01), (43.41, 8.41), (43.61, 8.39), (46.03, 5.97), (35.02, 5.0), (25.03, 9.97), (10.01, 10.0)] {
        let found = height(&mesh, [x, 50.013]);
        assert!((found - z).abs() < 1e-3, "x {x}: {found} instead of {z}");
    }
}

/// The batters of an inner corner reach over each other.
#[test]
fn an_l_shaped_pad_keeps_one_surface_in_its_inner_corner() {
    let ring = [[20.0, 20.0], [60.0, 20.0], [60.0, 40.0], [40.0, 40.0], [40.0, 60.0], [20.0, 60.0]];
    for (target, sign) in [(5.0, 1.0), (15.0, -1.0)] {
        let pads = vec![pad("l", &ring, target, Some(1.0))];
        let mesh = solve(strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0), pads).unwrap().graded_mesh.unwrap();
        assert!((plan_area(&mesh) - 10_000.0).abs() < 1e-2, "{}", plan_area(&mesh));
        for (p, out) in [([41.01, 43.02], 1.01), ([44.03, 41.02], 1.02), ([47.01, 41.52], 1.52)] {
            let found = height(&mesh, p);
            assert!((found - (target + sign * out)).abs() < 1e-3, "{p:?}: {found}");
        }
    }
}

#[test]
fn a_cut_and_a_fill_cannot_share_the_ground_between_them() {
    let pads = vec![
        pad("cut", &rect(30.0, 40.0, 40.0, 60.0), 5.0, Some(1.0)),
        pad("fill", &rect(47.0, 40.0, 57.0, 60.0), 15.0, Some(1.0)),
    ];
    let err = solve(strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0), pads).err().unwrap();
    assert!(err.contains("cut batter and a fill batter"), "{err}");
}

/// Stepping towards the toe diverged where the ground falls 1 in 4 below a 1:3
/// batter that fills out over it, and a vertical wall was drawn without a word.
#[test]
fn toes_are_found_on_every_slope_that_has_one() {
    // Fill to 10 over ground at 8 that falls by 1 in 4 from x = 30: 3 * (2 + w / 4) = w.
    let falling = || strips(&[(0.0, 8.0), (30.0, 8.0), (110.0, -12.0)], 0.0, 100.0);
    let square = rect(20.0, 40.0, 30.0, 50.0);
    let result = solve(falling(), vec![pad("fill", &square, 10.0, Some(3.0))]).unwrap();
    // Around a corner the planes are 30 degrees apart and run on until they meet.
    let corner = 1.0 / (std::f64::consts::PI / 12.0).cos();
    assert!((result.pads[0].batter_edge_width_m - 24.0).abs() < 1e-6);
    assert!((result.pads[0].batter_footprint_width_m - 24.0 * corner).abs() < 1e-6, "{}", result.pads[0].batter_footprint_width_m);
    assert_eq!(result.pads[0].vertical_batter_length_m, 0.0);
    let mesh = result.graded_mesh.unwrap();
    assert!((height(&mesh, [42.02, 45.01]) - 5.993_333).abs() < 1e-3);
    // At 1:4 the batter runs beside the ground for ever. The edge is vertical and says so.
    let result = solve(falling(), vec![pad("fill", &square, 10.0, Some(4.0))]).unwrap();
    assert!((result.pads[0].vertical_batter_length_m - 10.0).abs() < 1e-6);
    assert_eq!(result.pads[0].vertical_batter_corners, 2, "at both ends of that edge");
    assert!((result.pads[0].batter_footprint_width_m - 8.0 * corner).abs() < 1e-6, "the other three edges");
}

/// A batter may run beside a neighbour, but not through it.
#[test]
fn batters_stop_at_other_pads() {
    let flat = || strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0);
    let pads = vec![
        pad("deep", &rect(30.0, 40.0, 40.0, 60.0), 5.0, Some(1.0)),
        pad("beside", &rect(42.0, 40.0, 43.0, 60.0), 10.0, None),
    ];
    let result = solve(flat(), pads).unwrap();
    assert!((result.pads[0].vertical_batter_length_m - 20.0).abs() < 1e-6);
    let pads = vec![
        pad("south", &rect(30.0, 40.0, 40.0, 50.0), 8.0, Some(1.0)),
        pad("north-east", &rect(40.0, 50.0, 50.0, 60.0), 10.0, None),
    ];
    // The batter goes round every corner but the one that the other pad takes.
    let result = solve(flat(), pads).unwrap();
    assert_eq!(result.pads[0].vertical_batter_length_m, 0.0);
    let mesh = result.graded_mesh.unwrap();
    assert!((plan_area(&mesh) - 10_000.0).abs() < 1e-2);
    assert!((height(&mesh, [41.01, 49.02]) - 9.01).abs() < 1e-3, "east of the pit");
    assert!((height(&mesh, [39.02, 51.01]) - 9.01).abs() < 1e-3, "north of the pit");
    assert!((height(&mesh, [41.01, 51.02]) - 10.0).abs() < 1e-3, "the other pad");
}

/// Half of the faces of a 0.3 mm excavation were left out without a word.
#[test]
fn landxml_holds_every_face() {
    for depth in [0.0003, 0.000_02, 3.5] {
        let pads = vec![pad("p", &rect(20.0, 20.0, 30.0, 30.0), 5.0 - depth, None)];
        let result = solve(strips(&[(0.0, 5.0), (100.0, 5.0)], 0.0, 100.0), pads).unwrap();
        let xml = result.landxml_surface.unwrap();
        assert_eq!(xml.matches("<F>").count(), result.graded_mesh.unwrap().indices.len() / 3, "{depth} m deep");
        // The points still differ after they were written out.
        let points: std::collections::HashSet<&str> =
            xml.lines().filter_map(|l| l.strip_prefix("<P id=")?.split_once('>').map(|(_, p)| p)).collect();
        assert_eq!(points.len(), xml.matches("<P id=").count());
    }
}

/// f32 cannot hold millimetres at these distances from the origin.
#[test]
fn refuses_an_origin_too_far_from_the_terrain() {
    let moved = |offset: [f64; 3], origin: [f64; 3]| {
        let mut terrain = strips(&[(0.0, 5.0), (100.0, 5.0)], 0.0, 100.0);
        for p in terrain.positions.chunks_exact_mut(3) {
            for k in 0..3 { p[k] += offset[k] - origin[k]; }
        }
        terrain.origin = origin;
        let ring = rect(20.0, 20.0, 30.0, 30.0).map(|p| [p[0] + offset[0], p[1] + offset[1]]);
        solve(terrain, vec![pad("p", &ring, 4.0 + offset[2], None)])
    };
    for offset in [[0.0, 0.0, 100_000_000.25], [10_000_020.25, 0.0, 0.0]] {
        assert!(moved(offset, [0.0; 3]).unwrap_err().contains("f32"));
        assert!(moved(offset, offset).is_ok());
    }
}

/// #14219: each ring and the terrain are individually legal. Their combined
/// clipping cost must be rejected before the repeated terrain is indexed.
#[test]
fn rejects_excessive_clipping_across_pads_even_without_mesh_output() {
    let mut terrain = strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0);
    terrain.indices = terrain.indices.repeat(250_000);
    let circle = |n, x| {
        let ring: Vec<_> = (0..n).map(|i| {
            let angle = std::f64::consts::TAU * f64::from(i) / f64::from(n);
            [x + angle.cos(), 10.0 + angle.sin()]
        }).collect();
        pad("circle", &ring, 5.0, None)
    };
    for pads in [vec![circle(4095, 10.0)], vec![circle(60, 10.0), circle(60, 20.0)]] {
        let request = EarthworksRequest { terrain: terrain.clone(), pads, include_graded_mesh: false, include_landxml: false, landxml_date: None, landxml_time: None };
        let err = compute_earthworks(&request).unwrap_err();
        assert!(err.contains("clipping work budget exceeded"), "{err}");
    }
}
