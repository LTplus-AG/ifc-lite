// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #13091 W10: independent terrain topology/coordinate invariants.
use ifc_lite_city_model::{
    build_height_grid, parse_height_grid, CityError, CityMesh, HeightGrid, Limits,
};
use serde_json::json;
fn grid(width: usize, height: usize, origin: [f64; 3], step: [f64; 2]) -> HeightGrid {
    let positions = (0..height)
        .flat_map(|row| {
            (0..width).map(move |col| {
                let x = col as f64 * step[0];
                let y = row as f64 * step[1];
                [origin[0] + x, origin[1] + y, origin[2] + 0.25 * x - 0.5 * y]
            })
        })
        .collect();
    HeightGrid {
        width,
        height,
        positions,
        valid: vec![true; width * height],
        metadata: json!({"referenceSystem":"EPSG:7415","source":"independent slope z=0.25x-0.5y","heightOperation":"none"}),
    }
}
fn point(mesh: &CityMesh, index: u32) -> [f64; 3] {
    let i = index as usize * 3;
    std::array::from_fn(|k| mesh.positions[i + k] as f64)
}
fn cross(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    let ab = std::array::from_fn::<_, 3, _>(|k| b[k] - a[k]);
    let ac = std::array::from_fn::<_, 3, _>(|k| c[k] - a[k]);
    [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ]
}
fn area(mesh: &CityMesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            cross(point(mesh, t[0]), point(mesh, t[1]), point(mesh, t[2]))
                .iter()
                .map(|x| x * x)
                .sum::<f64>()
                .sqrt()
                * 0.5
        })
        .sum()
}
#[test]
fn issue_13091_height_grid_plane_area_slope_normals_and_original_heights() {
    let source = grid(3, 2, [4_000_000.125, 2_000_000.25, 42.125], [2.0, 3.0]);
    let model = build_height_grid(&source, &Limits::default()).unwrap();
    assert!(model.complete);
    assert_eq!(model.metadata, source.metadata);
    let feature = &model.features[0];
    let mesh = &feature.mesh;
    assert_eq!(feature.object_type, "TINRelief");
    assert_eq!(feature.origin, source.positions[0]);
    assert_eq!(mesh.parts.len(), 1);
    assert_eq!(mesh.parts[0].name, "ground");
    assert_eq!(mesh.parts[0].index_count, mesh.indices.len());
    let factor = (1.0f64 + 0.25 * 0.25 + 0.5 * 0.5).sqrt();
    assert!((area(mesh) - 12.0 * factor).abs() < 1e-8);
    let normal = [-0.25 / factor, 0.5 / factor, 1.0 / factor];
    for n in mesh.normals.chunks_exact(3) {
        for k in 0..3 {
            assert!((n[k] as f64 - normal[k]).abs() < 1e-7);
        }
    }
    for (i, expected) in source.positions.iter().enumerate() {
        let local = point(mesh, i as u32);
        for k in 0..3 {
            assert!((feature.origin[k] + local[k] - expected[k]).abs() < 1e-8);
        }
    }
    // Normalized planar [u, v] UVs: u east 0..1 across width=3, v south 0..1 across height=2.
    assert_eq!(mesh.uvs.len(), 6 * 2);
    let expected_uvs: &[[f32; 2]] = &[
        [0.0, 0.0], [0.5, 0.0], [1.0, 0.0],
        [0.0, 1.0], [0.5, 1.0], [1.0, 1.0],
    ];
    for (i, [eu, ev]) in expected_uvs.iter().enumerate() {
        assert!((mesh.uvs[i * 2] - eu).abs() < 1e-6);
        assert!((mesh.uvs[i * 2 + 1] - ev).abs() < 1e-6);
    }
}
#[test]
fn issue_13091_height_grid_signed_rows_columns_determine_up_winding() {
    for dx in [-2.0, 2.0] {
        for dy in [-3.0, 3.0] {
            let model =
                build_height_grid(&grid(3, 3, [0.0; 3], [dx, dy]), &Limits::default()).unwrap();
            let mesh = &model.features[0].mesh;
            for t in mesh.indices.chunks_exact(3) {
                let n = cross(point(mesh, t[0]), point(mesh, t[1]), point(mesh, t[2]));
                assert!(n[2] > 0.0);
            }
            assert!(mesh.normals.chunks_exact(3).all(|n| n[2] > 0.0));
        }
    }
}
#[test]
fn issue_13091_height_grid_no_data_hole_is_neither_filled_nor_interpolated() {
    let mut source = grid(3, 3, [10.0, 20.0, 30.0], [1.0, 1.0]);
    source.valid[4] = false;
    let missing = source.positions[4];
    source.positions[4][2] = -9999.0;
    let model = build_height_grid(&source, &Limits::default()).unwrap();
    let feature = &model.features[0];
    let mesh = &feature.mesh;
    assert!(!model.complete);
    assert_eq!(model.diagnostics[0].code, "no_data");
    assert_eq!(
        mesh.indices.len() / 3,
        4,
        "each neighbouring cell has one triangle using its three valid samples"
    );
    for t in mesh.indices.chunks_exact(3) {
        for &i in t {
            let local = point(mesh, i);
            let world = std::array::from_fn::<_, 3, _>(|k| feature.origin[k] + local[k]);
            assert_ne!(&world[0..2], &missing[0..2]);
            assert!(source
                .positions
                .iter()
                .enumerate()
                .any(|(j, p)| source.valid[j] && (0..3).all(|k| (p[k] - world[k]).abs() < 1e-7)));
        }
    }
    assert!((area(mesh) - 2.0 * (1.0f64 + 0.25 * 0.25 + 0.5 * 0.5).sqrt()).abs() < 1e-7);
}
#[test]
fn issue_13091_height_grid_adjacent_windows_preserve_shared_source_heights() {
    let left = grid(3, 3, [4_000_000.125, 2_000_000.25, 100.125], [1.0, 1.0]);
    let right = grid(3, 3, [4_000_002.125, 2_000_000.25, 100.625], [1.0, 1.0]);
    let a = build_height_grid(&left, &Limits::default()).unwrap();
    let b = build_height_grid(&right, &Limits::default()).unwrap();
    for row in 0..3 {
        let expected = left.positions[row * 3 + 2];
        assert_eq!(expected, right.positions[row * 3]);
        for (model, index) in [(&a, row * 3 + 2), (&b, row * 3)] {
            let f = &model.features[0];
            let local = point(&f.mesh, index as u32);
            for k in 0..3 {
                assert!((f.origin[k] + local[k] - expected[k]).abs() < 1e-8);
            }
        }
    }
}
#[test]
fn issue_13091_height_grid_source_output_work_and_metadata_budgets_reject() {
    let source = grid(3, 3, [0.0; 3], [1.0, 1.0]);
    for kind in 0..8 {
        let mut limits = Limits::default();
        match kind {
            0 => limits.max_bytes = 1,
            1 => limits.max_vertices = 2,
            2 => limits.max_output_vertices = 2,
            3 => limits.max_output_indices = 3,
            4 => limits.max_surfaces = 1,
            5 => limits.max_references = 1,
            6 => limits.max_output_metadata_bytes = 1,
            _ => limits.max_objects = 0,
        }
        assert!(
            matches!(
                build_height_grid(&source, &limits),
                Err(CityError::Limit(_))
            ),
            "budget {kind}"
        );
    }
    let limits = Limits {
        max_bytes: 500,
        ..Limits::default()
    };
    assert!(
        matches!(
            build_height_grid(&source, &limits),
            Err(CityError::Limit(_))
        ),
        "known source+output+scratch buffer budget"
    );
}
/// #14197: only the caller's own metadata counted, not what the mesher adds to it.
#[test]
fn generated_attributes_count_towards_the_metadata_limit() {
    let mut source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    source.metadata = json!({});
    let build = |max_output_metadata_bytes| build_height_grid(&source, &Limits { max_output_metadata_bytes, ..Limits::default() });
    assert!(matches!(build(2), Err(CityError::Limit(_))));
    assert!(build(1000).is_ok());
}
#[test]
fn issue_13091_height_grid_dimension_overflow_nonfinite_degenerate_and_span_refuse() {
    let mut source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    source.width = usize::MAX;
    source.height = 2;
    assert!(build_height_grid(&source, &Limits::default()).is_err());
    source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    source.valid.pop();
    assert!(build_height_grid(&source, &Limits::default()).is_err());
    source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    source.positions[3][2] = f64::NAN;
    source.valid[3] = false;
    assert!(
        build_height_grid(&source, &Limits::default()).is_err(),
        "even masked placeholders must be finite"
    );
    source = grid(2, 2, [0.0; 3], [0.0, 1.0]);
    assert!(build_height_grid(&source, &Limits::default()).is_err());
    source = grid(2, 2, [0.0; 3], [1e40, 1.0]);
    assert!(build_height_grid(&source, &Limits::default()).is_err());
}
#[test]
fn issue_13091_height_grid_all_missing_is_explicit_empty_geometry() {
    let mut source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    source.valid.fill(false);
    let model = build_height_grid(&source, &Limits::default()).unwrap();
    assert!(!model.complete);
    let mesh = &model.features[0].mesh;
    assert!(mesh.positions.is_empty() && mesh.normals.is_empty() && mesh.uvs.is_empty() && mesh.indices.is_empty());
    let serialized = serde_json::to_value(mesh).unwrap();
    assert!(serialized.get("uvs").is_none(), "empty uvs must be skipped during serialization");
    assert!(model.diagnostics.iter().any(|d| d.code == "no_data"));
}
#[test]
fn issue_13091_height_grid_json_admission_bounds_before_serde_and_matches_native() {
    let source = grid(2, 2, [0.0; 3], [1.0, 1.0]);
    let bytes = serde_json::to_vec(&source).unwrap();
    let parsed = parse_height_grid(&bytes, &Limits::default()).unwrap();
    let native = build_height_grid(&source, &Limits::default()).unwrap();
    assert_eq!(
        parsed.features[0].mesh.indices,
        native.features[0].mesh.indices
    );
    assert_eq!(
        parsed.features[0].mesh.positions,
        native.features[0].mesh.positions
    );
    let limits = Limits {
        max_bytes: bytes.len() - 1,
        ..Limits::default()
    };
    assert!(matches!(
        parse_height_grid(&bytes, &limits),
        Err(CityError::Limit(_))
    ));
    let limits = Limits {
        max_nesting: 1,
        ..Limits::default()
    };
    assert!(matches!(
        parse_height_grid(&bytes, &limits),
        Err(CityError::Limit(_))
    ));
    let limits = Limits {
        max_values: 2,
        ..Limits::default()
    };
    assert!(matches!(
        parse_height_grid(&bytes, &limits),
        Err(CityError::Limit(_))
    ));
}

