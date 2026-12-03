// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{
    space_volume::{SpaceMembership, SpaceVolume},
    Mesh,
};

#[path = "space_portal_host.rs"]
mod host;

/// Horizontal cross section of a doorway, in the common mesh coordinate frame.
#[derive(Clone, Copy, Debug)]
pub struct SpacePortal {
    pub center: [f64; 3],
    pub across: [f64; 2],
    pub width: f64,
    pub depth: f64,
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
    /// Each candidate is billed for a whole-volume query, even on an AABB miss.
    pub fn probe(
        &self,
        rooms: &[(u32, SpaceVolume<'_>)],
        triangle_budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(None, rooms, triangle_budget)
    }

    /// Require all six probe segments to clear the unique host's net mesh.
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
            || self.width <= 0.0
            || self.depth <= 0.0
        {
            return Err(PortalRefusal::InvalidPortal);
        }
        let across = [x / length, y / length];
        let negative = self.probe_segments(across, -1.0);
        let positive = self.probe_segments(across, 1.0);
        let segments = negative.iter().chain(&positive);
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

    fn probe_segments(&self, across: [f64; 2], sign: f64) -> [[[f64; 3]; 2]; 3] {
        // A probe is evidence of contact at the opening face. Searching farther
        // can jump a partition or a gap and pick a different room.
        let normal = sign * (self.depth / 2.0 + 0.05);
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

fn probe_point(
    point: [f64; 3],
    rooms: &[(u32, SpaceVolume<'_>)],
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    let mut room = None;
    for (id, solid) in rooms {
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
