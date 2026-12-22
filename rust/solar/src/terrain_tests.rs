// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn flat_input() -> Value {
    json!({
        "near": {"size": 3, "step": 500.0, "heights": (vec![0.0; 9])},
        "far": {"size": 5, "step": 500.0, "heights": (vec![0.0; 25])},
        "origin": [10.0, 20.0, 30.0],
        "east": [0.0, 0.0, 1.0],
        "north": [1.0, 0.0, 0.0],
        "observerHeight": 0.0
    })
}

#[test]
fn triangles_follow_rotated_viewer_axes_with_upward_winding() {
    let mut input = flat_input();
    input["near"]["heights"][4] = json!(7.0);
    let output = terrain(&input).unwrap();
    let triangles: Vec<f64> = serde_json::from_value(output["triangles"].clone()).unwrap();
    assert_eq!(triangles.len(), 4 * 18);
    assert_eq!(
        &triangles[..9],
        &[-490.0, 20.0, -470.0, -490.0, 20.0, 30.0, 10.0, 27.0, 30.0]
    );
}

#[test]
fn horizon_samples_clockwise_beyond_near_mesh_with_curvature() {
    let mut input = flat_input();
    input["far"]["heights"][12] = json!(9000.0);
    input["far"]["heights"][14] = json!(100.0);
    let output = terrain(&input).unwrap();
    let horizon: Vec<f64> = serde_json::from_value(output["horizon"].clone()).unwrap();
    assert_eq!(horizon.len(), 720);
    let expected_east = (100.0 - 1000.0_f64.powi(2) / (2.0 * EARTH_RADIUS))
        .atan2(1000.0)
        .to_degrees();
    assert!((horizon[180] - expected_east).abs() < 1e-10);
    assert_eq!(horizon[0], 0.0);
    assert_eq!(horizon[360], 0.0);
    assert_eq!(horizon[540], 0.0);
    assert!(horizon[179] > 5.0 && horizon[181] > 5.0);

    input["observerHeight"] = json!(100.0);
    let raised = terrain(&input).unwrap();
    assert!(raised["horizon"][180].as_f64().unwrap() < 0.0);
}

#[test]
fn rejects_invalid_grid_dimensions() {
    let mut input = flat_input();
    input["near"]["size"] = json!(4);
    assert!(terrain(&input).unwrap_err().contains("near terrain grid"));
}

#[test]
fn includes_far_grid_crossings_13850() {
    let mut input = flat_input();
    input["near"]["step"] = json!(350);
    input["far"] = json!({"size":7,"step":200,"heights":vec![0;49]});
    input["far"]["heights"][38] = json!(1000);
    let output = terrain(&input).unwrap();
    assert!(output["horizon"][0].as_f64().unwrap() > 68.0);
    assert_eq!(output["profiles"][0][1][1], 400.0);
}

#[test]
fn flat_negative_horizon_keeps_its_actual_peak_distance() {
    // #13850
    let mut scene = flat_input();
    scene["near"]["heights"] = json!(vec![-1; 9]);
    let output = terrain(&scene).unwrap();
    assert!(output["horizon"][0].as_f64().unwrap() < 0.0);
    assert_eq!(output["profiles"][0][0][1], 500.0);
}

#[test]
fn rounded_vertical_horizon_retains_first_sample_13850() {
    let mut scene = flat_input();
    scene["observerHeight"] = json!(1e20);
    assert_eq!(terrain(&scene).unwrap()["horizon"][0], -90.);
}

#[test]
fn mirrored_distant_grid_faces_up_13850() {
    let mut input = flat_input();
    input["east"] = json!([1, 0, 0]);
    input["north"] = json!([0, 0, 1]);
    let data: Vec<f64> =
        serde_json::from_value(terrain(&input).unwrap()["distant"].clone()).unwrap();
    assert!(data
        .chunks_exact(9)
        .any(|v| (v[5] - v[2]) * (v[6] - v[0]) - (v[3] - v[0]) * (v[8] - v[2]) > 0.));
    assert!(data
        .chunks_exact(9)
        .all(|v| (v[5] - v[2]) * (v[6] - v[0]) - (v[3] - v[0]) * (v[8] - v[2]) >= 0.));
}

#[test]
fn horizon_follows_distant_triangle_diagonal_13850() {
    let mut scene = flat_input();
    scene["near"]["step"] = json!(10);
    scene["far"]["step"] = json!(100);
    scene["far"]["heights"][13] = json!(100);
    scene["observerHeight"] = json!(10);
    assert!(terrain(&scene).unwrap()["horizon"][53].as_f64().unwrap() < 0.);
}

