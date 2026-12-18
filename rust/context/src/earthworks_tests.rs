// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::geom2d::{point_in_poly_xy, tri_area_2d};

fn flat_terrain(z: f64) -> TerrainMeshInput {
    TerrainMeshInput {
        origin: [500_000.0, 5_200_000.0, 0.0],
        positions: vec![0.0, 0.0, z, 100.0, 0.0, z, 100.0, 100.0, z, 0.0, 100.0, z],
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

fn world_pt(mesh: &GradedTerrainMesh, idx: u32) -> [f64; 3] {
    let i = idx as usize * 3;
    [
        mesh.origin[0] + f64::from(mesh.positions[i]),
        mesh.origin[1] + f64::from(mesh.positions[i + 1]),
        mesh.origin[2] + f64::from(mesh.positions[i + 2]),
    ]
}

fn count_tag(xml: &str, open_tag: &str) -> usize {
    xml.matches(open_tag).count()
}

#[test]
fn analytical_cut_fill_and_sloped_zero_contour_split_are_exact() {
    // Sloped plane z(x) = x / 10 over [0, 100] x [0, 100], pad over [20, 60] x [20, 60] at z_pad = 4.0:
    // For x in [20, 40]: fill depth goes linearly from 2m to 0m -> area = 20*40 = 800 m2, avg = 1m -> fill = 800 m3.
    // For x in [40, 60]: cut depth goes linearly from 0m to 2m  -> area = 20*40 = 800 m2, avg = 1m -> cut  = 800 m3.
    let terrain = TerrainMeshInput {
        origin: [0.0, 0.0, 0.0],
        positions: vec![0.0, 0.0, 0.0, 100.0, 0.0, 10.0, 100.0, 100.0, 10.0, 0.0, 100.0, 0.0],
        indices: vec![0, 1, 2, 0, 2, 3],
    };
    let pad_ring = vec![[20.0, 20.0], [60.0, 20.0], [60.0, 60.0], [20.0, 60.0], [20.0, 20.0]];
    let res = compute_earthworks(&EarthworksRequest {
        terrain,
        pads: vec![GradingPadInput {
            id: "basement".into(),
            polygon_xy: pad_ring.clone(),
            target_elevation_m: 4.0,
            batter_slope_ratio: Some(1.5),
        }],
        include_graded_mesh: true,
        include_landxml: true,
    }).unwrap();

    assert!((res.total_cut_volume_m3 - 800.0).abs() < 1e-6, "cut={}", res.total_cut_volume_m3);
    assert!((res.total_fill_volume_m3 - 800.0).abs() < 1e-6, "fill={}", res.total_fill_volume_m3);
    assert!(res.total_net_volume_m3.abs() < 1e-6);
    assert!((res.total_cut_area_m2 - 800.0).abs() < 1e-6);
    assert!((res.total_fill_area_m2 - 800.0).abs() < 1e-6);
    assert!((res.pads[0].max_cut_depth_m - 2.0).abs() < 1e-6);
    assert!((res.pads[0].max_fill_depth_m - 2.0).abs() < 1e-6);
    assert!((res.pads[0].batter_footprint_width_m - 3.0).abs() < 1e-6);

    let mesh = res.graded_mesh.as_ref().unwrap();
    assert!(mesh.indices.len() >= 18);

    // Every triangle whose XY centroid lies strictly inside the pad must be at pad target_z = 4.0
    // (zero unclipped terrain triangles left inside the pad!).
    let mut total_projected_area = 0.0;
    let mut batter_faces = 0usize;
    for f in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (world_pt(mesh, f[0]), world_pt(mesh, f[1]), world_pt(mesh, f[2]));
        let area = tri_area_2d(a, b, c);
        let nz = f64::from(mesh.normals[f[0] as usize * 3 + 2]);
        if nz > 0.01 {
            total_projected_area += area;
        }
        let cx = (a[0] + b[0] + c[0]) / 3.0;
        let cy = (a[1] + b[1] + c[1]) / 3.0;
        if point_in_poly_xy([cx, cy], &pad_ring) {
            assert!(
                (a[2] - 4.0).abs() < 1e-4 && (b[2] - 4.0).abs() < 1e-4 && (c[2] - 4.0).abs() < 1e-4,
                "terrain triangle leaked inside pad: z=({}, {}, {})",
                a[2], b[2], c[2]
            );
        } else if (a[2] - 4.0).abs() < 1e-4 || (b[2] - 4.0).abs() < 1e-4 || (c[2] - 4.0).abs() < 1e-4 {
            // Sloped batter face connecting pad boundary (z=4.0) to terrain outside pad.
            if nz > 0.01 && nz < 0.99 {
                batter_faces += 1;
            }
        }
    }
    assert!(batter_faces >= 4, "expected sloped batter faces connecting pad boundary to terrain");
    // Exact 100m x 100m = 10,000 m2 coverage: zero double surfaces and zero jagged holes!
    assert!(
        (total_projected_area - 10_000.0).abs() < 1e-2,
        "projected XY area mismatch (double surface or hole): {total_projected_area}"
    );

    let xml = res.landxml_surface.as_ref().unwrap();
    assert!(xml.contains("<LandXML"));
    let pnts = count_tag(xml, "<P id=");
    let faces = count_tag(xml, "<F>");
    assert!(faces > 0 && pnts > 0);
    assert!(
        pnts < faces * 3,
        "LandXML <Pnts> ({pnts}) must be welded/deduplicated (< faces*3 = {})",
        faces * 3
    );
}

#[test]
fn vertical_bench_excavation_clips_terrain_cleanly_and_welds_landxml() {
    // 10m x 10m pad excavated 3.5m below flat terrain at z = 412.5m -> exact 350.0 m3 cut.
    let pad_ring = vec![
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
        [500_010.0, 5_200_010.0],
    ];
    let res = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(412.5),
        pads: vec![GradingPadInput {
            id: "pad-1".into(),
            polygon_xy: pad_ring.clone(),
            target_elevation_m: 409.0,
            batter_slope_ratio: None,
        }],
        include_graded_mesh: true,
        include_landxml: true,
    }).unwrap();
    assert!((res.total_cut_volume_m3 - 350.0).abs() < 1e-6);
    assert_eq!(res.total_fill_volume_m3, 0.0);

    let mesh = res.graded_mesh.as_ref().unwrap();
    let mut horizontal_area = 0.0;
    let mut bench_wall_tris = 0usize;
    let mut pad_corners_touched_by_walls = 0usize;
    let corners = [
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
    ];
    for f in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (world_pt(mesh, f[0]), world_pt(mesh, f[1]), world_pt(mesh, f[2]));
        let nz = f64::from(mesh.normals[f[0] as usize * 3 + 2]);
        if nz.abs() < 1e-3 {
            bench_wall_tris += 1;
            for v in [a, b, c] {
                if (v[2] - 409.0).abs() < 1e-3
                    && corners.iter().any(|k| (v[0] - k[0]).abs() < 1e-3 && (v[1] - k[1]).abs() < 1e-3)
                {
                    pad_corners_touched_by_walls += 1;
                }
            }
        } else {
            horizontal_area += tri_area_2d(a, b, c);
            let cx = (a[0] + b[0] + c[0]) / 3.0;
            let cy = (a[1] + b[1] + c[1]) / 3.0;
            if point_in_poly_xy([cx, cy], &pad_ring) {
                assert!(
                    (a[2] - 409.0).abs() < 1e-3 && (b[2] - 409.0).abs() < 1e-3 && (c[2] - 409.0).abs() < 1e-3,
                    "terrain surface overlapped pad interior"
                );
            } else {
                assert!(
                    (a[2] - 412.5).abs() < 1e-3 && (b[2] - 412.5).abs() < 1e-3 && (c[2] - 412.5).abs() < 1e-3,
                    "exterior terrain should remain at z=412.5"
                );
            }
        }
    }
    assert!(bench_wall_tris >= 8, "expected vertical bench walls around all 4 pad edges, got {bench_wall_tris}");
    assert!(pad_corners_touched_by_walls >= 4, "bench walls must connect cleanly to pad corners");
    assert!(
        (horizontal_area - 10_000.0).abs() < 1e-2,
        "horizontal area must exactly partition 10,000 m2 without overlap or holes: {horizontal_area}"
    );

    let xml = res.landxml_surface.as_ref().unwrap();
    let pnts = count_tag(xml, "<P id=");
    let faces = count_tag(xml, "<F>");
    assert!(pnts < faces * 3, "expected deduplicated LandXML <Pnts>={pnts} < faces*3={}", faces * 3);
}

