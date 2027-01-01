// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14136: void formers enclosed in a slab part are taken out of its
//! volume, also when the cut leaves a hairline on the part's outer shell.
//!
//! Both fixtures are synthetic: the dimensions are those of the issue's
//! public file, the layout is our own. One `IfcSlab` without a body has rows
//! of void formers (500 x 500 x 212 mm boxes, 88 mm below the top face) and one
//! `IfcBuildingElementPart` of 2300 x 3000 x 400 mm, so the part takes every
//! row. The rows are turned a few degrees against the part: eight formers lie
//! wholly inside it and the ones at its rim cross a side face at that angle.
//!
//! The cut was right, and the part then read 0.85 m3 too large with no failed
//! cut. Where a former's side meets the part's side at a few degrees, the cut
//! leaves a seam of some hundredths of a millimetre. The cut's rule counts
//! that as closed (0.1 mm grid). The winding pass welds at 0.01 mm, found the
//! outer shell open, and turned the eight enclosed formers outward, which
//! counts each of them twice.

use ifc_lite_processing::{process_geometry, MeshData};

/// Each fixture's part and its volume in m3: the rectangle minus the union
/// of the formers, as vertical prisms, computed outside ifc-lite (Shapely).
const PARTS: [(&str, u32, f64); 2] = [
    ("issue_14136_enclosed_formers_a.ifc", 124, 2.031886),
    ("issue_14136_enclosed_formers_b.ifc", 124, 2.024287),
];

fn position(mesh: &MeshData, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [0, 1, 2].map(|k| f64::from(mesh.positions[b + k]))
}

/// Signed volume about the mesh's first corner, so a hairline costs nothing
/// that can be measured.
fn volume(mesh: &MeshData) -> f64 {
    let o = position(mesh, mesh.indices[0]);
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
                let p = position(mesh, i);
                [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
            });
            a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum::<f64>()
        / 6.0
}

#[test]
fn issue_14136_enclosed_formers_leave_the_part_smaller_not_larger() {
    for (fixture, part, expected) in PARTS {
        let path = format!("{}/tests/fixtures/{fixture}", env!("CARGO_MANIFEST_DIR"));
        let content = std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"));
        let result = process_geometry(&content);

        let meshes: Vec<&MeshData> = result.meshes.iter().filter(|m| m.express_id == part).collect();
        assert_eq!(meshes.len(), 1, "{fixture}: part #{part} is one mesh");
        let actual = volume(meshes[0]);
        assert!(
            (actual - expected).abs() < expected * 1.0e-4,
            "{fixture}: part #{part} has {actual:.6} m3 of concrete, expected {expected:.6}"
        );
        assert_eq!(result.stats.total_csg_failures, 0, "{fixture}: no opening cut fails");
    }
}
