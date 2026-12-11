// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(feature = "ifcx-param-slice")]

#[path = "../src/ifcx_param_slice.rs"]
mod ifcx_param_slice;

use ifcx_param::jcs::{canonical_string, parse};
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

/// Two unknown references: both are reported, and the first by field path locates it.
#[test]
fn a_load_error_lists_every_error_and_locates_the_first() {
    let fixture = include_str!("../../ifcx-kernel/tests/fixtures/wall-basin.json");
    let definition = canonical_string(&parse(fixture).unwrap())
        .unwrap()
        .replace(r#""args":["depth"]"#, r#""args":["nope1"]"#)
        .replace(r#""args":["bowlHeight"]"#, r#""args":["nope2"]"#);
    let diagnostic = evaluate_slice(&definition, "{}", &[]).unwrap_err();
    let json = serde_json::to_value(&diagnostic).unwrap();
    assert_eq!(json["status"], "load-error");
    assert_eq!(json["code"], "load");
    assert_eq!(json["path"], "/checks/tapHoleOnRim/expr");
    let message = json["message"].as_str().unwrap();
    assert_eq!(message.split("; ").count(), 11, "{message}");
    assert!(
        message.contains("/derived/tailBottom/expr: nope2"),
        "{message}"
    );
}
