// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounding-volume trees over space and obstacle bounds, so a probe visits
//! only the spaces and obstacles near it instead of every one in the model.

use crate::{
    kernel::broadphase::{seg_hits_aabb, tri_aabb, Bvh},
    math::tol::SPATIAL_PROBE_SURFACE_EPS_M,
    space_portal::{segment_touches, PortalRefusal},
    space_volume::SpaceVolume,
    Mesh,
};

// Bound the work of one room lookup independently of triangle sampling.
const MAX_ROOM_LOOKUP_NODES: usize = 65_536;

pub struct SpaceIndex<'a> {
    spaces: Vec<(u32, SpaceVolume<'a>)>,
    space_tree: Bvh,
    /// Triangles, by element id, that a probe must not cross between a face
    /// and its sample point.
    obstacles: Vec<(u32, [[f64; 3]; 3])>,
    obstacle_tree: Bvh,
}

impl<'a> SpaceIndex<'a> {
    pub fn new(spaces: Vec<(u32, SpaceVolume<'a>)>) -> Self {
        Self::with_obstacles(spaces, Vec::new())
    }

    /// `obstacles` are the elements (by id, in the spaces' frame) that can
    /// separate a face from a room, such as a thin partition flush with it.
    /// They are indexed by triangle, so a path pays only for the triangles
    /// near it. Unreadable triangles are left out.
    pub fn with_obstacles<'b>(spaces: Vec<(u32, SpaceVolume<'a>)>, obstacles: impl IntoIterator<Item = (u32, &'b [Mesh])>) -> Self {
        let space_bounds: Vec<_> = spaces.iter().map(|(_, volume)| volume.world_bounds().into()).collect();
        let mut indexed = Vec::new();
        for (id, parts) in obstacles {
            for mesh in parts {
                for corners in mesh.indices.chunks_exact(3).filter_map(|indices| triangle(mesh, indices)) {
                    indexed.push((grow(tri_aabb(&corners)), (id, corners)));
                }
            }
        }
        let (bounds, obstacles): (Vec<_>, Vec<_>) = indexed.into_iter().unzip();
        Self {
            spaces,
            space_tree: Bvh::from_aabbs(&space_bounds),
            obstacles,
            obstacle_tree: Bvh::from_aabbs(&bounds),
        }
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
        let limit = (*budget).min(MAX_ROOM_LOOKUP_NODES);
        let mut remaining = limit;
        let lookup = self.space_tree.point_candidates_bounded(
            point,
            SPATIAL_PROBE_SURFACE_EPS_M,
            &mut positions,
            &mut remaining,
        );
        *budget -= limit - remaining;
        lookup.map_err(|_| PortalRefusal::WorkLimit)?;
        positions.sort_unstable();
        Ok(positions.into_iter().map(|position| &self.spaces[position as usize]))
    }

    /// Whether `segment` touches no obstacle other than `own`. Each tree node
    /// and each candidate triangle of another obstacle costs one unit.
    pub fn clear_path(&self, segment: [[f64; 3]; 2], own: u32, budget: &mut usize) -> Result<bool, PortalRefusal> {
        if segment.iter().flatten().any(|value| !value.is_finite()) {
            return Err(PortalRefusal::InvalidPortal);
        }
        let mut positions = Vec::new();
        self.obstacle_tree
            .ray_candidates_bounded(segment[0], segment[1], &mut positions, budget)
            .map_err(|_| PortalRefusal::WorkLimit)?;
        for position in positions {
            let (id, corners) = self.obstacles[position as usize];
            if id == own {
                continue;
            }
            *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
            // Near an acute corner the triangle test reaches past the grown box
            // the tree indexes, and the tree's pad grows with the model.
            if segment_touches(segment, corners)
                && seg_hits_aabb(segment[0], segment[1], &tri_aabb(&corners), SPATIAL_PROBE_SURFACE_EPS_M)
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn world(mesh: &Mesh, xyz: &[f32]) -> [f64; 3] {
    std::array::from_fn(|axis| f64::from(xyz[axis]) + mesh.origin[axis])
}

/// World corners of one triangle, or `None` when a corner is missing or not
/// finite.
fn triangle(mesh: &Mesh, indices: &[u32]) -> Option<[[f64; 3]; 3]> {
    let corner = |index: u32| {
        // No `index * 3`: it can overflow `usize` on wasm32.
        let point = world(mesh, mesh.positions.chunks_exact(3).nth(index as usize)?);
        point.iter().all(|value| value.is_finite()).then_some(point)
    };
    Some([corner(indices[0])?, corner(indices[1])?, corner(indices[2])?])
}

/// Grow bounds by the tolerance within which a triangle test counts contact.
fn grow((low, high): ([f64; 3], [f64; 3])) -> ([f64; 3], [f64; 3]) {
    (low.map(|value| value - SPATIAL_PROBE_SURFACE_EPS_M), high.map(|value| value + SPATIAL_PROBE_SURFACE_EPS_M))
}