#[test]
fn qualified_same_lattice_seam_bridges_valid_border_only_and_refuses_mismatched_datums() {
    use ifc_lite_city_model::{build_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide};
    let key = GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "DSM".into(),
        sampling: "pixel-center-overview-3".into(),
    };
    let grid_a = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [0.0, 20.0, 10.0], [10.0, 20.0, 12.0],
            [0.0, 10.0, 11.0], [10.0, 10.0, 13.0],
            [0.0, 0.0, 10.0], [10.0, 0.0, 14.0],
        ],
        valid: vec![true, true, true, true, true, false],
        metadata: json!({}),
    };
    let grid_b = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [20.0, 20.0, 15.0], [30.0, 20.0, 16.0],
            [20.0, 10.0, 14.0], [30.0, 10.0, 15.0],
            [20.0, 0.0, 13.0], [30.0, 0.0, 14.0],
        ],
        valid: vec![true, true, true, true, true, true],
        metadata: json!({}),
    };
    let seam = build_height_grid_seam(&SeamBridgeInput {
        side: SeamSide::EastWest,
        key_a: key.clone(),
        key_b: key.clone(),
        max_spacing_m: 15.0,
        grid_a: grid_a.clone(),
        grid_b: grid_b.clone(),
    }, &Limits::default()).unwrap().expect("compatible seam should bridge");
    // Only the top border cell is valid (bottom cell touches nodata at grid_a[2,1]).
    assert_eq!(seam.features[0].mesh.indices.len(), 6);
    assert!(!seam.complete);
    assert_eq!(seam.features[0].attributes["skippedNodataCells"], json!(1));
    // All normals face +Z.
    for n in seam.features[0].mesh.normals.chunks_exact(3) {
        assert!(n[2] > 0.0);
    }

    // Incompatible vertical datum must refuse bridging (returns None).
    let mut bad_key = key.clone();
    bad_key.vertical_crs = "EPSG:5728".into();
    assert!(build_height_grid_seam(&SeamBridgeInput {
        side: SeamSide::EastWest,
        key_a: key,
        key_b: bad_key,
        max_spacing_m: 15.0,
        grid_a,
        grid_b,
    }, &Limits::default()).unwrap().is_none());
}

