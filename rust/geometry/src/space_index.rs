// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A bounding-volume tree over space bounds, so a point probe visits only the
//! spaces whose bounds can contain it instead of every space in the model.

use crate::{
    kernel::broadphase::Bvh, math::tol::SPATIAL_PROBE_SURFACE_EPS_M, space_portal::PortalRefusal,
    space_volume::SpaceVolume,
};

pub struct SpaceIndex<'a> {
    spaces: Vec<(u32, SpaceVolume<'a>)>,
    tree: Bvh,
}

impl<'a> SpaceIndex<'a> {
    pub fn new(spaces: Vec<(u32, SpaceVolume<'a>)>) -> Self {
        let bounds: Vec<_> = spaces.iter().map(|(_, volume)| volume.world_bounds().into()).collect();
        Self { tree: Bvh::from_aabbs(&bounds), spaces }
    }

    /// Spaces whose bounds may contain `point`, in space order. Each tree
    /// node visited costs one budget unit. The radius covers rounding between
    /// the world bounds and each space's local bounds test.
    pub(crate) fn candidates(
        &self,
        point: [f64; 3],
        budget: &mut usize,
    ) -> Result<impl Iterator<Item = &(u32, SpaceVolume<'a>)>, PortalRefusal> {
        let mut positions = Vec::new();
        self.tree
            .point_candidates_bounded(point, SPATIAL_PROBE_SURFACE_EPS_M, &mut positions, budget)
            .map_err(|_| PortalRefusal::WorkLimit)?;
        positions.sort_unstable();
        Ok(positions.into_iter().map(|position| &self.spaces[position as usize]))
    }
}
