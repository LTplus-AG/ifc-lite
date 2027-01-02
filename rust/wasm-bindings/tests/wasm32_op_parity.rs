// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometry op parity, wasm32-unknown-unknown leg (the shipping browser
//! target). Runs the same cases and asserts the same pin as the native test
//! `rust/geometry/tests/wasm32_op_parity.rs`; the case module is shared by
//! path so the two legs cannot drift.
//!
//! Run: `wasm-pack test --node rust/wasm-bindings --test wasm32_op_parity`
//! (wired into .github/workflows/determinism.yml).
//! Report: rust/geometry/tests/wasm32_op_parity/REPORT.md
//! No CSG accept-gate cfg here (unlike the native file): ifc-lite-wasm
//! forwards neither `csg_manifold_gate` nor `csg_topology_gate`.
#![cfg(target_arch = "wasm32")]

#[path = "../../geometry/tests/wasm32_op_parity/cases.rs"]
mod cases;

/// The case of `rust/geometry/tests/own_planes_origin.rs`.
#[path = "../../geometry/tests/own_planes_origin/case.rs"]
mod own_planes_origin;

use wasm_bindgen_test::wasm_bindgen_test;

#[wasm_bindgen_test]
fn geometry_ops_match_the_pinned_native_output_on_wasm32() {
    cases::assert_matches_pin();
}

#[wasm_bindgen_test]
fn each_corner_is_stored_from_its_own_origin() {
    own_planes_origin::assert_each_corner_is_stored_from_its_own_origin();
}
