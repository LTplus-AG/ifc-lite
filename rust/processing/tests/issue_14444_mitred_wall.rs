// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14444: a mitred wall whose opening runs past the mitre. The wall's
//! boolean leaves corners that differ only by rounding. A fix that was tried
//! closed them in the item, and the opening's cut then left the finished wall
//! with 7 unmatched edges. So this checks the wall after its opening is cut.

use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::process_geometry;
use ifc_lite_testkit::mesh::signed_volume;

const WALL: u32 = 31;

#[test]
fn issue_14444_a_mitred_wall_stays_closed_after_its_opening_is_cut() {
    let result = process_geometry(include_str!("fixtures/issue_14444_mitred_wall.ifc"));
    let walls: Vec<_> = result.meshes.iter().filter(|mesh| mesh.express_id == WALL).collect();
    assert_eq!(walls.len(), 1, "one wall mesh");
    let (positions, indices) = (&walls[0].positions, &walls[0].indices);
    for key in [VertexKey::BitsZeroFolded, VertexKey::GridMul(1.0e5)] {
        let ledger = EdgeLedger::build_raw(positions, indices, key, Degenerate::SkipEdge);
        assert!(!indices.is_empty() && ledger.strictly_paired(), "{} unmatched edges", ledger.undirected_defects());
    }
    let volume = signed_volume(positions, indices);
    assert!((volume - 8.077942).abs() < 1.0e-4, "got {volume} m3");
}