#[test]
fn issue_13866_seam_validates_incomplete_borders_and_enforces_actual_output_limits() {
    use ifc_lite_city_model::{build_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide};
    let key = GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "DSM".into(),
        sampling: "pixel-center-overview-3".into(),
    };
    let valid_a = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [0.0, 20.0, 10.0], [10.0, 20.0, 12.0],
            [0.0, 10.0, 11.0], [10.0, 10.0, 13.0],
            [0.0, 0.0, 10.0], [10.0, 0.0, 14.0],
        ],
        valid: vec![true; 6],
        metadata: json!({}),
    };
    let valid_b = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [20.0, 20.0, 15.0], [30.0, 20.0, 16.0],
            [20.0, 10.0, 14.0], [30.0, 10.0, 15.0],
            [20.0, 0.0, 13.0], [30.0, 0.0, 14.0],
        ],
        valid: vec![true; 6],
        metadata: json!({}),
    };

    let mut truncated = valid_a.clone();
    truncated.positions.pop();
    truncated.valid.pop();
    assert!(matches!(
        build_height_grid_seam(&SeamBridgeInput {
            side: SeamSide::EastWest,
            key_a: key.clone(),
            key_b: key.clone(),
            max_spacing_m: 15.0,
            grid_a: truncated,
            grid_b: valid_b.clone(),
        }, &Limits::default()),
        Err(CityError::Invalid(_))
    ));

    let mut non_finite = valid_a.clone();
    non_finite.positions[1][2] = f64::NAN;
    assert!(matches!(
        build_height_grid_seam(&SeamBridgeInput {
            side: SeamSide::EastWest,
            key_a: key.clone(),
            key_b: key.clone(),
            max_spacing_m: 15.0,
            grid_a: non_finite,
            grid_b: valid_b.clone(),
        }, &Limits::default()),
        Err(CityError::Invalid(_))
    ));

    // n = 3 -> n * 2 = 6 <= 10, while actual emitted vertices = 6 * (n - 1) = 12 > 10.
    let tight_vertices = Limits {
        max_vertices: 10,
        ..Limits::default()
    };
    assert!(matches!(
        build_height_grid_seam(&SeamBridgeInput {
            side: SeamSide::EastWest,
            key_a: key.clone(),
            key_b: key.clone(),
            max_spacing_m: 15.0,
            grid_a: valid_a.clone(),
            grid_b: valid_b.clone(),
        }, &tight_vertices),
        Err(CityError::Limit(_))
    ));

    let tight_indices = Limits {
        max_output_indices: 11,
        ..Limits::default()
    };
    assert!(matches!(
        build_height_grid_seam(&SeamBridgeInput {
            side: SeamSide::EastWest,
            key_a: key.clone(),
            key_b: key,
            max_spacing_m: 15.0,
            grid_a: valid_a,
            grid_b: valid_b,
        }, &tight_indices),
        Err(CityError::Limit(_))
    ));
}

