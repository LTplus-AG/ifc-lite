// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A wall that left the grid of the analytic cut, stored about another origin than the one on
//! the grid. `rust/wasm-bindings/tests/wasm32_op_parity.rs` runs the same on wasm32.

#[path = "own_planes_origin/case.rs"]
mod case;

#[test]
fn each_corner_is_stored_from_its_own_origin() {
    case::assert_each_corner_is_stored_from_its_own_origin();
}
