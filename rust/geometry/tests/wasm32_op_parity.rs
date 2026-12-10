// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! wasm32 vs native parity for the geometry ops the IFCX parametric evaluator
//! needs (ifcx-param M0, W1.18): `extrude_profile`,
//! `ClippingProcessor::subtract_operand`, `ClippingProcessor::clip_mesh`, both
//! union entries (`kernel::mesh_bridge::union` and
//! `ClippingProcessor::union_mesh`), and the production `IfcRevolvedAreaSolid`
//! revolve. Native and wasm32-wasip1 run this file; wasm32-unknown-unknown
//! runs the same cases from `rust/wasm-bindings`. Report and commands:
//! `rust/geometry/tests/wasm32_op_parity/REPORT.md`.
//!
//! The pin is absolute exact-bit output on purpose: cross-target bit
//! identity is the contract under test, and no single run sees both
//! targets, so each leg compares itself with the recorded native value. An
//! intended change to these ops re-pins it.
//!
//! One `#[test]` on purpose: the budget cases change the process-global cap,
//! and wasm32 cannot spawn the child process other budget tests use to
//! isolate that.
//!
//! The pin is the default build's output. The CSG accept gates reject the
//! near-coplanar host the budget cases use, so the gated CI legs skip it.
#![cfg(not(any(feature = "csg_manifold_gate", feature = "csg_topology_gate")))]

#[path = "wasm32_op_parity/cases.rs"]
mod cases;

#[test]
fn geometry_ops_match_the_pinned_native_output_on_every_target() {
    cases::assert_matches_pin();
}