/// Both grids draw their last two rows on one line, so there is no cell between them.
#[test]
fn no_seam_between_borders_that_f32_collapsed() {
    use ifc_lite_city_model::{build_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide};
    let key = GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "dem".into(),
        sampling: "centre".into(),
    };
    let grid_a = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [0.0, 0.0, 10.0],
            [10.0, 0.0, 10.0],
            [0.0, -1_000_000.0, 10.0],
            [10.0, -1_000_000.0, 10.0],
            [0.0, -1_000_000.01, 10.0],
            [10.0, -1_000_000.01, 10.0],
        ],
        valid: vec![true; 6],
        metadata: json!({}),
    };
    let grid_b = HeightGrid {
        width: 2,
        height: 3,
        positions: vec![
            [20.0, 0.0, 10.0],
            [30.0, 0.0, 10.0],
            [20.0, -1_000_000.0, 10.0],
            [30.0, -1_000_000.0, 10.0],
            [20.0, -1_000_000.01, 10.0],
            [30.0, -1_000_000.01, 10.0],
        ],
        valid: vec![true; 6],
        metadata: json!({}),
    };
    let input = SeamBridgeInput {
        side: SeamSide::EastWest,
        key_a: key.clone(),
        key_b: key,
        max_spacing_m: 15.0,
        grid_a,
        grid_b,
    };
    assert!(build_height_grid_seam(&input, &Limits::default()).unwrap().is_none());
}

