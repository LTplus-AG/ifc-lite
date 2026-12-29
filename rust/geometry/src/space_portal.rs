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

    /// Probe beyond the actual wall faces along these lanes. The caller
    /// confirms that the centre of each lane lies inside the wall.
    pub fn probe_wall<const N: usize>(
        &self,
        lanes: [f64; N],
        wall: &Mesh,
        own: u32,
        rooms: &SpaceIndex<'_>,
        budget: &mut usize,
    ) -> Result<[PortalSide; 2], PortalRefusal> {
        let across = self.unit_across()?;
        let reach = self.depth / 2.0 + SPATIAL_PROBE_FACE_OFFSET_M;
        let side = |sign: f64, budget: &mut usize| {
            // A non-finite lane refuses here as in `probe_rooms` (#14048),
            // rather than missing every wall face and reading as no room.
            probe_side(
                finite_paths(lanes.map(|lane| self.probe_segment(across, lane, sign * reach)))?,
                budget,
                &|path, budget| {
                    let Some(mut end) = host::wall_face(path, wall, budget)? else {
                        return Ok(PortalSide::NoRoom);
                    };
                    end[0] -= across[1] * sign * SPATIAL_PROBE_FACE_OFFSET_M;
                    end[1] += across[0] * sign * SPATIAL_PROBE_FACE_OFFSET_M;
                    probe_past_face([path[0], end], own, rooms, budget)
                },
            )
        };
        Ok([side(-1.0, budget)?, side(1.0, budget)?])
    }

    /// Measure the contiguous clear width at three heights in the host's net mesh.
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
        let Some([low, high]) = host::aperture_faces(host, self, across, budget)? else {
            // The aperture can be a Reference shape authored against an
            // uncut wall. A blocked interval can rule out the opening even
            // when there are no jambs to locate the room samples.
            let reach = self.depth / 2.0 + SPATIAL_PROBE_FACE_OFFSET_M;
            host::clear_lanes(host, self, across, [-reach, reach], budget)?;
            return Err(PortalRefusal::UnavailableHostGeometry);
        };
        // Clear from the middle of the measured faces, since the cutter's own
        // centre can lie outside the host.
        let middle = (low + high) / 2.0;
        let mut portal = *self;
        portal.center[0] -= across[1] * middle;
        portal.center[1] += across[0] * middle;
        let reach = [low - middle, high - middle];
        let lanes = host::clear_lanes(
            host,
            &portal,
            across,
            [reach[0] - SPATIAL_PROBE_FACE_OFFSET_M, reach[1] + SPATIAL_PROBE_FACE_OFFSET_M],
            budget,
        )?;
        portal.probe_rooms(across, lanes, reach, budget, probe)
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
            let paths = finite_paths(lanes.map(|lane| self.probe_segment(across, lane, normal)))?;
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

const ROOM_LANES: [f64; 3] = [-0.25, 0.0, 0.25];

/// Probe paths with every coordinate finite, or `InvalidPortal`.
fn finite_paths<const N: usize>(paths: [[[f64; 3]; 2]; N]) -> Result<[[[f64; 3]; 2]; N], PortalRefusal> {
    if paths.iter().flatten().flatten().all(|value| value.is_finite()) {
        Ok(paths)
    } else {
        Err(PortalRefusal::InvalidPortal)
    }
}

fn probe_side<const N: usize>(
    paths: [[[f64; 3]; 2]; N],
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
        Some(id) if votes > N / 2 => PortalSide::Room(id),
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
    let candidates = rooms.candidates(point, budget)?;
    probe_candidates(point, candidates, budget)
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
