// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14219: slopes around corners on a hillside and beside other pads, around
//! courtyards, and around pads as deep as real ones.

use super::closed_tests::rough;
use super::surface_tests::{faces, pad, plan_area, rect, solve, strips};
use super::*;
use crate::plan_check::MAX_TESTS;

/// Of the angle between a corner's planes, half of 30 degrees.
const HALF: f64 = std::f64::consts::FRAC_PI_6 / 2.0;

fn flat() -> TerrainMeshInput {
    strips(&[(0.0, 10.0), (100.0, 10.0)], 0.0, 100.0)
}

/// Two planes met on a line at 1:4.24, almost as flat as the hill. It ran on for
/// 194 m, and the slopes had 30 times the volume of the pad.
#[test]
fn a_slope_around_a_corner_does_not_run_up_the_hill() {
    let half = 50f64.sqrt();
    let ring = [[300.0, 300.0 - half], [300.0 + half, 300.0], [300.0, 300.0 + half], [300.0 - half, 300.0]]
        .map(|p| [p[0] + 2_600_000.0, p[1] + 1_200_000.0]);
    let result = solve(rough(60, 10.0, |x, _| x / 4.0), vec![pad("p", &ring, 475.0, Some(3.0))]).unwrap();
    let [found] = &result.pads[..] else { panic!("one pad") };
    assert!((found.batter_edge_width_m - 11.2916).abs() < 1e-3, "{}", found.batter_edge_width_m);
    // Twice as far around the corner, which the two widths show.
    assert!((found.batter_footprint_width_m - 24.561).abs() < 1e-2, "{}", found.batter_footprint_width_m);
    assert!((found.batter_cut_volume_m3 - 216.69).abs() < 0.1, "{}", found.batter_cut_volume_m3);
    assert_eq!((found.vertical_batter_length_m, found.vertical_batter_corners), (0.0, 0));
}

/// The cut that joins the two rings counted as 28.28 m of vertical edge, and the
/// corners at both ends of it got no slope.
#[test]
fn slopes_go_around_a_courtyard() {
    let ring = [
        [20.0, 20.0], [60.0, 20.0], [60.0, 60.0], [20.0, 60.0], [20.0, 20.0],
        [35.0, 35.0], [35.0, 45.0], [45.0, 45.0], [45.0, 35.0], [35.0, 35.0],
    ];
    // What is left of the 10 m wide courtyard: a frustum, and a pyramid 5 m high.
    for (depth, left) in [(3.0f64, 156.0), (7.0, 500.0 / 3.0)] {
        let slopes = 160.0 * depth * depth / 2.0 + 4.0 * depth.powi(3) * HALF.tan() + 100.0 * depth - left;
        for side in [1.0, -1.0] {
            let result = solve(flat(), vec![pad("p", &ring, 10.0 - side * depth, Some(1.0))]).unwrap();
            let [found] = &result.pads[..] else { panic!("one pad") };
            let moved = [found.batter_cut_volume_m3, found.batter_fill_volume_m3];
            let (own, other) = if side > 0.0 { (0, 1) } else { (1, 0) };
            assert!((moved[own] - slopes).abs() < 1e-6 && moved[other].abs() < 1e-6, "{moved:?} instead of {slopes}");
            assert_eq!((found.vertical_batter_length_m, found.vertical_batter_corners), (0.0, 0), "{depth} m");
            assert!((found.batter_edge_width_m - depth).abs() < 1e-6);
            assert!((found.batter_footprint_width_m - depth / HALF.cos()).abs() < 1e-6);
            assert!((found.perimeter_m - 200.0).abs() < 1e-6, "{}", found.perimeter_m);
            assert!((plan_area(result.graded_mesh.as_ref().unwrap()) - 10_000.0).abs() < 1e-2);
        }
    }
}

/// Beside its corner 5 m of ground stood upright, and 0 m of edge was reported.
#[test]
fn a_corner_without_a_slope_is_reported() {
    let pads = |ratio| vec![
        pad("sloped", &rect(30.0, 40.0, 40.0, 50.0), 5.0, Some(1.0)),
        pad("beside", &rect(40.0, 40.0, 50.0, 50.0), 5.0, ratio),
    ];
    let result = solve(flat(), pads(None)).unwrap();
    assert_eq!((result.pads[0].vertical_batter_length_m, result.pads[0].vertical_batter_corners), (0.0, 2));
    // The other pad was never asked for a slope.
    assert_eq!(result.pads[1].vertical_batter_corners, 0);
    // The other pad's own slopes leave nothing upright, however steep they are.
    for ratio in [1.0, 0.05] {
        let mut pads = pads(Some(ratio));
        pads[0].batter_slope_ratio = Some(ratio);
        let result = solve(flat(), pads).unwrap();
        assert_eq!(result.pads.iter().map(|pad| pad.vertical_batter_corners).sum::<usize>(), 0, "1:{ratio}");
    }
}

