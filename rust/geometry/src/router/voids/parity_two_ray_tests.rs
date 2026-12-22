// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! When two rays may call a point outside.

use super::*;

/// Two rays must agree before a point is outside. The unit box has no +x
/// face: the first ray leaves through the gap and misreads the point
/// inside, the second one meets the bottom face. No ray comes near an edge,
/// so this does not depend on how a hit there counts.
#[test]
fn a_point_is_outside_only_when_both_rays_say_so() {
    let mut torn = Mesh::new();
    for (x, y) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
        torn.positions.extend_from_slice(&[x, y, 0.0, x, y, 1.0]);
    }
    // Even vertices are the bottom corners, each followed by its top one.
    for [a, b, c, d] in [[0, 6, 4, 2], [1, 3, 5, 7], [0, 2, 3, 1], [4, 6, 7, 5], [0, 1, 7, 6]] {
        torn.indices.extend_from_slice(&[a, b, c, a, c, d]);
    }
    let inside = Point3::new(0.5, 0.2, 0.2);
    assert!(!point_inside_mesh(&torn, inside), "premise: the first ray misreads the point");
    assert!(!point_outside_mesh_agreed(&torn, inside), "the second ray disagrees");
    assert!(point_outside_mesh_agreed(&torn, Point3::new(2.0, 2.0, 2.0)), "both rays agree");
}
