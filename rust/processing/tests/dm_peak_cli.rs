// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `dm_peak` argument parsing (#14048).

#[path = "../examples/dm_peak/cli.rs"]
mod cli;

use cli::{parse_args, Cli, Parsed};

fn parse(args: &[&str]) -> Result<Parsed, String> {
    parse_args(args.iter().map(|arg| arg.to_string()))
}

/// One model per process is the point of the tool: a second path used to
/// replace the first silently.
#[test]
fn a_second_model_path_is_refused_not_substituted() {
    let error = parse(&["a.ifc", "b.ifc"]).unwrap_err();
    assert!(error.contains("\"a.ifc\"") && error.contains("\"b.ifc\""), "{error}");
    assert!(parse(&["a.ifc", "--json", "b.ifc"]).is_err());
}

#[test]
fn the_missing_entities_value_names_every_accepted_variant() {
    let error = parse(&["a.ifc", "--entities"]).unwrap_err();
    for variant in ["all", "rooted", "rooted-postfilter", "both"] {
        assert!(error.contains(variant), "{error} omits {variant}");
    }
}

#[test]
fn one_path_with_flags_parses_to_a_run() {
    assert_eq!(
        parse(&["--entities", "rooted-postfilter", "m.ifc", "--json"]),
        Ok(Parsed::Run(Cli { path: "m.ifc".into(), variants: vec!["rooted-postfilter"], json: true }))
    );
    assert_eq!(
        parse(&["m.ifc", "--entities", "both"]),
        Ok(Parsed::Run(Cli { path: "m.ifc".into(), variants: vec!["all", "rooted"], json: false }))
    );
    assert_eq!(parse(&["m.ifc", "-h"]), Ok(Parsed::Help));
    assert!(parse(&["m.ifc", "--entities", "some"]).is_err());
    assert!(parse(&[]).is_err());
}
