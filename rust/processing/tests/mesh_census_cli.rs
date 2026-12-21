// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `mesh_census` argument parsing and the request it builds (#14048).

#[path = "../examples/mesh_census/cli.rs"]
mod cli;

use cli::parse_args;
use ifc_lite_processing::{process, OpeningFilterMode};

fn parse(args: &[&str]) -> Result<cli::Cli, String> {
    parse_args(args.iter().map(|arg| arg.to_string()))
}

/// Flags used to be read only in a fixed order at the front, so
/// `--ids 1,2 --no-voids model.ifc` opened a file named `--no-voids`.
#[test]
fn flags_are_read_in_any_order() {
    let cli = parse(&["--ids", "1, 2", "--no-voids", "a.ifc", "b.ifc"]).expect("parses");
    assert!(cli.no_voids);
    assert_eq!(cli.ids, Some([1, 2].into()));
    assert_eq!(cli.models, ["a.ifc", "b.ifc"]);
    let cli = parse(&["a.ifc", "--no-voids"]).expect("parses");
    assert!(cli.no_voids);
    assert_eq!(cli.models, ["a.ifc"]);
}

#[test]
fn bad_arguments_are_errors_not_model_paths() {
    assert!(parse(&["--no-void", "a.ifc"]).is_err());
    assert!(parse(&["--ids"]).is_err());
    assert!(parse(&["--ids", "1,x", "a.ifc"]).is_err());
    assert!(parse(&["--no-voids"]).is_err());
}

fn wall_triangles(args: &[&str]) -> usize {
    let model = include_bytes!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
    let result = process(model, &parse(args).expect("parses").request(), &mut ());
    result.meshes.iter().filter(|m| m.express_id == 30).map(|m| m.indices.len() / 3).sum()
}

/// `--no-voids` used to select `OpeningFilterMode::IgnoreAll`, which clears
/// voids only in a model with a window or door. This wall has three openings
/// and no filling, so it was still cut.
#[test]
fn no_voids_leaves_a_host_without_fillings_uncut() {
    let request = parse(&["--no-voids", "a.ifc"]).expect("parses").request();
    assert!(request.skip_voids);
    assert_eq!(request.opening_filter, OpeningFilterMode::Default);
    let (gross, cut) = (wall_triangles(&["--no-voids", "m.ifc"]), wall_triangles(&["m.ifc"]));
    assert_eq!(gross, 12, "an uncut wall is one box");
    assert!(cut > gross, "the default census cuts the openings ({cut} triangles)");
}
