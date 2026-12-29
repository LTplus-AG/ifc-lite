// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Triangle shape as the mesh census reads it.
//!
//! One measure for the repo: a triangle's longest edge over its altitude onto
//! that edge. It is what `mesh_census` reports and what
//! `scripts/mesh-census-compare.mjs` judges a geometry change by, so code that
//! decides between two triangulations asks the same question here.

use super::area::corners;
use crate::math::v3::{cross, dot, norm, sub};
use crate::mesh::Mesh;

/// Longest edge over altitude above which a triangle is a sliver: the bar of
/// `mesh_census`.
const SLIVER_ASPECT: f64 = 50.0;

/// The census's shape reading of a mesh.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TriangleShape {
    /// Triangles past [`SLIVER_ASPECT`].
    pub slivers: usize,
    /// The worst aspect of any triangle with area; 0 for a mesh without one.
    pub max_aspect: f64,
}

/// Read `mesh` as the census does. Triangles without area and triangles naming
/// a vertex the mesh does not have are left out, as there.
pub fn triangle_shape(mesh: &Mesh) -> TriangleShape {
    let mut shape = TriangleShape { slivers: 0, max_aspect: 0.0 };
    for t in mesh.indices.as_chunks::<3>().0 {
        let Some([a, b, c]) = corners(mesh, t) else {
            continue;
        };
        let (u, v, w) = (sub(b, a), sub(c, a), sub(c, b));
        let twice_area = norm(cross(u, v));
        // Written as "not a positive finite area", so a NaN or infinite area is
        // left out by this test rather than by `f64::max` dropping a NaN aspect.
        if !(twice_area > 0.0 && twice_area.is_finite()) {
            continue;
        }
        // Longest edge squared over twice the area: the edge over its altitude.
        let aspect = dot(u, u).max(dot(v, v)).max(dot(w, w)) / twice_area;
        shape.max_aspect = shape.max_aspect.max(aspect);
        shape.slivers += usize::from(aspect > SLIVER_ASPECT);
    }
    shape
}