#[test]
fn horizon_includes_boundary_wall_13850() {
    let mut scene = flat_input();
    scene["near"]["heights"] = json!(vec![100; 9]);
    let output = terrain(&scene).unwrap();
    for bin in [0, 53, 180, 360, 540] {
        let (e, n) = (TAU * bin as f64 / 720.).sin_cos();
        let distance = 500. / e.abs().max(n.abs());
        assert!(
            (output["horizon"][bin].as_f64().unwrap() - 100_f64.atan2(distance).to_degrees()).abs()
                < 1e-9
        );
        assert_eq!(output["profiles"][bin][0][1], distance);
    }
}

#[test]
fn seam_midpoint_lies_on_curved_far_mesh_edge_13850() {
    let mut scene = flat_input();
    scene["near"] = json!({"size":5,"step":10000,"heights":vec![0;25]});
    scene["far"]["step"] = json!(50000);
    scene["origin"] = json!([0, 0, 0]);
    let data: TerrainInput = serde_json::from_value(scene).unwrap();
    let expected = (data.altitude(20000., 0.) + data.altitude(20000., 20000.)) / 2.;
    let mesh = data.distant_mesh(1.);
    let mut count = 0;
    for p in mesh
        .chunks_exact(3)
        .filter(|p| p[0].abs() == 10000. && p[2].abs() == 20000. && p[1] < 0.)
    {
        assert!((p[1] - expected).abs() < 1e-9, "{p:?} vs {expected}");
        count += 1;
    }
    assert!(count >= 4);
}

#[test]
fn terrain_rejects_tilted_site_axes_13850() {
    for axis in ["east", "north"] {
        let mut scene = flat_input();
        scene[axis][1] = json!(1);
        assert!(terrain(&scene).is_err());
    }
}

#[test]
fn raised_far_rim_faces_site_13850() {
    for sign in [-1., 1.] {
        let mut scene = flat_input();
        scene["origin"] = json!([0,0,0]);
        scene["east"][2] = json!(sign);
        scene["far"]["heights"] = json!(vec![10;25]);
        let data: TerrainInput = serde_json::from_value(scene).unwrap();
        let mut walls = 0;
        for t in data.distant_mesh(sign).chunks_exact(9) {
            let [ax, ay, az] = [t[3]-t[0], t[4]-t[1], t[5]-t[2]];
            let [bx, by, bz] = [t[6]-t[0], t[7]-t[1], t[8]-t[2]];
            if az * bx == ax * bz {
                assert!((ay*bz - az*by) * t[0] + (ax*by - ay*bx) * t[2] < 0.);
                walls += 1;
            }
        }
        assert_eq!(walls, 16);
    }
}

#[test]
fn crossing_seam_triangles_stay_on_one_side_of_near_plane_13850() {
    let mut data: TerrainInput = serde_json::from_value(flat_input()).unwrap();
    data.origin = [0.;3];
    for (i,h) in data.far.heights.iter_mut().enumerate() {
        *h = if i % 5 < 2 { -10. } else { 10. };
    }
    let mut crossings = 0;
    for t in data.distant_mesh(1.).chunks_exact(9) {
        if t[0] == t[3] && t[3] == t[6] && t[0].abs() == 500. {
            assert!(t[1]*t[4] >= 0. && t[4]*t[7] >= 0. && t[1]*t[7] >= 0.);
            if t.chunks_exact(3).any(|v| v[1] == 0. && v[2] > -500. && v[2] < 0.) {
                crossings += 1;
            }
        }
    }
    assert_eq!(crossings, 4);
}

#[test]
fn profile_distance_follows_scaled_and_skewed_mesh_13850() {
    let mut input = flat_input();
    input["east"] = json!([2, 0, 0]);
    input["north"] = json!([1, 0, -1]);
    input["far"]["heights"][14] = json!(100.);
    input["far"]["heights"][24] = json!(100.);
    let output = terrain(&input).unwrap();
    for (bin, distance, r2) in [(180, 2000., 1e6), (90, 1000. * 10_f64.sqrt(), 2e6)] {
        let expected = (100. - r2 / (2. * EARTH_RADIUS)).atan2(distance).to_degrees();
        let peak = output["profiles"][bin].as_array().unwrap().last().unwrap();
        assert!((peak[1].as_f64().unwrap() - distance).abs() < 1e-8);
        assert!((peak[0].as_f64().unwrap() - expected).abs() < 1e-8);
    }
}
