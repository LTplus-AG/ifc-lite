// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(feature = "ifcx-param-slice")]

#[path = "../src/ifcx_param_slice.rs"]
mod ifcx_param_slice;

use ifcx_param_slice::evaluate_slice;

#[test]
fn profile_reaches_the_ifcx_param_evaluator_13035() {
    let definition = include_str!("../../ifcx-kernel/tests/fixtures/wall-basin.json");
    let values = r#"{
        "depth": 0.45,
        "material": {"ref": "a243b7a1-718b-572d-82be-88907b548174"},
        "tapHoleOffset": 0.09,
        "width": 0.6
    }"#;
    let (_, bake) = evaluate_slice(definition, values, &["Clearance".into()]).unwrap();
    assert_eq!(
        bake.children()["Clearance.functional"].output_digest,
        "sha256-f2d982aa8e20e4637e32777ed2960fec9df11e92f0d98549537c1de123894859",
    );

    let (_, bake) = evaluate_slice(definition, values, &[]).unwrap();
    assert_eq!(bake.children().keys().collect::<Vec<_>>(), ["Body"]);
}
