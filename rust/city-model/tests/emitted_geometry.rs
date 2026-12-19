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
    // The message shows that the check comes before the borders are copied.
    assert!(matches!(run(8 * 25), Err(CityError::Limit(message)) if message.contains("aggregate buffer")));
    assert!(matches!(run(8 * 25 + 100), Err(CityError::Limit(_))));
    assert!(run(10_000).unwrap().is_some());
}

/// Exact heights made the 100 mm slit in this wall count as touching.
#[test]
fn a_wall_keeps_its_slit_although_heights_are_exact() {
    let wall = |x: f64| {
        let outline = [[0.0, 0.0], [100.0, 0.0], [100.0, 10.0], [50.1, 10.0], [50.1, 2.0], [50.0, 2.0], [50.0, 10.0], [0.0, 10.0]];
        // The first surface puts the origin at zero.
        let mut vertices = vec![json!([0.0, 0.0, 0.0]), json!([1.0, 0.0, 0.0]), json!([0.0, 1.0, 0.0])];
        vertices.extend(outline.map(|[along, z]| json!([x + along, 0.0, z])));
        let source = json!({
            "type": "CityJSON", "version": "2.0",
            "transform": {"scale": [1.0, 1.0, 1.0], "translate": [0.0, 0.0, 0.0]},
            "vertices": vertices,
            "CityObjects": {"building": {"type": "Building", "geometry": [{"type": "MultiSurface", "lod": "2",
                "boundaries": [[[0, 1, 2]], [[3, 4, 5, 6, 7, 8, 9, 10]]]}]}}
        });
        parse_cityjson(&serde_json::to_vec(&source).unwrap(), &ParseOptions::default()).unwrap()
    };
    assert!(wall(0.0).complete);
    let far = wall(2_600_000.0);
    assert!(!far.complete);
    assert!(far.diagnostics.iter().any(|d| d.message.contains("quantization")), "{:?}", far.diagnostics);
}

/// One more surface in a feature whose first surface puts the origin at zero.
fn far_from_the_origin(outline: &[[f64; 3]]) -> CityModel {
    let mut vertices = vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    vertices.extend(outline);
    let ring: Vec<usize> = (3..vertices.len()).collect();
    let source = json!({
        "type": "CityJSON", "version": "2.0",
        "transform": {"scale": [1.0, 1.0, 1.0], "translate": [0.0, 0.0, 0.0]},
        "vertices": vertices,
        "CityObjects": {"building": {"type": "Building", "geometry": [{"type": "MultiSurface", "lod": "2",
            "boundaries": [[[0, 1, 2]], [ring]]}]}}
    });
    parse_cityjson(&serde_json::to_vec(&source).unwrap(), &ParseOptions::default()).unwrap()
}

fn distorted(model: &CityModel) -> bool {
    !model.complete && model.diagnostics.iter().any(|d| d.message.contains("quantization"))
}

/// f32 steps by 0.25 m at x = 2,600,000. The views along x showed none of this.
#[test]
fn a_slanted_surface_is_judged_along_both_horizontal_axes() {
    const X: f64 = 2_600_000.0;
    // The wall became 0.125 m long instead of 0.16 m.
    let wall = [[X, 0.0, 0.0], [X + 0.1, 0.125, 0.0], [X + 0.1, 0.125, 8.0], [X, 0.0, 8.0]];
    assert!(distorted(&far_from_the_origin(&wall)));
    // The steep roof became vertical and lost a fifth of its area.
    let roof = [[X, 0.0, 0.0], [X + 0.1, 0.0, 0.13], [X + 0.1, 100.0, 0.13], [X, 100.0, 0.0]];
    assert!(distorted(&far_from_the_origin(&roof)));
    // The corners of this one moved apart, so that it was no longer flat.
    let bent = [
        [2_640_991.274_081_170_6, 0.0, 389.897_672_226_652_5],
        [2_640_989.941_612_448, 15.261_991_733_416_915, 389.897_672_226_652_5],
        [2_640_989.815_584_183, 15.250_988_666_196_22, 390.058_957_791_157_75],
        [2_640_991.148_052_905_7, -0.011_003_067_220_697_04, 390.058_957_791_157_75],
    ];
    assert!(distorted(&far_from_the_origin(&bent)));
    // This long wall keeps its area, but its slit is skewed out of its plane.
    let along = |d: f64, z: f64| [X + 0.4 * d, d, z];
    let slit = [(0.0, 0.0), (100.0, 0.0), (100.0, 10.0), (50.25, 10.0), (50.25, 2.0), (50.0, 2.0), (50.0, 10.0), (0.0, 10.0)];
    assert!(distorted(&far_from_the_origin(&slit.map(|(d, z)| along(d, z)))));
}