/// #14197: the last two rows are 1 cm apart but 1000 km from the origin, so
/// f32 puts them on the same line.
#[test]
fn rejects_height_grid_triangle_collapsed_by_f32_quantization() {
    let grid = HeightGrid {
        width: 2,
        height: 3,
        positions: [0.0, -1_000_000.0, -1_000_000.01]
            .into_iter()
            .flat_map(|y| [[0.0, y, 10.0], [10.0, y, 10.0]])
            .collect(),
        valid: vec![true; 6],
        metadata: json!({}),
    };
    assert!(matches!(
        build_height_grid(&grid, &Limits::default()),
        Err(CityError::Invalid(message)) if message.contains("quantization")
    ));
}

/// #14197: matching keys and short border distances are not enough. A border
/// that runs backwards, or a grid that overlaps its neighbour, gets no seam.
#[test]
fn seam_refuses_reversed_and_overlapping_borders() {
    use ifc_lite_city_model::{build_height_grid_seam, GridLatticeKey, SeamBridgeInput, SeamSide};
    let grid = |xs: [f64; 2], ys: [f64; 2]| HeightGrid {
        width: 2,
        height: 2,
        positions: ys.into_iter().flat_map(|y| xs.map(|x| [x, y, 10.0])).collect(),
        valid: vec![true; 4],
        metadata: json!({}),
    };
    let seam = |side, grid_a, grid_b| {
        let key = GridLatticeKey {
            crs: "EPSG:32632".into(),
            vertical_crs: "EPSG:3855".into(),
            source_kind: "DSM".into(),
            sampling: "pixel-center".into(),
        };
        let input = SeamBridgeInput {
            side,
            key_a: key.clone(),
            key_b: key,
            max_spacing_m: 15.0,
            grid_a,
            grid_b,
        };
        build_height_grid_seam(&input, &Limits::default()).unwrap()
    };
    let (down, up) = ([10.0, 0.0], [0.0, 10.0]);
    use SeamSide::{EastWest, NorthSouth};
    // Both row directions are fine as long as the two grids agree.
    for rows in [down, up] {
        let model = seam(EastWest, grid([0.0, 10.0], rows), grid([20.0, 30.0], rows)).unwrap();
        let mesh = &model.features[0].mesh;
        let area: f64 = mesh
            .positions
            .chunks_exact(9)
            .map(|t| {
                let p = |i: usize| f64::from(t[i]);
                ((p(3) - p(0)) * (p(7) - p(1)) - (p(4) - p(1)) * (p(6) - p(0))).abs() / 2.0
            })
            .sum();
        assert_eq!(area, 100.0, "the seam fills exactly the open cell");
    }
    assert!(seam(NorthSouth, grid([0.0, 10.0], [30.0, 20.0]), grid([0.0, 10.0], down)).is_some());
    // Reversed rows: both end distances are 14.1 m, under the limit.
    assert!(seam(EastWest, grid([0.0, 10.0], down), grid([20.0, 30.0], up)).is_none());
    assert!(seam(NorthSouth, grid([0.0, 10.0], [30.0, 20.0]), grid([10.0, 0.0], down)).is_none());
    // Masked samples next to the border must not hide an overlap.
    let wide = |x0: f64, masked: usize| HeightGrid {
        width: 4,
        height: 2,
        positions: down
            .into_iter()
            .flat_map(|y| (0..4).map(move |c| [x0 + f64::from(c), y, 10.0]))
            .collect(),
        valid: (0..8).map(|i| i % 4 != masked).collect(),
        metadata: json!({}),
    };
    assert!(seam(EastWest, wide(100.0, 2), wide(97.0, 1)).is_none());
    assert!(seam(EastWest, wide(100.0, 2), wide(104.0, 1)).is_some());
    // B starts inside A, then B starts beyond its own second column.
    assert!(seam(EastWest, grid([0.0, 10.0], down), grid([5.0, 15.0], down)).is_none());
    assert!(seam(EastWest, grid([0.0, 10.0], down), grid([20.0, 15.0], down)).is_none());
}

