// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::BoundedPrismPlan;
use crate::{Mesh, Point2, Point3, Vector3};

/// A boundary in the world's XY plane.
fn boundary(corners: &[[f64; 2]]) -> BoundedPrismPlan {
    BoundedPrismPlan {
        contour: corners.iter().map(|&[x, y]| Point2::new(x, y)).collect(),
        origin: Point3::origin(),
        x_axis: Vector3::x(),
        y_axis: Vector3::y(),
        z_axis: Vector3::z(),
    }
}

/// A triangle with corners at (0, 0), (4, 0) and (4, 1).
fn host() -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 4.0, 0.0, 0.0, 4.0, 1.0, 0.0];
    mesh.normals = vec![0.0; 9];
    mesh.indices = vec![0, 1, 2];
    mesh
}

/// Both windings, open and closed, with a corner in the middle of a side.
#[test]
fn a_convex_boundary_holds_what_lies_inside_or_on_it() {
    let mut corners = vec![[0.0, 0.0], [2.0, 0.0], [4.0, 0.0], [4.0, 1.0], [0.0, 1.0]];
    for _ in 0..2 {
        assert!(boundary(&corners).boundary_holds(&host()), "{corners:?}");
        let mut closed = corners.clone();
        closed.push(corners[0]);
        assert!(boundary(&closed).boundary_holds(&host()), "{closed:?}");
        corners.reverse();
    }
}

/// 2^-18 is 16 steps of an f32 just below 4 and a quarter of the kernel's grid.
#[test]
fn a_side_just_short_of_the_host_does_not_hold_it() {
    let step = 2.0_f64.powi(-18);
    let to = |right: f64| boundary(&[[-1.0, -1.0], [right, -1.0], [right, 2.0], [-1.0, 2.0]]);
    assert!(to(4.0 + step).boundary_holds(&host()));
    assert!(!to(4.0 - step).boundary_holds(&host()));
}

/// The notch reaches between the host's corners, which all lie inside.
#[test]
fn a_concave_or_empty_boundary_proves_nothing() {
    let notched = [[-1.0, -1.0], [5.0, -1.0], [5.0, 2.0], [2.0, 0.25], [-1.0, 2.0]];
    assert!(!boundary(&notched).boundary_holds(&host()));
    assert!(!boundary(&[]).boundary_holds(&host()));
    assert!(!boundary(&[[-9.0, 0.0], [9.0, 0.0]]).boundary_holds(&host()));
}
