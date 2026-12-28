// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A refused cut of an opening leaves its second candidate to use (#14698).

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

fn block() -> Mesh {
    tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]))
}

/// Refused by `validate_mesh` in every build, so no accept gate is needed.
fn refused_block() -> Mesh {
    let mut mesh = block();
    mesh.positions[0] = f32::NAN;
    mesh
}

/// The block without one of its triangles: torn, but accepted by every build
/// that has no topology gate.
#[cfg(not(feature = "csg_topology_gate"))]
fn torn_block() -> Mesh {
    let mut mesh = block();
    mesh.indices.truncate(mesh.indices.len() - 3);
    mesh
}

fn reasons(clipper: &ClippingProcessor) -> Vec<BoolFailureReason> {
    clipper.take_failures().into_iter().map(|failure| failure.reason).collect()
}

/// The records describe the cut that is kept: nothing of the refused one, and
/// the spare's own tear.
#[cfg(not(feature = "csg_topology_gate"))]
#[test]
fn a_refused_cut_gives_way_to_the_spare_and_leaves_no_record() {
    let clipper = ClippingProcessor::new();
    let earlier = BoolFailureReason::EmptyOperand;
    clipper.record_failure(BoolOp::Difference, earlier.clone());
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(torn_block()) };

    let Ok((cut, closed)) = clipper.first_accepted(candidates) else {
        panic!("the spare passes every check and must be taken");
    };
    assert_eq!(cut.indices, torn_block().indices);
    clipper.record_known_tear(BoolOp::Difference, &cut, closed);

    let torn = BoolFailureReason::KernelError(OPEN_TOPOLOGY_MESSAGE.to_string());
    assert_eq!(reasons(&clipper), vec![earlier, torn]);
}

/// A seam below the diagnostic grid can make a merged cut the spare
/// without making it a reportable tear (#15111).
#[test]
fn a_refused_cut_keeps_the_spares_own_closure_verdict() {
    let clipper = ClippingProcessor::new();
    let mut spare = block();
    spare.positions[0] += crate::kernel::mesh_bridge::SNAP_GRID as f32;
    assert!(!crate::mesh_check::directed_closed_exact(&spare));
    assert!(clipper.closed_or_hairline(&spare));
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(spare) };
    let Ok((cut, closed)) = clipper.first_accepted(candidates) else {
        panic!("the merged cut passes the accept gates");
    };
    clipper.record_known_tear(BoolOp::Difference, &cut, closed);
    assert!(reasons(&clipper).is_empty());
}

/// Nothing usable is left: the caller learns why and falls back as before.
#[test]
fn two_refused_candidates_are_one_refused_cut() {
    let clipper = ClippingProcessor::new();
    let candidates = CutCandidates { cut: refused_block(), closed: Some(true), spare: Some(refused_block()) };

    let refused = clipper.first_accepted(candidates);

    assert!(matches!(refused, Err(GroupReject::InvalidOutput)));
    assert_eq!(reasons(&clipper), vec![BoolFailureReason::KernelOutputInvalid]);
}