#[test]
fn pure_excavation_without_mesh_omits_graded_mesh() {
    let res = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(412.5),
        pads: vec![GradingPadInput {
            id: "pad-1".into(),
            polygon_xy: vec![
                [500_010.0, 5_200_010.0],
                [500_020.0, 5_200_010.0],
                [500_020.0, 5_200_020.0],
                [500_010.0, 5_200_020.0],
                [500_010.0, 5_200_010.0],
            ],
            target_elevation_m: 409.0,
            batter_slope_ratio: None,
        }],
        include_graded_mesh: false,
        include_landxml: false,
    }).unwrap();
    assert!((res.total_cut_volume_m3 - 350.0).abs() < 1e-6);
    assert!(res.graded_mesh.is_none());
    assert!(res.landxml_surface.is_none());
}

#[test]
fn issue_13888_rejects_identical_overlapping_pads() {
    let square = vec![
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
        [500_010.0, 5_200_010.0],
    ];
    let err = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(100.0),
        pads: vec![
            GradingPadInput { id: "pad-a".into(), polygon_xy: square.clone(), target_elevation_m: 99.0, batter_slope_ratio: None },
            GradingPadInput { id: "pad-b".into(), polygon_xy: square, target_elevation_m: 99.0, batter_slope_ratio: None },
        ],
        include_graded_mesh: true,
        include_landxml: false,
    })
    .unwrap_err();
    assert!(err.contains("overlap"), "unexpected error: {err}");
}

