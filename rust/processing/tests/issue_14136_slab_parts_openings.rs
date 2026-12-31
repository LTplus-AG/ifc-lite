// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14136: the openings of a host slab, cut from each of its parts.
//!
//! `tests/fixtures/issue_14136_slab_parts.ifc` is synthetic. One `IfcSlab`
//! without a body has 84 round `IfcOpeningElement`s and is split into two
//! `IfcBuildingElementPart`s, so every part takes all 84 openings. Half the
//! openings lie on the rim of a hole the part's profile already has, half pass
//! 50 mm beyond both faces, and many overlap each other.
//!
//! The opening union refuses several of those overlapping clusters and leaves
//! them to the exact cuts. Its refused work used to stay charged to the
//! element's exact-work budget, so one part had none left: 47 cuts tripped
//! and most of its openings became boxes or stayed uncut.

use ifc_lite_processing::{process_geometry, MeshData};
use std::collections::HashMap;

/// The parts and their volumes in m3: outline minus holes minus the union of
/// the openings, times the 250 mm depth, computed outside ifc-lite (Shapely).
const PARTS: [(u32, f64); 2] = [(148, 4.885521), (194, 4.459608)];

/// A corner of part #194, where an opening's side meets that of a hole in the profile, in
/// metres. Worked out from the lines in the file.
const CORNER_14824: [f64; 2] = [9.893_885_6, 0.864_939_0];

fn position(mesh: &MeshData, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [0, 1, 2].map(|k| f64::from(mesh.positions[b + k]))
}

fn volume(mesh: &MeshData) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| position(mesh, i));
            a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum::<f64>()
        / 6.0
}

/// Directed edges without their opposite, vertices matched at 10 um.
fn unpaired_edges(mesh: &MeshData) -> i32 {
    let key = |i: u32| position(mesh, i).map(|v| (v / 1.0e-5).round() as i64);
    let mut edges: HashMap<([i64; 3], [i64; 3]), i32> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(key);
        for (x, y) in [(a, b), (b, c), (c, a)] {
            *edges.entry((x.min(y), x.max(y))).or_insert(0) += if x < y { 1 } else { -1 };
        }
    }
    edges.values().map(|n| n.abs()).sum()
}

#[test]
fn issue_14136_every_part_of_a_voided_slab_is_cut_exactly() {
    let path = format!("{}/tests/fixtures/issue_14136_slab_parts.ifc", env!("CARGO_MANIFEST_DIR"));
    let content = std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"));
    let result = process_geometry(&content);

    for (part, expected) in PARTS {
        let meshes: Vec<&MeshData> = result.meshes.iter().filter(|m| m.express_id == part).collect();
        assert_eq!(meshes.len(), 1, "part #{part} is one mesh");
        let actual = volume(meshes[0]).abs();
        assert!(
            (actual - expected).abs() < expected * 1.0e-3,
            "part #{part} has {actual:.4} m3 of concrete, expected {expected:.4}"
        );
        assert_eq!(unpaired_edges(meshes[0]), 0, "part #{part} is closed");
    }
    assert_eq!(result.stats.total_csg_failures, 0, "no opening cut fails");

    // #14824: uniting the openings moved this corner 71 um along the hole's side, once that
    // union closed. Two steps of the kernel's grid are 31 um.
    let part = result.meshes.iter().find(|m| m.express_id == 194).expect("part #194");
    for z in [0.0, 0.25] {
        let off = (0..part.positions.len() as u32 / 3)
            .map(|i| position(part, i))
            .filter(|p| (p[2] - z).abs() < 1.0e-6)
            .map(|p| (p[0] - CORNER_14824[0]).hypot(p[1] - CORNER_14824[1]))
            .fold(f64::INFINITY, f64::min);
        assert!(off < 3.1e-5, "the corner at z = {z} is {:.1} um off", off * 1.0e6);
    }
}