/// A wall along y moves as a whole, and a long slanted one keeps its shape.
#[test]
fn a_common_shift_does_not_refuse_a_wall() {
    const X: f64 = 2_600_000.1;
    let outline = [(0.0, 0.0), (10.0, 0.0), (10.0, 8.0), (5.25, 8.0), (5.25, 2.0), (5.0, 2.0), (5.0, 8.0), (0.0, 8.0)];
    let model = far_from_the_origin(&outline.map(|(y, z)| [X, y, z]));
    assert!(model.complete, "{:?}", model.diagnostics);
    let model = far_from_the_origin(&[[X, 0.0, 0.0], [X + 10.0, 40.0, 0.0], [X + 10.0, 40.0, 8.0], [X, 0.0, 8.0]]);
    assert!(model.complete, "{:?}", model.diagnostics);
}

/// Only its length rounds, by 30 mm in 1000 km. Its width is exact.
#[test]
fn rounding_along_a_rectangle_does_not_refuse_its_width() {
    let x = 1_000_000.03;
    let model = surface(json!([[0.0, 0.0, 0.0], [x, 0.0, 0.0], [x, 1.0, 0.0], [0.0, 1.0, 0.0]]), json!([[0, 1, 2, 3]]));
    assert!(model.complete, "{:?}", model.diagnostics);
    assert!(build_height_grid(&lattice(&[0.0, x], &[1.0, 0.0]), &Limits::default()).is_ok());
}

/// Two strips of one seam drew their common vertices 6 mm apart, and crossed.
#[test]
fn strips_of_one_seam_meet_exactly() {
    let side = |first: f64| {
        let positions = (0..530).flat_map(|r| {
            let r = f64::from(r);
            [first, first + 1.0].map(|j| [500_000.0 + 1000.0 * j, 5_000_000.0 + 1000.0 * r + 0.1 * j, 20.0])
        });
        grid(2, positions.collect())
    };
    let key = GridLatticeKey { crs: "a".into(), vertical_crs: "b".into(), source_kind: "c".into(), sampling: "d".into() };
    let input = SeamBridgeInput {
        side: SeamSide::EastWest, key_a: key.clone(), key_b: key, max_spacing_m: 1500.0, grid_a: side(0.0), grid_b: side(2.0),
    };
    let model = build_height_grid_seam(&input, &Limits::default()).unwrap().unwrap();
    assert!(model.features.len() > 1);
    // Every edge across the seam but the first and the last is drawn twice, and
    // both ends are the same to the last bit.
    let vertices: Vec<[u64; 3]> = drawn(&model).into_iter().map(|p| p.map(f64::to_bits)).collect();
    let distinct: std::collections::HashSet<_> = vertices.iter().collect();
    assert_eq!(vertices.len(), 529 * 6);
    assert_eq!(distinct.len(), 2 * 530);
}

/// #14197: the slot runs along the contour of a steep roof. Both views along an
/// axis hid the sideways movement that nearly doubled or halved its width.
#[test]
fn a_steep_roof_keeps_its_slot() {
    let roof = |x: f64, z: f64| {
        let q = |y: f64, z: f64| [x + 0.9 * z, y, z];
        far_from_the_origin(&[
            q(0.0, 0.0), q(100.0, 0.0), q(100.0, z), q(20.0, z),
            q(20.0, z + 0.12), q(100.0, z + 0.12), q(100.0, 10.0), q(0.0, 10.0),
        ])
    };
    for z in [5.0, 5.07] {
        assert!(roof(100.0, z).complete, "{:?}", roof(100.0, z).diagnostics);
        assert!(distorted(&roof(2_600_000.0, z)), "slot at {z}");
    }
}

/// #14197: in degrees the plan area is a tiny number next to the heights, so a
/// roof could become a wall.
#[test]
fn a_roof_in_degrees_keeps_its_slope() {
    let roof = |x: f64, run: f64, rise: f64| {
        [[x, 35.68, 10.0], [x + run, 35.68, 10.0 + rise], [x + run, 35.6808, 10.0 + rise], [x, 35.6808, 10.0]]
    };
    for (x, run, rise) in [(139.750_01, 7e-6, 1.0), (139.750_003_1, 7e-6, 1.0), (139.750_003_1, 2e-5, 1.2)] {
        assert!(distorted(&far_from_the_origin(&roof(x, run, rise))), "{x} {run}");
        // On its own the same roof has its origin next to it.
        let model = surface(json!(roof(x, run, rise)), json!([[0, 1, 2, 3]]));
        assert!(model.complete, "{:?}", model.diagnostics);
    }
}

