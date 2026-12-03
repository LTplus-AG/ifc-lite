// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::space_volume::{SpaceMembership, SpaceVolume};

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
        Ok([
            self.probe_side(across, -1.0, rooms, triangle_budget)?,
            self.probe_side(across, 1.0, rooms, triangle_budget)?,
        ])
    }

    fn probe_side(
        &self,
        across: [f64; 2],
        sign: f64,
        rooms: &[(u32, SpaceVolume<'_>)],
        budget: &mut usize,
    ) -> Result<PortalSide, PortalRefusal> {
        let mut room = None;
        let mut votes = 0;
        for lane in [-0.25, 0.0, 0.25] {
            for offset in [0.05, 0.15, 0.30] {
                let along = self.width * lane;
                let normal = sign * (self.depth / 2.0 + offset);
                let point = [
                    self.center[0] + across[0] * along - across[1] * normal,
                    self.center[1] + across[1] * along + across[0] * normal,
                    self.center[2],
                ];
                if point.iter().any(|value| !value.is_finite()) {
                    return Err(PortalRefusal::InvalidPortal);
                }
                match probe_point(point, rooms, budget)? {
                    PortalSide::NoRoom => continue,
                    PortalSide::Room(id) if room.is_none_or(|prior| prior == id) => {
                        room = Some(id);
                        votes += 1;
                        break;
                    }
                    _ => return Ok(PortalSide::Ambiguous),
                }
            }
        }
        Ok(match room {
            Some(id) if votes >= 2 => PortalSide::Room(id),
            Some(_) => PortalSide::Ambiguous,
            None => PortalSide::NoRoom,
        })
    }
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
