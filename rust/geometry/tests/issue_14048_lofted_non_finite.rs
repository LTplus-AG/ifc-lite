// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: a tapered (lofted) extrusion refuses loops it cannot represent
//! instead of returning a mesh with non-finite positions and normals.

use ifc_lite_geometry::{extrude_profile_lofted, Error, Profile2D};
use nalgebra::Point2;

/// Two identical triangles spanning ±5e307: equal vertex counts, so no loop is
/// resampled, and only the resampled loop's perimeter used to be checked. The
/// loft returned `Ok` with 12 non-finite positions and 4 non-finite normals.
#[test]
fn equal_length_loops_with_an_overflowing_perimeter_are_refused() {
    let triangle = || {
        Profile2D::new(vec![
            Point2::new(-5e307, 0.0),
            Point2::new(5e307, 0.0),
            Point2::new(0.0, 1.0),
        ])
    };
    let result = extrude_profile_lofted(&triangle(), &triangle(), 2.0, None);
    match result {
        Err(Error::InvalidProfile(_)) => {}
        Ok(mesh) => {
            let bad = mesh.positions.iter().chain(&mesh.normals).filter(|v| !v.is_finite()).count();
            panic!("accepted with {bad} non-finite position/normal components");
        }
        Err(other) => panic!("refused with the wrong error: {other:?}"),
    }
}
