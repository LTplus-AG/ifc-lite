// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cutting a closed mesh in two along a plane: which half keeps what only touches it.

use super::{ClippingProcessor, Plane};
use crate::error::Result;
use crate::mesh::Mesh;

impl ClippingProcessor {
    /// One half of a closed mesh that is cut in two along `plane`: like
    /// [`Self::clip_mesh`], except for what only touches the plane. A face lying
    /// ON it stays only with the half whose material it bounds, read from its
    /// winding: `mesh` has to be wound outward. A triangle that reaches the plane
    /// from the other half gives this one nothing. `clip_mesh` keeps the face in
    /// both halves and a sliver without area of the triangle, because each half
    /// counts the plane as its own.
    pub(crate) fn clip_half(&self, mesh: &Mesh, plane: &Plane) -> Result<Mesh> {
        self.clip_mesh_with_eps(mesh, plane, true)
            .map(|(clipped, _)| clipped)
    }
}