#[test]
fn issue_13888_rejects_partially_overlapping_pads() {
    let pad_a = vec![
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
        [500_010.0, 5_200_010.0],
    ];
    let pad_b = vec![
        [500_015.0, 5_200_015.0],
        [500_025.0, 5_200_015.0],
        [500_025.0, 5_200_025.0],
        [500_015.0, 5_200_025.0],
        [500_015.0, 5_200_015.0],
    ];
    let err = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(100.0),
        pads: vec![
            GradingPadInput { id: "pad-a".into(), polygon_xy: pad_a, target_elevation_m: 99.0, batter_slope_ratio: None },
            GradingPadInput { id: "pad-b".into(), polygon_xy: pad_b, target_elevation_m: 98.0, batter_slope_ratio: None },
        ],
        include_graded_mesh: false,
        include_landxml: false,
    })
    .unwrap_err();
    assert!(err.contains("overlap"), "unexpected error: {err}");
}

#[test]
fn issue_13888_allows_edge_touching_adjacent_pads_without_double_counting() {
    let pad_a = vec![
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
        [500_010.0, 5_200_010.0],
    ];
    let pad_b = vec![
        [500_020.0, 5_200_010.0],
        [500_030.0, 5_200_010.0],
        [500_030.0, 5_200_020.0],
        [500_020.0, 5_200_020.0],
        [500_020.0, 5_200_010.0],
    ];
    let res = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(100.0),
        pads: vec![
            GradingPadInput { id: "pad-a".into(), polygon_xy: pad_a, target_elevation_m: 99.0, batter_slope_ratio: None },
            GradingPadInput { id: "pad-b".into(), polygon_xy: pad_b, target_elevation_m: 99.0, batter_slope_ratio: None },
        ],
        include_graded_mesh: true,
        include_landxml: false,
    })
    .unwrap();
    assert!((res.total_cut_volume_m3 - 200.0).abs() < 1e-6);
    assert!((res.total_cut_area_m2 - 200.0).abs() < 1e-6);
    let mesh = res.graded_mesh.expect("graded mesh");
    let seam_tris = mesh
        .indices
        .chunks_exact(3)
        .filter(|tri| {
            tri.iter()
                .all(|&idx| (world_pt(&mesh, idx)[0] - 500_020.0).abs() < 1e-4)
        })
        .count();
    assert_eq!(seam_tris, 0, "equal-height adjacent pads must not emit duplicate internal seam walls");
}

