// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14197: what surfaces, height grids and seams may lose when they are emitted
//! as f32, judged on the emitted vertices.

use ifc_lite_city_model::{
    build_height_grid, build_height_grid_seam, parse_cityjson, CityError, CityModel, GridLatticeKey, HeightGrid,
    Limits, ParseOptions, SeamBridgeInput, SeamSide,
};
use serde_json::{json, Value};

fn surface(vertices: Value, rings: Value) -> CityModel {
    let source = json!({
        "type": "CityJSON", "version": "2.0",
        "transform": {"scale": [1.0, 1.0, 1.0], "translate": [0.0, 0.0, 0.0]},
        "vertices": vertices,
        "CityObjects": {"building": {"type": "Building",
            "geometry": [{"type": "MultiSurface", "lod": "2", "boundaries": [rings]}]}}
    });
    parse_cityjson(&serde_json::to_vec(&source).unwrap(), &ParseOptions::default()).unwrap()
}

fn grid(width: usize, positions: Vec<[f64; 3]>) -> HeightGrid {
    let count = positions.len();
    HeightGrid { width, height: count / width, positions, valid: vec![true; count], metadata: json!({}) }
}

fn lattice(xs: &[f64], ys: &[f64]) -> HeightGrid {
    grid(xs.len(), ys.iter().flat_map(|&y| xs.iter().map(move |&x| [x, y, 10.0])).collect())
}

fn seam(side: SeamSide, grid_a: HeightGrid, grid_b: HeightGrid, limits: &Limits) -> Result<Option<CityModel>, CityError> {
    let key = GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "DSM".into(),
        sampling: "pixel-center".into(),
    };
    let input = SeamBridgeInput { side, key_a: key.clone(), key_b: key, max_spacing_m: 15.0, grid_a, grid_b };
    build_height_grid_seam(&input, limits)
}

/// Every vertex that a model draws, in source coordinates.
fn drawn(model: &CityModel) -> Vec<[f64; 3]> {
    model
        .features
        .iter()
        .flat_map(|f| f.mesh.positions.chunks_exact(3).map(|p| std::array::from_fn(|k| f.origin[k] + f64::from(p[k]))))
        .collect()
}

fn refused_by_quantization(result: Result<CityModel, CityError>) -> bool {
    matches!(result, Err(CityError::Invalid(message)) if message.contains("quantization"))
}

/// The size of the surface excused a movement of 20 mm, and the hole is 20 mm wide.
#[test]
fn a_large_surface_keeps_its_small_hole() {
    let with_hole = |x: f64| {
        let vertices = json!([
            [x, 0.0, 0.0], [x + 2000.0, 0.0, 0.0], [x + 2000.0, 10.0, 0.0], [x, 10.0, 0.0],
            [x + 1999.0, 4.99, 0.0], [x + 1998.99, 5.0, 0.0], [x + 1999.0, 5.01, 0.0], [x + 1999.01, 5.0, 0.0],
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]
        ]);
        surface(vertices, json!([[0, 1, 2, 3], [4, 5, 6, 7]]))
    };
    assert!(with_hole(0.0).complete);
    // The origin is the first vertex, so the same surface has to start far away.
    let mut vertices = json!([[0.0, 0.0, 0.0], [1_000_000.0, 0.0, 0.0], [1_000_000.0, 10.0, 0.0], [0.0, 10.0, 0.0]]);
    let x = 999_992.0;
    for p in [[x, 1.0, 0.0], [x - 0.01, 5.0, 0.0], [x, 9.0, 0.0], [x + 0.01, 5.0, 0.0]] {
        vertices.as_array_mut().unwrap().push(json!(p));
    }
    let model = surface(vertices, json!([[0, 1, 2, 3], [4, 5, 6, 7]]));
    assert!(!model.complete);
    assert!(model.diagnostics.iter().any(|d| d.message.contains("quantization")), "{:?}", model.diagnostics);
}

/// The outline loses a vertex that no one could see; the surface stays.
#[test]
fn a_nearly_straight_corner_does_not_refuse_the_surface() {
    let vertices = json!([[0.0, 0.0, 0.0], [5.3, -1e-8, 0.0], [11.7, 0.0, 0.0], [11.7, 8.1, 0.0], [0.0, 8.1, 0.0]]);
    let model = surface(vertices, json!([[0, 1, 2, 3, 4]]));
    assert!(model.complete, "{:?}", model.diagnostics);
}

/// One millimetre became 62.5 mm, excused by the size of a 4 km grid.
#[test]
fn a_large_grid_keeps_its_narrow_rows() {
    let far = lattice(&[0.0, 4000.0], &[0.0, -1_000_000.031, -1_000_000.032]);
    assert!(refused_by_quantization(build_height_grid(&far, &Limits::default())));
}