/// A long rotated strip of 1 m cells: f32 moves far vertices by about 0.1 mm,
/// which is harmless and must not refuse the grid.
#[test]
fn accepts_long_rotated_grids_with_harmless_f32_rounding() {
    let (sin, cos) = 10.0f64.to_radians().sin_cos();
    for (width, spacing) in [(3_000, 1.0), (20_000, 0.5)] {
        let grid = HeightGrid {
            width,
            height: 2,
            positions: (0..2 * width)
                .map(|i| {
                    let (x, y) = ((i % width) as f64 * spacing, (i / width) as f64 * spacing);
                    [2_683_000.37 + x * cos - y * sin, 1_247_000.81 + x * sin + y * cos, 400.0]
                })
                .collect(),
            valid: vec![true; 2 * width],
            metadata: json!({}),
        };
        let model = build_height_grid(&grid, &Limits::default()).unwrap();
        assert_eq!(model.features[0].mesh.indices.len(), (width - 1) * 6);
    }
}

fn lattice(xs: &[f64], ys: &[f64]) -> HeightGrid {
    HeightGrid {
        width: xs.len(),
        height: ys.len(),
        positions: ys.iter().flat_map(|&y| xs.iter().map(move |&x| [x, y, 10.0])).collect(),
        valid: vec![true; xs.len() * ys.len()],
        metadata: json!({}),
    }
}

/// #14197: each triangle was turned to face up on its own, which hid rows or
/// columns that run back over themselves.
#[test]
fn refuses_height_grids_that_fold_back() {
    let build = |grid: &HeightGrid| build_height_grid(grid, &Limits::default());
    for (xs, ys) in [(&[0.0, 1.0][..], &[0.0, 1.0, 0.0][..]), (&[0.0, 2.0, 1.0], &[0.0, 1.0])] {
        assert!(matches!(
            build(&lattice(xs, ys)),
            Err(CityError::Invalid(message)) if message.contains("folds")
        ));
    }
    assert!(build(&lattice(&[0.0, 1.0, 2.0], &[2.0, 1.0, 0.0])).is_ok());
}

/// Beside a missing sample the other diagonal draws the cell. In a cell that is
/// bent inwards that triangle lies outside the cell, on top of its neighbours.
#[test]
fn refuses_a_bent_cell_whose_other_diagonal_covers_its_neighbours() {
    let build = |bent: [f64; 2], complete: bool| {
        let mut grid = lattice(&[0.0, 1.0, 2.0], &[0.0, 1.0, 2.0]);
        grid.positions[4] = [bent[0], bent[1], 10.0];
        grid.valid[6] = complete;
        build_height_grid(&grid, &Limits::default())
    };
    assert!(build([0.4, 1.6], true).is_ok());
    assert!(matches!(
        build([0.4, 1.6], false),
        Err(CityError::Invalid(message)) if message.contains("folds")
    ));
    let slight = build([0.9, 1.05], false).unwrap();
    assert_eq!(slight.features[0].mesh.indices.len() / 3, 7);
}

/// #14197: one millimetre between the last two rows became 62.5 mm. The wide
/// columns must not excuse that.
#[test]
fn refuses_height_grids_with_a_stretched_row() {
    let grid = lattice(&[0.0, 10.0], &[0.0, -1_000_000.031, -1_000_000.032]);
    assert!(matches!(
        build_height_grid(&grid, &Limits::default()),
        Err(CityError::Invalid(message)) if message.contains("quantization")
    ));
}

