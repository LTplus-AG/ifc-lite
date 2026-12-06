// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{
    math::tol::SPATIAL_PROBE_FACE_OFFSET_M,
    space_volume::{SpaceMembership, SpaceVolume},
    Mesh,
};

#[path = "space_portal_host.rs"]
mod host;

/// Fitted doorway bounds in the common mesh coordinate frame.
#[derive(Clone, Copy, Debug)]
pub struct SpacePortal {
    pub center: [f64; 3],
    pub across: [f64; 2],
    pub width: f64,
    pub depth: f64,
    pub height: f64,
}

/// A single side's evidence. One-sided results do not establish exterior.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PortalSide {
    Room(u32),
    NoRoom,
    Ambiguous,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PortalRefusal {
    InvalidPortal,
    BlockedAperture,
    UnavailableHostGeometry,
    WorkLimit,
}

impl SpacePortal {
    /// The caller supplies bounded candidate volumes, all in the portal frame.
    /// The budget covers bounding-box visits and triangle tests.
    pub fn probe(
        &self,
        rooms: &[(u32, SpaceVolume<'_>)],
        triangle_budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(None, rooms, triangle_budget)
    }

    /// Check clearance at three lanes and three heights in the host's net mesh.
    pub fn probe_through_host(
        &self,
        host: &[Mesh],
        rooms: &[(u32, SpaceVolume<'_>)],
        triangle_budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(Some(host), rooms, triangle_budget)
    }

    fn probe_impl(
        &self,
        host: Option<&[Mesh]>,
        rooms: &[(u32, SpaceVolume<'_>)],
        budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        let [x, y] = self.across;
        let length = x.hypot(y);
        if !length.is_finite()
            || length <= f64::EPSILON
            || self.center.iter().any(|value| !value.is_finite())
            || !self.width.is_finite()
            || !self.depth.is_finite()
            || !self.height.is_finite()
            || self.width <= 0.0
            || self.depth <= 0.0
            || self.height <= 0.0
        {
            return Err(PortalRefusal::InvalidPortal);
        }
        let across = [x / length, y / length];
        let [low, high] = if let Some(host) = host {
            host::aperture_faces(host, self, across, budget)?
        } else {
            [-self.depth / 2.0, self.depth / 2.0]
        };
        // Probes stay just past the faces. Searching farther can jump another
        // partition or a gap and pick a different room.
        let negative = self.probe_segments(across, low - SPATIAL_PROBE_FACE_OFFSET_M);
        let positive = self.probe_segments(across, high + SPATIAL_PROBE_FACE_OFFSET_M);
        let segments = [-0.25, 0.0, 0.25].into_iter().flat_map(|level| {
            negative.iter().chain(&positive).map(move |segment| {
                segment.map(|[x, y, z]| [x, y, z + self.height * level])
            })
        });
        if segments.clone().flatten().flatten().any(|value| !value.is_finite()) {
            return Err(PortalRefusal::InvalidPortal);
        }
        if let Some(host) = host {
            host::require_clearance(host, segments, budget)?;
        }
        Ok([
            probe_side(negative.map(|[_, point]| point), rooms, budget)?,
            probe_side(positive.map(|[_, point]| point), rooms, budget)?,
        ])
    }

    fn probe_segments(&self, across: [f64; 2], normal: f64) -> [[[f64; 3]; 2]; 3] {
        [-0.25, 0.0, 0.25].map(|lane| {
            let along = self.width * lane;
            let start = [
                self.center[0] + across[0] * along,
                self.center[1] + across[1] * along,
                self.center[2],
            ];
            let end = [start[0] - across[1] * normal, start[1] + across[0] * normal, start[2]];
            [start, end]
        })
    }
}

fn probe_side(
    points: [[f64; 3]; 3],
    rooms: &[(u32, SpaceVolume<'_>)],
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    let mut room = None;
    let mut votes = 0;
    for point in points {
        match probe_point(point, rooms, budget)? {
            PortalSide::NoRoom => {}
            PortalSide::Room(id) if room.is_none_or(|prior| prior == id) => {
                room = Some(id);
                votes += 1;
            }
            _ => return Ok(PortalSide::Ambiguous),
        }
    }
    Ok(match room {
        Some(id) if votes >= 2 => PortalSide::Room(id),
        Some(_) => PortalSide::Ambiguous,
        None => PortalSide::NoRoom,
    })
}

/// Locate a unique containing room within the supplied work budget.
pub fn probe_point(
    point: [f64; 3],
    rooms: &[(u32, SpaceVolume<'_>)],
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    if point.iter().any(|value| !value.is_finite()) {
        return Err(PortalRefusal::InvalidPortal);
    }
    let mut room = None;
    for (id, solid) in rooms {
        *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
        if !solid.bounds_contains(point) {
            continue;
        }
        *budget = budget
            .checked_sub(solid.triangle_count().saturating_mul(3))
            .ok_or(PortalRefusal::WorkLimit)?;
        match solid.classify(point) {
            SpaceMembership::Outside => {}
            SpaceMembership::Inside if room.is_none_or(|prior| prior == *id) => room = Some(*id),
            _ => return Ok(PortalSide::Ambiguous),
        }
    }
    Ok(room.map_or(PortalSide::NoRoom, PortalSide::Room))
}

/// Only distinct, resolved rooms form a graph edge.
pub fn connected_rooms(sides: [PortalSide; 2]) -> Option<[u32; 2]> {
    match sides {
        [PortalSide::Room(a), PortalSide::Room(b)] if a != b => Some([a.min(b), a.max(b)]),
        _ => None,
    }
}
