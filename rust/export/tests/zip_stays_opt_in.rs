// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `zip` stays out of the export, ffi and wasm dependency graphs unless asked for.
//!
//! `zip`'s deflate backend switches `flate2` to zlib-rs for every crate in a
//! downstream build, so these crates take `ifc-lite-processing` with default
//! features off (its `ifczip` default is what pulls `zip` in). Export's own
//! `ifczip` feature turns it back on, and the server names it for `.ifcZIP`
//! uploads.

use std::process::Command;

/// What `package`'s normal dependency graph holds. Dev-dependencies are left
/// out, since a downstream build never sees them.
#[derive(Debug, PartialEq)]
struct Graph {
    zip: bool,
    /// flate2's zlib-rs backend, which `zip`'s deflate feature turns on.
    zlib_rs: bool,
}

fn graph(package: &str, features: &[&str]) -> Graph {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let mut cmd = Command::new(cargo);
    cmd.current_dir(env!("CARGO_MANIFEST_DIR"))
        .args(["tree", "--locked", "-e", "normal,features", "--prefix", "none", "-p", package]);
    for feature in features {
        cmd.args(["--features", feature]);
    }
    let out = cmd.output().expect("run cargo tree");
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && stdout.starts_with(&format!("{package} v")),
        "cargo tree -p {package} failed: {}",
        String::from_utf8_lossy(&out.stderr),
    );
    Graph {
        zip: stdout.lines().any(|line| line.starts_with("zip v")),
        zlib_rs: stdout.lines().any(|line| line.starts_with("flate2 feature \"zlib-rs\"")),
    }
}

#[test]
fn default_builds_leave_zip_and_zlib_rs_out() {
    for package in ["ifc-lite-export", "ifc-lite-ffi", "ifc-lite-wasm"] {
        assert_eq!(graph(package, &[]), Graph { zip: false, zlib_rs: false }, "{package}");
    }
}

#[test]
fn the_ifczip_features_bring_zip_back() {
    // zlib-rs is asserted on too, so the default test's `zlib_rs: false` is
    // not passing only because the line it looks for no longer exists.
    let on = Graph { zip: true, zlib_rs: true };
    assert_eq!(graph("ifc-lite-export", &["ifczip"]), on);
    assert_eq!(graph("ifc-lite-server", &[]), on);
}
