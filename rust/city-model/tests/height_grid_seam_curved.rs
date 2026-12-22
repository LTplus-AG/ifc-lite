// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14219: the seam's inward check on strongly curved grids with few valid
//! samples. Each grid here is an annulus sector: row 0 on a circle of 1000 m,
//! row 1 on a circle of 1010 m, one column every 0.4 degrees.

use ifc_lite_city_model::{
    build_height_grid_seam, CityModel, GridLatticeKey, HeightGrid, Limits, SeamBridgeInput,
    SeamSide,
};
use serde_json::json;

const STEP_DEG: f64 = 0.4;

/// Columns at `first + k * step` degrees on radii `radii`; `valid(col)` per column.
fn arc(
    first: f64,
    step: f64,
    columns: usize,
    radii: [f64; 2],
    valid: impl Fn(usize) -> bool,
) -> HeightGrid {
    let positions = radii
        .into_iter()
        .flat_map(|r| {
            (0..columns).map(move |c| {
                let (sin, cos) = (first + c as f64 * step).to_radians().sin_cos();
                [r * cos, r * sin, 10.0]
            })
        })
        .collect();
    HeightGrid {
        width: columns,
        height: 2,
        positions,
        valid: (0..2 * columns).map(|i| valid(i % columns)).collect(),
        metadata: json!({}),
    }
}

fn seam(grid_a: HeightGrid, grid_b: HeightGrid) -> Option<CityModel> {
    let key = GridLatticeKey {
        crs: "EPSG:32632".into(),
        vertical_crs: "EPSG:3855".into(),
        source_kind: "DSM".into(),
        sampling: "pixel-center".into(),
    };
    let input = SeamBridgeInput {
        side: SeamSide::EastWest,
        key_a: key.clone(),
        key_b: key,
        max_spacing_m: 15.0,
        grid_a,
        grid_b,
    };
    build_height_grid_seam(&input, &Limits::default()).unwrap()
}

/// Grid A sweeps 200 degrees. Only its first cell and its border column are
/// valid, so the nearest valid sample behind the border is 199.6 degrees back,
/// across the line through the border chord.
fn sparse_half_ring() -> HeightGrid {
    let columns = 501;
    arc(0.0, STEP_DEG, columns, [1000.0, 1010.0], move |c| {
        c <= 1 || c == columns - 1
    })
}

fn ring_after_a(columns: usize, radii: [f64; 2]) -> HeightGrid {
    arc(200.0 + STEP_DEG, STEP_DEG, columns, radii, |_| true)
}

#[test]
fn seam_bridges_a_strongly_curved_grid_with_sparse_valid_samples() {
    let a = sparse_half_ring();
    // The far valid sample lies on the seam's side of the border chord line,
    // the next sample inward (masked) on the grid's own side.
    let chord = |p: [f64; 3]| {
        let (b0, b1) = (a.positions[500], a.positions[1001]);
        (b1[0] - b0[0]) * (p[1] - b0[1]) - (b1[1] - b0[1]) * (p[0] - b0[0])
    };
    assert!(!a.valid[499] && a.valid[1]);
    assert!(chord(a.positions[1]).signum() != chord(a.positions[499]).signum());

    let model =
        seam(a, ring_after_a(2, [1000.0, 1010.0])).expect("a continuous curved lattice bridges");
    let mesh = &model.features[0].mesh;
    assert_eq!(mesh.indices.len(), 6, "one seam cell");
    assert!(model.complete);
    // The cell lies between 200 and 200.4 degrees, nowhere near A's far cell.
    for p in mesh.positions.chunks_exact(3) {
        let (x, y) = (
            model.features[0].origin[0] + f64::from(p[0]),
            model.features[0].origin[1] + f64::from(p[1]),
        );
        let angle = y.atan2(x).to_degrees().rem_euclid(360.0);
        assert!(
            (199.99..=200.41).contains(&angle),
            "seam vertex at {angle} degrees"
        );
    }
}

#[test]
fn curved_sparse_grids_still_refuse_reversed_folded_and_overlapping_borders() {
    // Reversed rows: B's border runs outward-to-inward against A's.
    assert!(seam(sparse_half_ring(), ring_after_a(2, [1010.0, 1000.0])).is_none());
    // Folded: B's columns run back over A's border cell.
    let folded = arc(200.0 + STEP_DEG, -STEP_DEG, 2, [1000.0, 1010.0], |_| true);
    assert!(seam(sparse_half_ring(), folded).is_none());
    // Overlapping: B wraps round the ring onto A's valid cell at 0..0.4 degrees.
    // Its border cell continues A's lattice, so only the valid samples further
    // in can show the overlap.
    assert!(seam(sparse_half_ring(), ring_after_a(402, [1000.0, 1010.0])).is_none());
    // The same ring stopping short of A's valid cell bridges.
    assert!(seam(sparse_half_ring(), ring_after_a(398, [1000.0, 1010.0])).is_some());
}
