// SPDX-License-Identifier: MPL-2.0

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

#[test]
fn a_balanced_exact_overlap_is_neither_an_open_edge_nor_a_grid_alias_14671() {
    let mut slab = tris_to_mesh(&box_mesh([0.; 3], [1.; 3]));
    assert!(!balanced_overlap(&slab));
    // A sheet on one triangle contributes one extra use both ways on
    // each of its three edges. One side alone has an open boundary.
    slab.indices.extend([0, 1, 2]);
    assert!(!balanced_overlap(&slab));
    slab.indices.extend([2, 1, 0]);
    let exact = EdgeLedger::build(&slab, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert_eq!(exact.multiplicity_defects().over_used, 3);
    assert!(balanced_overlap(&slab));
    slab.indices.extend([0, 0, 1]);
    assert!(!balanced_overlap(&slab));
}

#[test]
fn placement_precision_must_keep_every_corner_and_the_removed_material_14671() {
    let origin = [64., 40., 2.];
    let mut thin = tris_to_mesh(&box_mesh([0.; 3], [SNAP_GRID / 8., 1., 1.]));
    thin.origin = origin;
    assert!(strict_closed_mesh(&thin));
    assert!(reframe(thin, [0.; 3]).is_none());

    let mut cut = tris_to_mesh(&box_mesh([0.; 3], [0.75, 1., 1.]));
    cut.origin = origin;
    let placed = tris_to_mesh(&box_mesh(origin, [64.75, 41., 3.]));
    let restored = restore(&placed, origin, 1., &cut).unwrap();
    assert_eq!(restored.origin, origin);
    assert_eq!(restored.positions, cut.positions);
    assert_eq!(restored.normals, cut.normals);
    assert!(strict_closed_mesh(&restored));
    let whole = tris_to_mesh(&box_mesh(origin, [65., 41., 3.]));
    assert!(restore(&whole, origin, 1., &cut).is_none());
    let deeper = tris_to_mesh(&box_mesh(origin, [64.5, 41., 3.]));
    assert!(restore(&deeper, origin, 1., &cut).is_none());
}
