// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Rooms paired across one wall.

use std::collections::BTreeMap;

use ifc_lite_geometry::{
    space_index::SpaceIndex,
    space_portal::{connected_rooms, PortalRefusal, SpacePortal},
    space_volume::{SpaceMembership, SpaceVolume},
    Mesh,
};

use super::SharedWall;
use crate::door_topology::opening_portal;

/// Stations along a wall where the rooms on its two faces are paired.
const MAX_STATION_SPACING_M: f64 = 0.5;
const MAX_STATIONS: usize = 24;
/// A pair seen at one station only could be a room wrapping a wall end.
const MIN_STATION_VOTES: usize = 2;
/// Probes start from the fitted faces. A wall filling less than this share
/// of its fitted box (kinked, V- or L-shaped) has faces far from them.
const MIN_FILL: f64 = 0.5;

/// A wall can separate several rooms along its length, so rooms are paired
/// at each station and every distinct pair is reported once. Three lanes
/// can also find a pair with a narrow overlap between the stations.
pub(super) fn shared_wall(
    wall: u32,
    parts: &[Mesh],
    rooms: &SpaceIndex<'_>,
    budget: &mut usize,
) -> Result<Vec<SharedWall>, PortalRefusal> {
    let [mesh] = parts else { return Ok(Vec::new()) };
    let Some(volume) = SpaceVolume::new(mesh) else {
        return Ok(Vec::new());
    };
    let Some(portal) = opening_portal(parts) else {
        return Ok(Vec::new());
    };
    let material = |lane: f64, budget: &mut usize| -> Result<bool, PortalRefusal> {
        *budget = budget.checked_sub(mesh.indices.len()).ok_or(PortalRefusal::WorkLimit)?;
        Ok(volume.classify(station(&portal, lane)) == SpaceMembership::Inside)
    };

    let mut votes = BTreeMap::new();
    *budget = budget.checked_sub(mesh.indices.len() / 3).ok_or(PortalRefusal::WorkLimit)?;
    if enclosed_volume(mesh) >= MIN_FILL * portal.width * portal.depth * portal.height {
        // Saturating float-to-int cast: a non-finite width clamps to the limits.
        let stations = ((portal.width / MAX_STATION_SPACING_M).ceil() as usize).clamp(3, MAX_STATIONS);
        for index in 0..stations {
            let lane = (index as f64 + 0.5) / stations as f64 - 0.5;
            // Openings leave stations without material; they pair nothing.
            if !material(lane, budget)? {
                continue;
            }
            if let Some(pair) = connected_rooms(portal.probe_wall([lane], mesh, wall, rooms, budget)?) {
                *votes.entry(pair).or_insert(0) += 1;
            }
        }
    }
    // Keep a pair from the three-lane majority even when other pairs
    // occupy enough stations. A narrow overlap can fall between stations.
    let mut has_material = true;
    for lane in [-0.25, 0.0, 0.25] {
        if !material(lane, budget)? {
            has_material = false;
            break;
        }
    }
    if has_material {
        if let Some(pair) = connected_rooms(portal.probe_wall([-0.25, 0.0, 0.25], mesh, wall, rooms, budget)?) {
            votes.insert(pair, MIN_STATION_VOTES);
        }
    }
    Ok(votes
        .into_iter()
        .filter(|&(_, count)| count >= MIN_STATION_VOTES)
        .map(|(spaces, _)| SharedWall { wall, spaces })
        .collect())
}

fn station(portal: &SpacePortal, lane: f64) -> [f64; 3] {
    let mut point = portal.center;
    for (coordinate, direction) in point.iter_mut().zip(portal.across) {
        *coordinate += direction * portal.width * lane;
    }
    point
}

/// Volume enclosed by a closed mesh, in cubic metres.
fn enclosed_volume(mesh: &Mesh) -> f64 {
    let point = |index: u32| -> Option<[f64; 3]> {
        let start = index as usize * 3;
        let xyz = mesh.positions.get(start..start + 3)?;
        Some(std::array::from_fn(|axis| f64::from(xyz[axis])))
    };
    let mut volume = 0.0;
    for face in mesh.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) = (point(face[0]), point(face[1]), point(face[2])) else {
            return 0.0;
        };
        let cross = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
        volume += a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2];
    }
    (volume / 6.0).abs()
}