#[test]
fn issue_13888_emits_single_step_wall_between_adjacent_pads_of_different_heights() {
    let pad_a = vec![
        [500_010.0, 5_200_010.0],
        [500_020.0, 5_200_010.0],
        [500_020.0, 5_200_020.0],
        [500_010.0, 5_200_020.0],
        [500_010.0, 5_200_010.0],
    ];
    let pad_b = vec![
        [500_020.0, 5_200_010.0],
        [500_030.0, 5_200_010.0],
        [500_030.0, 5_200_020.0],
        [500_020.0, 5_200_020.0],
        [500_020.0, 5_200_010.0],
    ];
    let res = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(100.0),
        pads: vec![
            GradingPadInput { id: "pad-a".into(), polygon_xy: pad_a, target_elevation_m: 99.0, batter_slope_ratio: None },
            GradingPadInput { id: "pad-b".into(), polygon_xy: pad_b, target_elevation_m: 97.0, batter_slope_ratio: None },
        ],
        include_graded_mesh: true,
        include_landxml: false,
    })
    .unwrap();
    let mesh = res.graded_mesh.expect("graded mesh");
    let seam_tris: Vec<[f64; 2]> = mesh
        .indices
        .chunks_exact(3)
        .filter(|tri| {
            tri.iter()
                .all(|&idx| (world_pt(&mesh, idx)[0] - 500_020.0).abs() < 1e-4)
        })
        .map(|tri| {
            let zs = [
                world_pt(&mesh, tri[0])[2],
                world_pt(&mesh, tri[1])[2],
                world_pt(&mesh, tri[2])[2],
            ];
            let min_z = zs.iter().copied().fold(f64::INFINITY, f64::min);
            let max_z = zs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            [min_z, max_z]
        })
        .collect();
    assert_eq!(seam_tris.len(), 2, "expected single step-wall quad (2 tris) between 99m and 97m pads");
    for [min_z, max_z] in seam_tris {
        assert!((min_z - 97.0).abs() < 1e-4 && (max_z - 99.0).abs() < 1e-4, "step wall must span [97, 99], got [{min_z}, {max_z}]");
    }
}

#[test]
fn issue_13888_rejects_small_identical_overlapping_squares() {
    let tiny = vec![
        [500_010.0, 5_200_010.0],
        [500_010.001_2, 5_200_010.0],
        [500_010.001_2, 5_200_010.001_2],
        [500_010.0, 5_200_010.001_2],
        [500_010.0, 5_200_010.0],
    ];
    let err = compute_earthworks(&EarthworksRequest {
        terrain: flat_terrain(100.0),
        pads: vec![
            GradingPadInput { id: "tiny-a".into(), polygon_xy: tiny.clone(), target_elevation_m: 99.0, batter_slope_ratio: None },
            GradingPadInput { id: "tiny-b".into(), polygon_xy: tiny, target_elevation_m: 99.0, batter_slope_ratio: None },
        ],
        include_graded_mesh: false,
        include_landxml: false,
    })
    .unwrap_err();
    assert!(err.contains("overlap"), "unexpected error: {err}");
}