/// Each pad is in the way of the slope around the other one's corner. What covers the
/// ground there is the other pad's slope, 3 m above or below this pad.
#[test]
fn a_corner_beside_a_higher_slope_of_another_pad_is_reported() {
    for level in [5.0, 15.0] {
        let pads = vec![
            pad("south-west", &rect(30.0, 40.0, 40.0, 50.0), level, Some(1.0)),
            pad("north-east", &rect(43.0, 50.0, 53.0, 60.0), level, Some(1.0)),
        ];
        let result = solve(flat(), pads).unwrap();
        for pad in &result.pads {
            assert_eq!((pad.vertical_batter_length_m, pad.vertical_batter_corners), (0.0, 1), "{} at {level}", pad.id);
        }
    }
}

/// Each slope counts what is left of it where they meet, and all of it is there.
#[test]
fn slopes_that_meet_count_the_ground_between_them_once() {
    let pads = vec![
        pad("west", &rect(30.0, 40.0, 40.0, 60.0), 5.0, Some(1.0)),
        pad("east", &rect(47.0, 40.0, 57.0, 60.0), 5.0, Some(1.0)),
    ];
    let result = solve(flat(), pads).unwrap();
    let left: f64 = faces(result.graded_mesh.as_ref().unwrap()).iter()
        .map(|t| tri_area_2d(t[0], t[1], t[2]) * (t[0][2] + t[1][2] + t[2][2]) / 3.0).sum();
    let told = result.total_cut_volume_m3 + result.total_batter_cut_volume_m3;
    assert!((100_000.0 - left - told).abs() < 0.05, "{} instead of {told}", 100_000.0 - left);
    let alone = 60.0 * 12.5 + 4.0 * 125.0 * HALF.tan();
    for pad in &result.pads {
        assert!((pad.batter_cut_volume_m3 - 856.815_217).abs() < 1e-3, "{}", pad.batter_cut_volume_m3);
        assert!(pad.batter_cut_volume_m3 < alone - 20.0, "less than the {alone} of a pit by itself");
    }
}

/// Pads on half-metre terrain, 3 to 11 m deep. The checks grew with the number of
/// thin slope faces that cross a cell, and refused all three from about 8 m on.
fn fits(what: &str, ring: &[[f64; 2]]) {
    let ground = |x: f64, y: f64| 10.0 + (x * 0.13).sin() * 0.8 + (y * 0.17).cos() * 0.6 + x * 0.02;
    let ring: Vec<[f64; 2]> = ring.iter().map(|p| [p[0] + 2_600_080.0, p[1] + 1_200_080.0]).collect();
    for level in [407.0, 401.5] {
        let request = EarthworksRequest {
            terrain: rough(320, 0.5, ground),
            pads: vec![pad(what, &ring, level, Some(1.5))],
            include_graded_mesh: true,
            include_landxml: false,
            landxml_date: None,
            landxml_time: None,
        };
        let (result, budget) = compute(&request).unwrap_or_else(|error| panic!("{what} at {level}: {error}"));
        let used = MAX_TESTS - budget.left();
        println!("{what} at {level}: {used} of {MAX_TESTS}, {:.2} m deep", result.pads[0].max_cut_depth_m);
        assert!(used < MAX_TESTS / 10 * 9, "{what} at {level} uses {used}");
        assert_eq!((result.pads[0].vertical_batter_length_m, result.pads[0].vertical_batter_corners), (0.0, 0));
        assert!(result.total_batter_cut_volume_m3 > 500.0, "{what}");
    }
}

fn turned(width: f64, depth: f64) -> [[f64; 2]; 4] {
    let (sin, cos) = std::f64::consts::FRAC_PI_6.sin_cos();
    rect(-width / 2.0, -depth / 2.0, width / 2.0, depth / 2.0).map(|p| [p[0] * cos - p[1] * sin, p[0] * sin + p[1] * cos])
}

#[test]
fn a_deep_hall_on_fine_terrain_fits_the_budget() {
    fits("100 x 60", &turned(100.0, 60.0));
}

#[test]
fn a_deep_house_on_fine_terrain_fits_the_budget() {
    fits("50 x 30", &turned(50.0, 30.0));
}

#[test]
fn a_deep_round_pad_on_fine_terrain_fits_the_budget() {
    let round: Vec<[f64; 2]> = (0..96).map(|i| {
        let (sin, cos) = (std::f64::consts::TAU * f64::from(i) / 96.0).sin_cos();
        [30.0 * cos, 30.0 * sin]
    }).collect();
    fits("round", &round);
}
