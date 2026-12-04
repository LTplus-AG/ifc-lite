/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! The crate's one public item reports the package version (#12753).

#[test]
fn version_is_the_package_version() {
    assert_eq!(ifc_lite_param::VERSION, env!("CARGO_PKG_VERSION"));
    assert!(!ifc_lite_param::VERSION.is_empty());
}
