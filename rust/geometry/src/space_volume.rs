// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Point membership in a closed, oriented, triangulated space body.

use crate::{
    math::tol::{SPACE_VOLUME_BARYCENTRIC_EPS, SPACE_VOLUME_RAY_PARALLEL_SIN, SPATIAL_PROBE_SURFACE_EPS_M},
    mesh_check::is_watertight,
    Mesh,
};
use nalgebra::Vector3;

/// Indeterminate includes points on or numerically close to the surface.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SpaceMembership {
    Inside,
    Outside,
    Indeterminate,
}

#[derive(Clone)]
pub struct SpaceVolume<'a> {
    mesh: &'a Mesh,
    low: Vector3<f64>,
    high: Vector3<f64>,
}

impl<'a> SpaceVolume<'a> {
    /// Positions are local offsets from the mesh origin, in metres.
    pub fn new(mesh: &'a Mesh) -> Option<Self> {
        if !mesh.positions.len().is_multiple_of(3)
            || !mesh.indices.len().is_multiple_of(3)
            || mesh.positions.iter().any(|value| !value.is_finite())
            || mesh.origin.iter().any(|value| !value.is_finite())
            || mesh
                .indices
                .iter()
                .any(|&index| index as usize >= mesh.positions.len() / 3)
            || !is_watertight(mesh)
        {
            return None;
        }

        let mut low = Vector3::repeat(f64::INFINITY);
        let mut high = Vector3::repeat(f64::NEG_INFINITY);
        for xyz in mesh.positions.chunks_exact(3) {
            for axis in 0..3 {
                let value = f64::from(xyz[axis]);
                low[axis] = low[axis].min(value);
                high[axis] = high[axis].max(value);
            }
        }
        (0..3)
            .all(|axis| high[axis] > low[axis])
            .then_some(Self { mesh, low, high })
    }

    pub(crate) fn triangle_count(&self) -> usize {
        self.mesh.indices.len() / 3
    }

    /// Bounds in the common frame, with the surface tolerance included.
    pub(crate) fn world_bounds(&self) -> [[f64; 3]; 2] {
        [
            std::array::from_fn(|axis| self.mesh.origin[axis] + self.low[axis] - SPATIAL_PROBE_SURFACE_EPS_M),
            std::array::from_fn(|axis| self.mesh.origin[axis] + self.high[axis] + SPATIAL_PROBE_SURFACE_EPS_M),
        ]
    }

    pub(crate) fn bounds_contains(&self, point: [f64; 3]) -> bool {
        self.local_bounds_contains(Vector3::from(point) - Vector3::from(self.mesh.origin))
    }

    fn local_bounds_contains(&self, point: Vector3<f64>) -> bool {
        (0..3).all(|axis| {
            point[axis] >= self.low[axis] - SPATIAL_PROBE_SURFACE_EPS_M
                && point[axis] <= self.high[axis] + SPATIAL_PROBE_SURFACE_EPS_M
        })
    }

    /// Tests a point in the same rebased frame as the mesh origin.
    pub fn classify(&self, point: [f64; 3]) -> SpaceMembership {
        if point.iter().any(|value| !value.is_finite()) {
            return SpaceMembership::Indeterminate;
        }
        let point = Vector3::from(point) - Vector3::from(self.mesh.origin);
        if !self.local_bounds_contains(point) {
            return SpaceMembership::Outside;
        }

        let mut membership = None;
        for direction in [
            [1.0, 0.231, 0.371],
            [0.493, 1.0, -0.273],
            [-0.317, 0.617, 1.0],
        ] {
            match self.cast(point, Vector3::from(direction).normalize()) {
                RayResult::Surface => return SpaceMembership::Indeterminate,
                RayResult::Grazing => continue,
                RayResult::Winding(winding) => {
                    if winding.abs() > 1 {
                        return SpaceMembership::Indeterminate;
                    }
                    let current = if winding != 0 {
                        SpaceMembership::Inside
                    } else {
                        SpaceMembership::Outside
                    };
                    if membership.is_some_and(|previous| previous != current) {
                        return SpaceMembership::Indeterminate;
                    }
                    membership = Some(current);
                }
            }
        }
        membership.unwrap_or(SpaceMembership::Indeterminate)
    }

    fn cast(&self, point: Vector3<f64>, direction: Vector3<f64>) -> RayResult {
        let mut winding = 0;
        let mut grazed = false;
        for indices in self.mesh.indices.chunks_exact(3) {
            let a = self.vertex(indices[0]);
            let ab = self.vertex(indices[1]) - a;
            let ac = self.vertex(indices[2]) - a;
            let normal = ab.cross(&ac);
            let cross = direction.cross(&ac);
            let det = ab.dot(&cross);
            if det.abs() <= normal.norm() * SPACE_VOLUME_RAY_PARALLEL_SIN {
                continue;
            }

            let offset = point - a;
            let offset_cross = offset.cross(&ab);
            let u = offset.dot(&cross) / det;
            let v = direction.dot(&offset_cross) / det;
            let w = 1.0 - u - v;
            if u.min(v).min(w) < -SPACE_VOLUME_BARYCENTRIC_EPS {
                continue;
            }
            let distance = ac.dot(&offset_cross) / det;
            if distance.abs() <= SPATIAL_PROBE_SURFACE_EPS_M {
                return RayResult::Surface;
            }
            if distance > 0.0 {
                grazed |= u.min(v).min(w) <= SPACE_VOLUME_BARYCENTRIC_EPS;
                winding += if det < 0.0 { 1 } else { -1 };
            }
        }
        if grazed {
            RayResult::Grazing
        } else {
            RayResult::Winding(winding)
        }
    }

    fn vertex(&self, index: u32) -> Vector3<f64> {
        let start = index as usize * 3;
        let xyz = &self.mesh.positions[start..start + 3];
        Vector3::new(xyz[0].into(), xyz[1].into(), xyz[2].into())
    }
}

enum RayResult {
    Surface,
    Grazing,
    Winding(i64),
}

#[cfg(test)]
#[path = "space_volume_tests.rs"]
mod tests;
