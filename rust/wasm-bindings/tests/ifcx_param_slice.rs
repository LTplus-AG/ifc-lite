// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(feature = "ifcx-param-slice")]

#[path = "../src/ifcx_param_slice.rs"]
mod ifcx_param_slice;

use ifcx_param::jcs::{canonical_string, parse, Value};
use ifcx_param_slice::evaluate_slice;

#[test]
fn profile_reaches_the_ifcx_param_evaluator_13035() {
    let definition = FIXTURE;
    let values = r#"{
        "depth": 0.45,
        "material": {"ref": "a243b7a1-718b-572d-82be-88907b548174"},
        "tapHoleOffset": 0.09,
        "width": 0.6
    }"#;
    let (clearance, bake) = evaluate_slice(definition, values, &["Clearance".into()]).unwrap();
    assert_eq!(
        bake.children()["Clearance.functional"].output_digest,
        "sha256-f2d982aa8e20e4637e32777ed2960fec9df11e92f0d98549537c1de123894859",
    );

    let (body, bake) = evaluate_slice(definition, values, &[]).unwrap();
    assert_eq!(bake.children().keys().collect::<Vec<_>>(), ["Body"]);

    // #95: the stamp identifies the effective representations, regardless of request order.
    let loaded = ifcx_param::definition::Definition::load(definition).unwrap();
    let digest = ifcx_param_slice::profile_digest(&clearance).unwrap();
    assert_eq!(
        digest,
        loaded.bake_profile_digest(&["Body".into(), "Clearance".into()])
    );
    assert_ne!(digest, ifcx_param_slice::profile_digest(&body).unwrap());
}

const FIXTURE: &str = include_str!("../../ifcx-kernel/tests/fixtures/wall-basin.json");

fn load_diagnostic(definition: &str) -> serde_json::Value {
    serde_json::to_value(evaluate_slice(definition, "{}", &[]).unwrap_err()).unwrap()
}

/// Two unknown references give 11 errors: the first by field path locates the diagnostic and
/// leads the message, ten are listed and the rest counted.
#[test]
fn a_load_error_lists_the_errors_and_locates_the_first() {
    let definition = canonical_string(&parse(FIXTURE).unwrap())
        .unwrap()
        .replace(r#""args":["depth"]"#, r#""args":["nope1"]"#)
        .replace(r#""args":["bowlHeight"]"#, r#""args":["nope2"]"#);
    let json = load_diagnostic(&definition);
    assert_eq!(json["status"], "load-error");
    assert_eq!(json["code"], "load");
    assert_eq!(json["path"], "#/checks/tapHoleOnRim/expr");
    let message = json["message"].as_str().unwrap();
    assert!(
        message.starts_with("load at /checks/tapHoleOnRim/expr: "),
        "{message}"
    );
    assert!(
        message.contains("/derived/tailBottom/expr: nope2"),
        "{message}"
    );
    assert!(message.ends_with("; and 1 more"), "{message}");

    // An unsupported member is no load error, but the message counts it too.
    let with_unsupported = definition
        .replacen(r#""ops":[{"#, &format!(r#""ops":[{{"clips":{CLIPS},"#), 1)
        .replace("ifcx-param/1.0", CLIPS_SINCE);
    assert_ne!(with_unsupported, definition);
    let json = load_diagnostic(&with_unsupported);
    let message = json["message"].as_str().unwrap();
    assert!(message.ends_with("; and 2 more"), "{message}");
}

/// `clips` is a member of language 1.2 that ifcx-param does not evaluate yet.
const CLIPS: &str = r#"{"args":[true],"op":"lit"}"#;
const CLIPS_SINCE: &str = "ifcx-param/1.2";

/// The fixture with `count` ops that use `clips`.
fn with_unsupported_ops(count: usize) -> String {
    let Value::Object(mut root) = parse(FIXTURE).unwrap() else {
        panic!("the fixture is an object")
    };
    root.insert("language".into(), Value::String(CLIPS_SINCE.into()));
    let Some(Value::Array(representations)) = root.get_mut("representations") else {
        panic!("the fixture has representations")
    };
    let Value::Object(representation) = &mut representations[0] else {
        panic!("a representation is an object")
    };
    let Some(Value::Array(ops)) = representation.get_mut("ops") else {
        panic!("a representation has ops")
    };
    let Value::Object(op) = &mut ops[0] else {
        panic!("an op is an object")
    };
    op.insert("clips".into(), parse(CLIPS).unwrap());
    let copy = op.clone();
    ops.extend((1..count).map(|i| {
        let mut op = copy.clone();
        op.insert("id".into(), Value::String(format!("copy{i}")));
        Value::Object(op)
    }));
    canonical_string(&Value::Object(root)).unwrap()
}

/// An unsupported member locates the diagnostic with code `unsupported` when nothing is invalid.
#[test]
fn an_unsupported_member_reports_code_unsupported() {
    let json = load_diagnostic(&with_unsupported_ops(1));
    assert_eq!(json["code"], "unsupported", "{json}");
    assert_eq!(json["path"], "#/representations/0/ops/0/clips", "{json}");
}

/// ifcx-param lists 1,000 unsupported members at most, so a full list gives a lower bound.
#[test]
fn a_full_list_of_unsupported_members_is_a_lower_bound() {
    for (count, tail) in [(999, "; and 989 more"), (1_001, "; and at least 990 more")] {
        let json = load_diagnostic(&with_unsupported_ops(count));
        let message = json["message"].as_str().unwrap();
        assert!(message.ends_with(tail), "{count}: {message}");
    }
}

/// A value outside its input's `range` fails, though it evaluated before ifcx-param 0.4.0.
#[test]
fn a_value_out_of_range_names_its_input() {
    let values = r#"{"depth": 0.7, "material": {"ref": "a243b7a1-718b-572d-82be-88907b548174"}}"#;
    let error = evaluate_slice(FIXTURE, values, &[]).unwrap_err();
    let json = serde_json::to_value(error).unwrap();
    assert_eq!(json["status"], "evaluation-error", "{json}");
    assert_eq!(json["code"], "range", "{json}");
    assert_eq!(json["path"], "#/inputs/depth", "{json}");
}

/// A plate with a round hole: a `difference` through the ifc-lite kernel.
#[test]
fn a_difference_bakes() {
    let definition = include_str!("../../ifcx-kernel/tests/fixtures/drilled-plate.json");
    let (_, bake) = evaluate_slice(definition, "{}", &[]).unwrap();
    let body = &bake.children()["Body"];
    assert_eq!(body.output_digest, DRILLED_PLATE);
}

/// The one `rust/ifcx-kernel/tests/booleans` pins.
const DRILLED_PLATE: &str =
    "sha256-6a1297d2f5017040e204d22bfba2e4b000c588602faa1d9e633c01fb24a750ca";