fn seam(
    side: ifc_lite_city_model::SeamSide,
    grid_a: HeightGrid,
    grid_b: HeightGrid,
    limits: &Limits,
) -> Result<Option<ifc_lite_city_model::CityModel>, CityError> {
    let key = ifc_lite_city_model::GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "DSM".into(),
        sampling: "pixel-center".into(),
    };
    let input = ifc_lite_city_model::SeamBridgeInput {
        side,
        key_a: key.clone(),
        key_b: key,
        max_spacing_m: 15.0,
        grid_a,
        grid_b,
    };
    ifc_lite_city_model::build_height_grid_seam(&input, limits)
}

/// #14197: short ends do not make two resolutions compatible, and borders that
/// share a line are an overlap, not an error.
#[test]
fn seam_refuses_other_resolutions_and_borders_on_one_line() {
    use ifc_lite_city_model::SeamSide::EastWest;
    let limits = Limits::default();
    let a = || lattice(&[0.0, 10.0], &[10.0, 0.0]);
    assert!(seam(EastWest, a(), lattice(&[20.0, 30.0], &[10.0, -10.0]), &limits).unwrap().is_none());
    assert!(seam(EastWest, a(), lattice(&[10.0, 20.0], &[5.0, -5.0]), &limits).unwrap().is_none());
    assert!(seam(EastWest, a(), lattice(&[20.0, 30.0], &[10.0, 0.0]), &limits).unwrap().is_some());
}

/// #14197: the seam checked its output sizes only.
#[test]
fn seam_enforces_every_resource_limit() {
    use ifc_lite_city_model::SeamSide::EastWest;
    let run = |limits: &Limits| {
        seam(EastWest, lattice(&[0.0, 10.0], &[10.0, 0.0]), lattice(&[20.0, 30.0], &[10.0, 0.0]), limits)
    };
    assert!(run(&Limits::default()).is_ok());
    for limits in [
        Limits { max_bytes: 1, ..Limits::default() },
        Limits { max_objects: 0, ..Limits::default() },
        Limits { max_references: 1, ..Limits::default() },
        Limits { max_output_metadata_bytes: 10, ..Limits::default() },
    ] {
        assert!(matches!(run(&limits), Err(CityError::Limit(_))));
    }
}

/// #14197: 100 km from its origin grid A draws its border 3 mm off the source
/// samples. The seam has to start where A ends, not where the samples are.
#[test]
fn seam_meets_the_vertices_its_grids_draw() {
    use ifc_lite_city_model::SeamSide::EastWest;
    let width = 100_001;
    let columns = |first: usize| {
        (first..first + width).map(|i| 500_000.0 + i as f64 * 1.000_000_032).collect::<Vec<_>>()
    };
    let (a, b) = (lattice(&columns(0), &[10.0, 9.0]), lattice(&columns(width), &[10.0, 9.0]));
    let drawn = |model: &ifc_lite_city_model::CityModel| {
        let feature = &model.features[0];
        let xs: Vec<f64> = feature
            .mesh
            .positions
            .chunks_exact(3)
            .map(|p| feature.origin[0] + f64::from(p[0]))
            .collect();
        (xs.iter().copied().fold(f64::INFINITY, f64::min), xs.iter().copied().fold(f64::NEG_INFINITY, f64::max))
    };
    let limits = Limits::default();
    let east_of_a = drawn(&build_height_grid(&a, &limits).unwrap()).1;
    let west_of_b = drawn(&build_height_grid(&b, &limits).unwrap()).0;
    assert!((east_of_a - a.positions[width - 1][0]).abs() > 1e-3, "rounding must be visible here");
    let strip = drawn(&seam(EastWest, a, b, &limits).unwrap().unwrap());
    assert!((strip.0 - east_of_a).abs() < 1e-6, "{} vs {east_of_a}", strip.0);
    assert!((strip.1 - west_of_b).abs() < 1e-6, "{} vs {west_of_b}", strip.1);
}