/// #14197: the area was measured with the source heights, not the emitted ones.
#[test]
fn a_height_that_rounds_away_counts_as_lost_area() {
    let sliver = |rise: i32| {
        let z = 409_600_000;
        let source = json!({
            "type": "CityJSON", "version": "2.0",
            "transform": {"scale": [0.00001, 0.00001, 0.00001], "translate": [0.0, 0.0, 0.0]},
            "vertices": [[0, 0, 0], [100_000, 0, 0], [0, 100_000, 0],
                [0, 0, z], [50, 0, z + rise], [50, 800_000, z + rise], [0, 800_000, z]],
            "CityObjects": {"building": {"type": "Building", "geometry": [{"type": "MultiSurface", "lod": "2",
                "boundaries": [[[0, 1, 2]], [[3, 4, 5, 6]]]}]}}
        });
        parse_cityjson(&serde_json::to_vec(&source).unwrap(), &ParseOptions::default()).unwrap()
    };
    assert!(sliver(0).complete, "{:?}", sliver(0).diagnostics);
    assert!(distorted(&sliver(24)), "9.9 %");
}

/// #14197: on this slope the height moved the edges of a slot, which nearly doubled.
#[test]
fn a_slot_on_a_slope_may_not_widen_by_its_heights() {
    let roof = |width: f64, z: f64| {
        let q = |x: f64, y: f64| [x, y, z + 0.9 * x];
        let (left, right) = (5.000_25 - width / 2.0, 5.000_25 + width / 2.0);
        far_from_the_origin(&[
            q(0.0, 0.0), q(10.0, 0.0), q(10.0, 8.0), q(right, 8.0),
            q(right, 1.0), q(left, 1.0), q(left, 8.0), q(0.0, 8.0),
        ])
    };
    assert!(distorted(&roof(0.0002, 4096.0)));
    assert!(roof(0.0002, 0.0).complete, "{:?}", roof(0.0002, 0.0).diagnostics);
    assert!(roof(0.02, 4096.0).complete, "{:?}", roof(0.02, 4096.0).diagnostics);
}

/// #14197: whether this could be in degrees was judged from the ring's first vertex.
#[test]
fn a_ring_may_start_at_any_vertex() {
    let ring = [
        [139.750_003_1, 35.68, 10.0], [139.750_021_1, 35.68, 11.0], [139.750_021_1, 35.695, 11.0],
        [139.750_003_1, 35.695, 10.0], [139.750_003_1, 35.6875, 10.0],
    ];
    for start in 0..ring.len() {
        let mut turned = ring;
        turned.rotate_left(start);
        assert!(distorted(&far_from_the_origin(&turned)), "from {start}");
    }
}

/// #14197: every strip repeats its type, part name and meaning.
#[test]
fn every_strip_of_a_seam_counts_towards_the_metadata_limit() {
    let side = |first: f64| {
        let positions = (0..530).flat_map(|r| {
            let r = f64::from(r);
            [first, first + 1.0].map(|j| [500_000.0 + 10.0 * j, 5_000_000.0 + 10.0 * r + 0.1 * j, 20.0])
        });
        grid(2, positions.collect())
    };
    let build = |max_output_metadata_bytes| {
        seam(SeamSide::EastWest, side(0.0), side(2.0), &Limits { max_output_metadata_bytes, ..Limits::default() })
    };
    assert_eq!(build(10_000).unwrap().unwrap().features.len(), 7);
    assert!(matches!(build(1_318), Err(CityError::Limit(_))));
    assert!(matches!(build(1_405), Err(CityError::Limit(_))));
}

/// #14197: seen straight on almost nothing moves. But f32 steps by 0.5 m here, and
/// the wall crosses from one step to the next at its slot.
#[test]
fn a_wall_that_bends_out_of_its_plane_at_its_slot_is_refused() {
    let wall = |x: f64, lean: f64| {
        let at = |y: f64, z: f64| [x + lean * (10.0 - y), y, z];
        [
            at(0.0, 0.0), at(0.0, 5.5), at(9.6, 5.5), at(9.6, 1.1),
            at(10.3, 1.1), at(10.3, 5.5), at(20.0, 5.5), at(20.0, 0.0),
        ]
    };
    let x = 4_952_050.25;
    assert!(far_from_the_origin(&wall(x, 0.0)).complete);
    assert!(distorted(&far_from_the_origin(&wall(x, 1e-3))));
}

/// #14197: surveyed roofs are never quite flat. This one is 0.7 mm uneven, and in
/// its own plane that folds a sliver which rounding has nothing to do with.
#[test]
fn a_slightly_uneven_roof_in_degrees_is_kept() {
    let model = surface(
        json!([
            [35.68123, 139.75456, 12.0], [35.68118572, 139.75453612, 12.0],
            [35.68111931, 139.75450031, 12.0], [35.68112997, 139.75448054, 13.993],
            [35.68118531, 139.75451039, 13.993], [35.68119597, 139.75449062, 15.987],
            [35.68125132, 139.75452047, 15.987], [35.68124066, 139.75454023, 13.993]
        ]),
        json!([[0, 1, 2, 3, 4, 5, 6, 7]]),
    );
    assert!(model.complete, "{:?}", model.diagnostics);
}
