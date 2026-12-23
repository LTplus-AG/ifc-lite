// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14552: a 4 x 4 x 0.4 m slab with a BREP body and three round shafts
//! of 60 mm radius had 40 open edges at low quality. The faces on both sides
//! of a shaft's rim divided the same edges at different points. The pass that
//! evens this out took only cuts of two bodies, or in a local frame points that
//! lie on the edge up to a few f32 steps; here they are up to 12.5 um off.
//!
//! The file is made by hand. The fault needs exactly these three shafts in
//! this order: each one alone, every pair and the reverse order were closed.

use ifc_lite_processing::{process, MeshData, ProcessingRequest, TessellationQuality};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};

const SLAB: u32 = 30;

fn slab(quality: TessellationQuality) -> MeshData {
    let content = include_bytes!("fixtures/issue_14552_slab_three_shafts.ifc");
    let result = process(content, &ProcessingRequest::full_pass().quality(quality), &mut ());
    assert_eq!(result.stats.total_csg_failures, 0, "{quality:?}: failed cuts");
    let mut meshes: Vec<_> = result.meshes.into_iter().filter(|m| m.express_id == SLAB).collect();
    assert_eq!(meshes.len(), 1, "{quality:?}: the slab is one mesh");
    meshes.remove(0)
}

fn check(quality: TessellationQuality, segments: f64) {
    let mesh = slab(quality);
    for key in [Key::Bits, Key::Grid(1e-5), Key::Grid(1e-4)] {
        assert_eq!(open_edges(&mesh.positions, &mesh.indices, key), 0, "{quality:?}, {key:?}: open edges");
    }
    // Each shaft is a regular polygon with its corners on the circle.
    let shaft = 0.06 * 0.06 * segments / 2.0 * (std::f64::consts::TAU / segments).sin();
    let expected = (4.0 * 4.0 - 3.0 * shaft) * 0.4;
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!((volume - expected).abs() < 2e-5, "{quality:?}: {volume} m3, expected {expected}");
}

#[test]
fn a_slab_with_three_round_shafts_is_closed_at_every_quality_14552() {
    // Low is the one that was open.
    check(TessellationQuality::Low, 16.0);
    check(TessellationQuality::Medium, 36.0);
    check(TessellationQuality::High, 36.0);
}