/// In degrees the plan interval grew 190 times, hidden by 0.4 mm of height.
#[test]
fn a_height_difference_does_not_excuse_a_thin_cell() {
    let lons = [0.0, 100.000_003_8, 100.000_003_84];
    let positions = [0.0, 0.001].into_iter().flat_map(|lat| lons.map(|lon| [lon, lat, if lon > 100.000_003_82 { 4e-4 } else { 0.0 }]));
    assert!(refused_by_quantization(build_height_grid(&grid(3, positions.collect()), &Limits::default())));
}

/// Every cell turns the same way, yet the sixth column lies on the first two.
#[test]
fn refuses_a_grid_that_runs_round_onto_itself() {
    let fan = |turn: f64| {
        let positions = (0..6).flat_map(|i| {
            let (sin, cos) = (turn * f64::from(i) / 5.0).to_radians().sin_cos();
            [1.0, 2.0].map(|r| [r * cos, r * sin, 10.0])
        });
        build_height_grid(&grid(2, positions.collect()), &Limits::default())
    };
    assert!(fan(90.0).is_ok());
    assert!(fan(340.0).is_ok(), "bent, but it does not reach itself");
    assert!(matches!(fan(450.0), Err(CityError::Invalid(message)) if message.contains("folds")));
}

/// Masked samples may carry any finite position. They are not drawn.
#[test]
fn masked_positions_do_not_refuse_a_grid() {
    let mut source = lattice(&[0.0, 1.0, 2.0], &[0.0, 1.0, 2.0]);
    source.valid[8] = false;
    source.positions[8] = [-500.0, -500.0, 0.0];
    assert_eq!(build_height_grid(&source, &Limits::default()).unwrap().features[0].mesh.indices.len(), 7 * 3);
}

/// Both grids round their borders, so compatible samples can overlap once drawn.
#[test]
fn no_seam_between_borders_that_rounding_swapped() {
    let limits = Limits::default();
    let a = lattice(&[0.0, 100_000.005], &[10.0, 0.0]);
    let b = lattice(&[100_000.006, 200_000.011], &[10.0, 0.0]);
    let (east, west) = (drawn(&build_height_grid(&a, &limits).unwrap())[1][0], b.positions[0][0]);
    assert!(east > west, "rounding must swap the borders, or this proves nothing");
    assert!(seam(SeamSide::EastWest, a, b, &limits).unwrap().is_none());
}

/// 100 km of seam, turned by 45 degrees. One f32 frame cannot meet both borders.
#[test]
fn a_long_turned_seam_meets_both_borders() {
    let count = 100_001;
    let place = |column: f64, row: usize| {
        let row = row as f64;
        [2_600_000.37 + 1.0032 * column + row, 1_200_000.81 - 1.0032 * column + row, 400.0]
    };
    let side = |first: f64| {
        let positions = (0..count).flat_map(|row| [place(first, row), place(first + 1.0, row)]);
        grid(2, positions.collect())
    };
    let (a, b) = (side(0.0), side(2.0));
    let limits = Limits { max_bytes: 1 << 28, ..Limits::default() };
    let (grid_a, grid_b) = (build_height_grid(&a, &limits).unwrap(), build_height_grid(&b, &limits).unwrap());
    let strip = seam(SeamSide::EastWest, a, b, &limits).unwrap().unwrap();
    assert!(strip.features.len() > 1);
    let borders: Vec<[f64; 3]> =
        drawn(&grid_a).into_iter().skip(1).step_by(2).chain(drawn(&grid_b).into_iter().step_by(2)).collect();
    let mut met = vec![false; borders.len()];
    for p in drawn(&strip) {
        // Rows are 1.414 m apart, so the row number follows from the position.
        let row = ((p[0] - 2_600_000.37 + p[1] - 1_200_000.81) / 2.0).round() as usize;
        let nearest = [row, count + row]
            .into_iter()
            .min_by(|&i, &j| {
                let gap = |i: usize| (p[0] - borders[i][0]).hypot(p[1] - borders[i][1]);
                gap(i).total_cmp(&gap(j))
            })
            .unwrap();
        let gap = (p[0] - borders[nearest][0]).hypot(p[1] - borders[nearest][1]);
        assert!(gap < 3e-5, "row {row}: {gap} m");
        met[nearest] = true;
    }
    assert!(met.into_iter().all(|m| m), "the seam misses a border vertex");
}

/// The border copies and the strip itself count towards the byte limit.
#[test]
fn the_seam_counts_its_own_buffers() {
    let run = |max_bytes: usize| {
        let limits = Limits { max_bytes, ..Limits::default() };
        seam(SeamSide::EastWest, lattice(&[0.0, 10.0], &[10.0, 0.0]), lattice(&[20.0, 30.0], &[10.0, 0.0]), &limits)
    };
    assert!(matches!(run(8 * 25 + 100), Err(CityError::Limit(_))));
    assert!(run(10_000).unwrap().is_some());
}
