// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How the host of a cut stands in the building.

use crate::csg::plane_eps::PlaneEps;
use crate::router::voids::geom::opening_frame::{cluster_face_normals, mesh_facets, Merge};
use crate::{Mesh, Point3, Vector3};
use std::cell::OnceCell;

/// Cosine of 3°. The thickness of a lying plate leans less than that off the
/// vertical. Floors and flat roofs are laid to a fall of up to 5 %, which is
/// 2.9°. Anything steeper is built as a pitched roof or a ramp.
const LYING_COS: f64 = 0.998_629_535;
/// As far as `corner_inset` pulls a host corner in before the containment test.
/// Coordinates with a coarser f32 step must not excuse a wider gap (#14988).
const MAX_COVERAGE_ROUNDING: f64 = 1.0e-3;

/// The host in the frame it is cut in.
pub(in crate::router::voids) struct HostPose<'a> {
    host: &'a Mesh,
    /// Whether that is the frame of a wall turned in plan, whose axes are the
    /// wall's run, height and normal (`wall_frame_from_depth`).
    pub(in crate::router::voids) turned: bool,
    /// World-space orthonormal basis of a wall-local frame (`[run, up, normal]`)
    /// so a frame-local cut normal can be projected onto world rounding.
    wall_axes: Option<[Vector3<f64>; 3]>,
    /// Pre-shift world AABB captured before origin clearing or wall-frame
    /// rotation, used to recover the f32 world rounding lost by centring.
    world_bounds: ((f32, f32, f32), (f32, f32, f32)),
    world_eps: OnceCell<Option<PlaneEps>>,
    lies_flat: OnceCell<bool>,
}

impl<'a> HostPose<'a> {
    pub(in crate::router::voids::strategy) fn new(host: &'a Mesh, turned: bool) -> Self {
        let (mn, mx) = host.bounds();
        Self::with_world_bounds(host, turned, None, ((mn.x, mn.y, mn.z), (mx.x, mx.y, mx.z)))
    }

    pub(in crate::router::voids) fn with_world_bounds(
        host: &'a Mesh,
        turned: bool,
        wall_axes: Option<[Vector3<f64>; 3]>,
        world_bounds: ((f32, f32, f32), (f32, f32, f32)),
    ) -> Self {
        Self {
            host,
            turned,
            wall_axes,
            world_bounds,
            world_eps: OnceCell::new(),
            lies_flat: OnceCell::new(),
        }
    }

    /// Cached per-axis world f32 rounding amplitudes, computed at most once per
    /// host; `None` when `host` still sits at its world coordinates (#14570).
    fn world_eps(&self) -> Option<PlaneEps> {
        *self.world_eps.get_or_init(|| {
            let shifted = self.turned || {
                let (mn, mx) = self.host.bounds();
                self.world_bounds != ((mn.x, mn.y, mn.z), (mx.x, mx.y, mx.z))
            };
            shifted.then(|| self.frame_eps())
        })
    }

    /// Rotating the bounds can hide a large world coordinate even when the
    /// original host had zero origin. Keep the per-axis noise for that frame.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::router::voids) fn frame_eps(&self) -> PlaneEps {
        let ((x0, y0, z0), (x1, y1, z1)) = self.world_bounds;
        let bounds = [
            Point3::new(f64::from(x0), f64::from(y0), f64::from(z0)),
            Point3::new(f64::from(x1), f64::from(y1), f64::from(z1)),
        ];
        PlaneEps::from_points(&bounds, 0.0)
    }

    pub(in crate::router::voids) fn rounding_in_frame(
        eps: &PlaneEps,
        axes: &[Vector3<f64>; 3],
        dir: &Vector3<f64>,
    ) -> f64 {
        let world_dir = axes[0] * dir.x + axes[1] * dir.y + axes[2] * dir.z;
        eps.for_normal(&world_dir)
    }

    /// World-coordinate f32 rounding projected onto `dir` (carrying `dir` back
    /// through `wall_axes` when rotated), matching [`PlaneEps::for_normal`] so
    /// perpendicular shifts cannot widen the tolerance; 0 when unshifted (#14570).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::router::voids) fn world_rounding_along(&self, dir: &Vector3<f64>) -> f64 {
        let Some(eps) = self.world_eps() else {
            return 0.0;
        };
        match &self.wall_axes {
            Some(axes) => Self::rounding_in_frame(&eps, axes, dir),
            None => eps.for_normal(dir),
        }
    }

    /// Per-axis cut-frame rounding inherited from pre-shift world f32 storage,
    /// capped at [`MAX_COVERAGE_ROUNDING`] (#14988). Covers both a turned wall
    /// (world- or local-framed) and a local-frame host cut by a world-framed
    /// opening; zero when the host was neither centred nor turned.
    pub(in crate::router::voids) fn coverage_rounding(&self) -> [f64; 3] {
        let Some(eps) = self.world_eps() else {
            return [0.0; 3];
        };
        let axes = self.wall_axes.unwrap_or([Vector3::x(), Vector3::y(), Vector3::z()]);
        axes.map(|axis| eps.for_normal(&axis).min(MAX_COVERAGE_ROUNDING))
    }

    /// Whether the host is a lying plate, such as a floor: its thickness, the
    /// direction most of its surface faces, is vertical. That is read off the
    /// placed body, so neither its class nor its own axes matter.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in crate::router::voids) fn lies_flat(&self) -> bool {
        *self.lies_flat.get_or_init(|| {
            let up = if self.turned { Vector3::y() } else { Vector3::z() };
            // As many clusters as there are: they are 11 degrees apart.
            cluster_face_normals(mesh_facets(self.host, Merge::Weighted), 0.98, Merge::Weighted, usize::MAX, |_, _, _| {})
                .and_then(|sides| sides.into_iter().reduce(|most, side| if side.1 > most.1 { side } else { most }))
                .is_some_and(|(thickness, _)| thickness.dot(&up).abs() >= LYING_COS)
        })
    }
}

#[cfg(test)]
#[path = "pose_tests.rs"]
mod tests;
