// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How the host of a cut stands in the building.

use crate::router::voids::geom::opening_frame::{cluster_face_normals, mesh_facets, Merge};
use crate::{Mesh, Vector3};
use std::cell::OnceCell;

/// Cosine of 3°. The thickness of a lying plate leans less than that off the
/// vertical. Floors and flat roofs are laid to a fall of up to 5 %, which is
/// 2.9°. Anything steeper is built as a pitched roof or a ramp.
const LYING_COS: f64 = 0.998_629_535;

/// The host in the frame it is cut in.
pub(in crate::router::voids) struct HostPose<'a> {
    host: &'a Mesh,
    /// Whether that is the frame of a wall turned in plan, whose axes are the
    /// wall's run, height and normal (`wall_frame_from_depth`).
    pub(in crate::router::voids) turned: bool,
    lies_flat: OnceCell<bool>,
}

impl<'a> HostPose<'a> {
    pub(in crate::router::voids) fn new(host: &'a Mesh, turned: bool) -> Self {
        Self { host, turned, lies_flat: OnceCell::new() }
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
