// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{
    math::tol::SPATIAL_PROBE_FACE_OFFSET_M,
    space_index::SpaceIndex,
    space_volume::{SpaceMembership, SpaceVolume},
    Mesh,
};

#[path = "space_portal_host.rs"]
mod host;
pub(crate) use host::segment_touches;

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
    /// Probe the candidate rooms in the portal frame.
    pub fn probe(
        &self,
        rooms: &[(u32, SpaceVolume<'_>)],
        budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(None, budget, |path, budget| probe_point(path[1], rooms, budget))
    }

    /// Check host clearance before probing the supplied rooms.
    pub fn probe_through_host(
        &self,
        host: &[Mesh],
        rooms: &[(u32, SpaceVolume<'_>)],
        budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(Some(host), budget, |path, budget| probe_point(path[1], rooms, budget))
    }

    /// The caller supplies indexed candidate volumes, all in the portal frame.
    /// The budget covers bounding-box visits and triangle tests. Probes skip
    /// the obstacle `own`, the element the portal was fitted to.
    pub fn probe_indexed(
        &self,
        own: u32,
        rooms: &SpaceIndex<'_>,
        triangle_budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(None, triangle_budget, |path, budget| probe_past_face(path, own, rooms, budget))
    }

    /// Probe the room just past each face at one lane, given as a fraction
    /// of the width from the centre (within ±0.5). Walls use this to pair
    /// rooms locally.
    pub fn probe_lane(
        &self,
        lane: f64,
        own: u32,
        rooms: &SpaceIndex<'_>,
        budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        let across = self.unit_across()?;
        if !(-0.5..=0.5).contains(&lane) {
            return Err(PortalRefusal::InvalidPortal);
        }
        let reach = self.depth / 2.0 + SPATIAL_PROBE_FACE_OFFSET_M;
        let mut sides = [PortalSide::NoRoom; 2];
        for (side, normal) in sides.iter_mut().zip([-reach, reach]) {
            *side = probe_past_face(self.probe_segment(across, lane, normal), own, rooms, budget)?;
        }
        Ok(sides)
    }

    /// Check clearance at seven lanes and three heights in the host's net
    /// mesh; five neighbouring lanes must be clear.
    /// Room probes skip the host (`host_id`) but stop at any other obstacle
    /// in `rooms` between the aperture and the probe point.
    pub fn probe_through_host_indexed(
        &self,
        host_id: u32,
        host: &[Mesh],
        rooms: &SpaceIndex<'_>,
        triangle_budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        self.probe_impl(Some(host), triangle_budget, |path, budget| probe_past_face(path, host_id, rooms, budget))
    }

    fn probe_impl(
        &self,
        host: Option<&[Mesh]>,
        budget: &mut usize,
        probe: impl Fn([[f64; 3]; 2], &mut usize) -> Result<PortalSide, PortalRefusal>,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        let across = self.unit_across()?;
        let Some(host) = host else {
            let reach = [-self.depth / 2.0, self.depth / 2.0];
            return self.probe_rooms(across, ROOM_LANES, reach, budget, probe);
        };
        let [low, high] = host::aperture_faces(host, self, across, budget)?;
        // Clear from the middle of the measured faces, since the cutter's own
        // centre can lie outside the host.
        let middle = (low + high) / 2.0;
        let mut portal = *self;
        portal.center[0] -= across[1] * middle;
        portal.center[1] += across[0] * middle;
        let reach = [low - middle, high - middle];
        let lanes = portal.clear_lanes(host, across, reach, budget)?;
        portal.probe_rooms(across, lanes, reach, budget, probe)
    }

    /// Host contact bounds the clear opening. Accept the longest contiguous
    /// run of lanes that are clear at all three heights when it spans at
    /// least half the fitted width, and probe rooms inside that run.
    fn clear_lanes(
        &self,
        host: &[Mesh],
        across: [f64; 2],
        [low, high]: [f64; 2],
        budget: &mut usize,
    ) -> Result<[f64; 3], PortalRefusal> {
        let ends = [low - SPATIAL_PROBE_FACE_OFFSET_M, high + SPATIAL_PROBE_FACE_OFFSET_M];
        let (mut start, mut longest, mut current) = (0, 0, 0);
        for (index, &lane) in CLEARANCE_LANES.iter().enumerate() {
            let segments = [-0.25, 0.0, 0.25].into_iter().flat_map(|level| {
                ends.map(|normal| {
                    self.probe_segment(across, lane, normal)
                        .map(|[x, y, z]| [x, y, z + self.height * level])
                })
            });
            if segments.clone().flatten().flatten().any(|value| !value.is_finite()) {
                return Err(PortalRefusal::InvalidPortal);
            }
            match host::require_clearance(host, segments, budget) {
                Ok(()) => current += 1,
                Err(PortalRefusal::BlockedAperture) => current = 0,
                Err(refusal) => return Err(refusal),
            }
            if current > longest {
                (start, longest) = (index + 1 - current, current);
            }
            // The lanes left cannot complete a clear run.
            if longest.max(current + CLEARANCE_LANES.len() - 1 - index) < MIN_CLEAR_LANES {
                return Err(PortalRefusal::BlockedAperture);
            }
        }
        if longest < MIN_CLEAR_LANES {
            return Err(PortalRefusal::BlockedAperture);
        }
        let end = start + longest - 1;
        Ok([start + 1, (start + end) / 2, end - 1].map(|index| CLEARANCE_LANES[index]))
    }

    // Probes stay just past the faces. Searching farther can jump another
    // partition or a gap and pick a different room.
    fn probe_rooms(
        &self,
        across: [f64; 2],
        lanes: [f64; 3],
        [low, high]: [f64; 2],
        budget: &mut usize,
        probe: impl Fn([[f64; 3]; 2], &mut usize) -> Result<PortalSide, PortalRefusal>,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        let side = |normal: f64, budget: &mut usize| {
            let paths = lanes.map(|lane| self.probe_segment(across, lane, normal));
            if paths.iter().flatten().flatten().any(|value| !value.is_finite()) {
                return Err(PortalRefusal::InvalidPortal);
            }
            probe_side(paths, budget, &probe)
        };
        Ok([
            side(low - SPATIAL_PROBE_FACE_OFFSET_M, budget)?,
            side(high + SPATIAL_PROBE_FACE_OFFSET_M, budget)?,
        ])
    }

    /// The unit across axis of a finite portal with a positive size.
    fn unit_across(&self) -> Result<[f64; 2], PortalRefusal> {
        let [x, y] = self.across;
        let length = x.hypot(y);
        if !length.is_finite()
            || length <= f64::EPSILON
            || self.center.iter().any(|value| !value.is_finite())
            || [self.width, self.depth, self.height].iter().any(|value| !value.is_finite() || *value <= 0.0)
        {
            return Err(PortalRefusal::InvalidPortal);
        }
        Ok([x / length, y / length])
    }

    /// From the centre plane to `normal` along the normal at one lane.
    fn probe_segment(&self, across: [f64; 2], lane: f64, normal: f64) -> [[f64; 3]; 2] {
        let along = self.width * lane;
        let start = [
            self.center[0] + across[0] * along,
            self.center[1] + across[1] * along,
            self.center[2],
        ];
        let end = [start[0] - across[1] * normal, start[1] + across[0] * normal, start[2]];
        [start, end]
    }
}

/// Lanes as fractions of the fitted width. The jambs themselves are excluded.
const CLEARANCE_LANES: [f64; 7] = [-0.375, -0.25, -0.125, 0.0, 0.125, 0.25, 0.375];
const ROOM_LANES: [f64; 3] = [CLEARANCE_LANES[1], CLEARANCE_LANES[3], CLEARANCE_LANES[5]];
const MIN_CLEAR_LANES: usize = 5;

fn probe_side(
    paths: [[[f64; 3]; 2]; 3],
    budget: &mut usize,
    probe: &impl Fn([[f64; 3]; 2], &mut usize) -> Result<PortalSide, PortalRefusal>,
) -> Result<PortalSide, PortalRefusal> {
    let mut room = None;
    let mut votes = 0;
    for path in paths {
        match probe(path, budget)? {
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

/// Probe the room at the end of `path`, which starts inside or on `own`. A
/// separate obstacle anywhere along the path (a thin partition flush with
/// the face, say) means the probe found no room. Starting inside `own`
/// catches a partition flush with a face that lies inside the fitted one.
pub fn probe_past_face(
    path: [[f64; 3]; 2],
    own: u32,
    rooms: &SpaceIndex<'_>,
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    // Only a probe that found a room needs the path checked.
    match probe_point_indexed(path[1], rooms, budget)? {
        PortalSide::NoRoom => Ok(PortalSide::NoRoom),
        _ if !rooms.clear_path(path, own, budget)? => Ok(PortalSide::NoRoom),
        side => Ok(side),
    }
}

/// Locate a unique containing room among the supplied candidates.
pub fn probe_point(
    point: [f64; 3],
    rooms: &[(u32, SpaceVolume<'_>)],
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    probe_candidates(point, rooms.iter(), budget)
}

/// Locate a unique containing room within the supplied work budget. Only the
/// rooms whose bounds the index finds around the point are visited.
pub fn probe_point_indexed(
    point: [f64; 3],
    rooms: &SpaceIndex<'_>,
    budget: &mut usize,
) -> Result<PortalSide, PortalRefusal> {
    if point.iter().any(|value| !value.is_finite()) {
        return Err(PortalRefusal::InvalidPortal);
    }
    probe_candidates(point, rooms.candidates(point)?, budget)
}

fn probe_candidates<'a, 'mesh: 'a>(
    point: [f64; 3],
    rooms: impl Iterator<Item = &'a (u32, SpaceVolume<'mesh>)>,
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
