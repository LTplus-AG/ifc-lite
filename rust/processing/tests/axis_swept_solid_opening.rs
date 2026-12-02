// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening whose only shape is `IFCSHAPEREPRESENTATION(ctx,'Axis','SweptSolid',...)`.
//! IFC4.3 Table 1 makes Axis a line representation, so the SweptSolid type is
//! what the items are and the opening still cuts. Case (h) of the synthetic
//! opening fixture: wall #185 (4 x 0.2 x 3 m) voided by opening #192
//! (1 x 0.4 x 2 m extrusion, through the wall) leaves 2.4 - 0.4 = 2.0 m^3.

use ifc_lite_processing::process_geometry;

const FD: &str = include_str!("../../../tests/fixtures/synthetic-retained/f-d-openings.ifc");

fn signed_volume(positions: &[f32], indices: &[u32]) -> f64 {
    let p = |i: u32| {
        let i = i as usize * 3;
        [positions[i] as f64, positions[i + 1] as f64, positions[i + 2] as f64]
    };
    indices.chunks_exact(3).map(|t| {
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    }).sum()
}

fn volume(result: &ifc_lite_processing::ProcessingResult, id: u32) -> Option<f64> {
    let meshes: Vec<_> = result.meshes.iter().filter(|m| m.express_id == id).collect();
    (!meshes.is_empty()).then(|| meshes.iter().map(|m| signed_volume(&m.positions, &m.indices)).sum())
}

#[test]
fn axis_swept_solid_opening_cuts_its_wall() {
    let result = process_geometry(&FD);
    let wall = volume(&result, 185).expect("wall #185 meshes");
    assert!((wall - 2.0).abs() < 1e-4, "wall #185 must be cut to 2.0 m^3, got {wall}");
    let opening = volume(&result, 192).expect("opening #192 meshes");
    assert!((opening - 0.8).abs() < 1e-4, "opening #192 is 1 x 0.4 x 2 m, got {opening}");
}
