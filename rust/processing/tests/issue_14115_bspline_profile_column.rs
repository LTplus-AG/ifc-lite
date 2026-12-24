// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14115 through the whole pipeline: an `IfcColumn` whose `IfcCsgSolid`
//! subtracts an extrusion of a profile with a rational B-spline arc segment
//! got no mesh at all. The fixture is the committed IFC spec probe, whose
//! expectations (`spec_probes/expectations.json`) carry the derivations:
//! column #60 is a 4 x 4 x 1 box less a quarter disc of radius 1
//! (16 - pi/4 m^3), proxy #80 a profile with a parabolic B-spline segment
//! extruded 1 m (3.5 + 1/3 m^3).

use ifc_lite_processing::{process_geometry, ProcessingResult};
use ifc_lite_testkit::mesh::signed_volume;
use std::f64::consts::FRAC_PI_4;

const PROBE: &str =
    include_str!("../../../tools/ifcopenshell_reference/spec_probes/bspline_profile_csg.ifc");

fn volume(result: &ProcessingResult, id: u32) -> f64 {
    let meshes: Vec<_> = result.meshes.iter().filter(|m| m.express_id == id).collect();
    assert!(!meshes.is_empty(), "#{id} must mesh");
    meshes.iter().map(|m| signed_volume(&m.positions, &m.indices)).sum()
}

#[test]
fn issue_14115_bspline_profile_csg_column_meshes_cut() {
    let result = process_geometry(PROBE);
    let column = volume(&result, 60);
    assert!((column - (16.0 - FRAC_PI_4)).abs() < 0.01, "column #60: {column}");
    let proxy = volume(&result, 80);
    assert!((proxy - (3.5 + 1.0 / 3.0)).abs() < 0.01, "proxy #80: {proxy}");
    assert_eq!(result.stats.total_csg_failures, 0);
}
