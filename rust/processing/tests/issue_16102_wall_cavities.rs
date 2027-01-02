// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cavities in walls stay as drawn (#16102), through the whole pipeline.
//! `rust/geometry/tests/issue_16102_wall_cavities.rs` tests the cut alone.

#[path = "../../geometry/tests/support/wall_cavities.rs"]
mod wall_cavities;

use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, Key};
use std::sync::Arc;
use wall_cavities::{Case, HOST};

#[track_caller]
fn check(case: &Case) {
    let mut wrong = Vec::new();
    for &turn in case.turns {
        let ifc = case.ifc(turn, [0.0; 2]);
        let result = process(ifc.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
        let meshes: Vec<_> = result.meshes.iter().filter(|m| m.express_id == HOST).collect();
        assert!(!meshes.is_empty(), "turned {turn} degrees: no host");
        let (mut triangles, mut open) = (Vec::new(), 0);
        for mesh in meshes {
            let corner = |i: u32| {
                [0, 1, 2].map(|k| f64::from(mesh.positions[3 * i as usize + k]) + mesh.origin[k])
            };
            triangles.extend(mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(corner)));
            open += open_edges(&mesh.positions, &mesh.indices, Key::Bits);
        }
        let (fault, failures) = (case.fault(turn, [0.0; 2], &triangles), result.stats.total_csg_failures);
        if fault.is_some() || open != 0 || failures != 0 {
            let fault = fault.unwrap_or_default();
            wrong.push(format!("placed turned {turn} degrees: {open} open edges, {failures} failed cuts, {fault}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

wall_cavities::test_each_cavity!(super::check);

/// Each of the three layers is cut by itself, and was before #16102.
#[test]
fn cavity_as_deep_as_its_layer() {
    check(&wall_cavities::cavity_as_deep_as_its_layer());
}

/// The recess #6975 in the outer finish of wall #6934 is drawn 11 mm deep. The
/// layer already has it, and keeps 1.0007 mm behind it over its first 20 mm.
/// That counts as a millimetre, so the finish ends there as it always did.
#[test]
fn a_recess_that_leaves_a_millimetre_of_finish_opens_rvt01_6934() {
    let bytes = ifc_lite_testkit::fixture_bytes_or_skip!("various/rvt01.ifc");
    // The direction along the wall, in the world. The meshes are in the axes of the site.
    let along = [-0.742_920_945_366_950_97, 0.669_379_166_791_943_09];
    let request = ProcessingRequest::full_pass().ids(Some(Arc::new([6934].into())));
    for (skip, drawn) in [(true, 3.062), (false, 3.042)] {
        let result = process(&bytes, &request.clone().skip_voids(skip), &mut ());
        assert_eq!((result.meshes.len(), result.stats.total_csg_failures), (3, 0), "without openings: {skip}");
        let (to_world, finish) = (result.frame.world_mapper(), &result.meshes[1]);
        let at: Vec<f64> = finish
            .positions
            .chunks_exact(3)
            .map(|p| to_world(std::array::from_fn(|k| f64::from(p[k]) + finish.origin[k])))
            .map(|p| p[0] * along[0] + p[1] * along[1])
            .collect();
        let length = at.iter().copied().fold(f64::MIN, f64::max) - at.iter().copied().fold(f64::MAX, f64::min);
        assert!((length - drawn).abs() < 1.0e-4, "{length} m long instead of {drawn}, without openings: {skip}");
    }
}
