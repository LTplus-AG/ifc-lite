// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a finer cut has to pass before it replaces the first one (#14988).

use super::*;
use crate::diagnostics::BoolFailureReason;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

fn block() -> Mesh {
    tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]))
}

/// The closure check reads positions only, so a normal that is no number has to be
/// caught by the validation. The records of the first cut stay as they are.
#[test]
fn a_rest_that_fails_validation_is_refused_without_a_record() {
    let clipper = ClippingProcessor::new();
    clipper.record_failure(BoolOp::Difference, BoolFailureReason::EmptyOperand);
    assert!(clipper.accepts(&block()));

    let mut broken = block();
    broken.normals[0] = f32::NAN;
    assert!(crate::exact_topology::strict_closed_mesh(&broken));
    assert!(!clipper.accepts(&broken));

    let failures = clipper.take_failures();
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].reason, BoolFailureReason::EmptyOperand);
}

/// Everything at the origin: no scale gives that a size.
#[test]
fn operands_without_an_extent_are_not_cut_again() {
    let mut point = block();
    point.positions.fill(0.0);
    let census = crate::csg::CsgCensus::new();
    census.with_scope(|| {
        budget::begin();
        assert!(finer_rest(&point, &point).is_none());
        assert_eq!(budget::count(), 0);
    });
    assert!(census.take().is_empty());
}
