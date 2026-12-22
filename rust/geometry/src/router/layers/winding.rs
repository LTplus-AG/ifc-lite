// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The host's winding before it is sliced. The slabs are open, so the
//! per-element pass (`orient_mesh_outward_verdict`) can't turn them any more.
use crate::Mesh;
use nalgebra::Vector3;

/// Rounding left in the sums of [`reads_outward`], relative to their size.
const REL_EPS: f64 = 1e-5;

/// Whether the surface sums of `mesh` are those of a closed body wound outward.
/// It is a cheap test for skipping [`crate::orient_mesh_outward`]: one pass, no
/// adjacency.
///
/// Over a closed body wound outward the area vectors `a` add up to zero, and
/// `x·a.x`, `y·a.y` and `z·a.z` each add up to its volume. An open surface or a
/// face wound the wrong way breaks the first. Two opposite faces wound the wrong
/// way, such as both caps of a prism, cancel there and break the second.
///
/// Two cases pass that the orienter would change. A separate closed body wound
/// inward beside a larger one wound outward has the sums of a cavity. And a face
/// below about a hundred-thousandth of the surface is lost in the rounding, such
/// as the side of a small notch in a slab 100 m long.
pub(super) fn reads_outward(mesh: &Mesh) -> bool {
    let point = |index: u32| {
        let at = index as usize * 3;
        let p = mesh.positions.get(at..at + 3)?;
        Some(Vector3::new(
            f64::from(p[0]),
            f64::from(p[1]),
            f64::from(p[2]),
        ))
    };
    let Some(origin) = mesh.indices.first().and_then(|&index| point(index)) else {
        return false;
    };
    let (mut area, mut moment) = (Vector3::<f64>::zeros(), Vector3::<f64>::zeros());
    let (mut area_size, mut moment_size) = (0.0_f64, 0.0_f64);
    for triangle in mesh.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) =
            (point(triangle[0]), point(triangle[1]), point(triangle[2]))
        else {
            return false;
        };
        let (a, b, c) = (a - origin, b - origin, c - origin);
        let normal = (b - a).cross(&(c - a)) * 0.5;
        let centre = (a + b + c) / 3.0;
        area += normal;
        moment += centre.component_mul(&normal);
        area_size += normal.norm();
        moment_size += normal.norm() * centre.norm();
    }
    let volume = moment.sum() / 3.0;
    let slack = REL_EPS * moment_size;
    area.norm() <= REL_EPS * area_size
        && volume > slack
        && moment.iter().all(|sum| (sum - volume).abs() <= slack)
}

#[cfg(test)]
#[path = "winding_tests.rs"]
mod tests;
