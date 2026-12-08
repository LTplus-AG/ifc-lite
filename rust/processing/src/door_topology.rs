// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Read-only geometry evidence for room connections through hosted doors.

use std::{borrow::Cow, collections::BTreeMap};
use ifc_lite_geometry::{
    space_index::SpaceIndex,
    space_portal::{connected_rooms, PortalRefusal, PortalSide, SpacePortal},
    space_volume::SpaceVolume,
    Mesh,
};
use serde::Serialize;

use crate::scan_segmentation::extent::{convex_hull, min_area_rectangle};
use crate::spatial_topology::SpatialTopology;
use crate::{process, Features, ProcessingRequest};

#[derive(Debug, Serialize)]
pub struct DoorTopology {
    pub spaces: Vec<u32>,
    pub doors: Vec<DoorEvidence>,
    pub unavailable_spaces: Vec<u32>,
}

#[derive(Debug, Serialize)]
pub struct DoorEvidence {
    pub door: u32,
    pub opening: Option<u32>,
    pub routing_eligible: bool,
    pub authored_boundaries: Vec<AuthoredBoundary>,
    pub host: Option<u32>,
    pub spaces: Option<[u32; 2]>,
    pub sides: Option<[Option<u32>; 2]>,
    pub status: DoorStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DoorStatus {
    Connected,
    Unresolved,
    Ambiguous,
    MissingUniqueOpening,
    MissingUniqueHost,
    UnusableOpening,
    BlockedAperture,
    UnavailableHostGeometry,
    IncompleteSpaceCoverage,
    WorkLimit,
}

#[derive(Debug, Serialize)]
pub struct AuthoredBoundary {
    pub relationship: u32,
    pub space: u32,
}

#[path = "door_topology_inputs.rs"]
mod inputs;
pub use inputs::DoorTopologyInputs;
use inputs::unique_id;

/// Analyze using the canonical processing pass. Host vertex visits and probe
/// triangle tests share one budget across doors, in ascending EXPRESS ID order.
pub fn analyze_door_topology(content: &[u8], triangle_budget: usize) -> DoorTopology {
    analyze_topology(content, triangle_budget, false).doors
}

pub(crate) fn analyze_topology(
    content: &[u8],
    mut triangle_budget: usize,
    spatial: bool,
) -> SpatialTopology {
    let mut inputs = DoorTopologyInputs::default();
    let mut request = ProcessingRequest::default()
        .features(
            Features::default()
                .properties(false)
                .presentation_layers(false),
        )
        .retain_meshes(true);
    request.door_topology = true;
    request.spatial_topology = spatial;
    let result = process(content, &request, &mut inputs);

    let mut meshes = BTreeMap::new();
    for part in result.meshes {
        let entry = meshes.entry(part.express_id).or_insert_with(Vec::new);
        entry.push(Mesh {
            positions: part.positions,
            indices: part.indices,
            origin: part.origin,
            ..Mesh::default()
        });
    }
    let mut rooms = Vec::new();
    let mut unavailable_spaces = Vec::new();
    let spaces: Vec<_> = inputs.spaces.into_iter().collect();
    let bodies: Vec<_> = spaces.iter().map(|id| space_body(meshes.get(id))).collect();
    for (&id, body) in spaces.iter().zip(&bodies) {
        if let Some(solid) = body.as_deref().and_then(SpaceVolume::new) {
            rooms.push((id, solid));
        } else {
            unavailable_spaces.push(id);
        }
    }
    let walls = inputs.separators.iter().filter_map(|&id| Some((id, meshes.get(&id)?.as_slice())));
    let landing_finishes = (spatial && !inputs.finish_walls.is_empty()).then(|| {
        SpaceIndex::with_obstacles(Vec::new(), walls.clone().filter(|(id, _)| inputs.finish_walls.contains(id)))
    });
    let rooms = SpaceIndex::with_obstacles(rooms, walls.filter(|(id, _)| !inputs.finish_walls.contains(id)));
    let doors = inputs
        .doors
        .into_iter()
        .map(|(door, openings)| {
            let opening = unique_id(&openings);
            let host = opening
                .and_then(|id| inputs.hosts.get(&id))
                .and_then(unique_id);
            let mut evidence = DoorEvidence {
                door,
                opening,
                routing_eligible: false,
                authored_boundaries: inputs.authored.remove(&door).unwrap_or_default(),
                host,
                spaces: None,
                sides: None,
                status: DoorStatus::MissingUniqueOpening,
            };
            let Some(opening) = opening else {
                return evidence;
            };
            let Some(host) = host else {
                evidence.status = DoorStatus::MissingUniqueHost;
                return evidence;
            };
            if inputs.recesses.contains(&opening) {
                evidence.status = DoorStatus::BlockedAperture;
                return evidence;
            }
            let portal = meshes.get(&opening).and_then(|parts| opening_portal(parts));
            evidence.status = DoorStatus::UnusableOpening;
            if let Some(portal) = portal {
                evidence.status = if unavailable_spaces.is_empty() {
                    let host_parts = meshes.get(&host).map_or(&[][..], Vec::as_slice);
                    evaluate(portal, host, host_parts, &rooms, &mut triangle_budget, &mut evidence)
                } else {
                    DoorStatus::IncompleteSpaceCoverage
                };
            }
            evidence.routing_eligible = evidence.routing_spaces().is_some();
            evidence
        })
        .collect();
    let doors = DoorTopology {
        spaces,
        doors,
        unavailable_spaces,
    };
    let unavailable = crate::spatial_topology::unavailable_regions(&doors.unavailable_spaces, &meshes);
    let evidence = crate::spatial_topology::analyze_products(
        inputs.products,
        &meshes,
        &rooms,
        landing_finishes.as_ref(),
        unavailable.as_deref(),
        &mut triangle_budget,
    );
    // A door that stopped at the work limit also makes the graph partial,
    // even when every later product finished within the remaining budget.
    let work_limit_reached = evidence.work_limit_reached || doors.work_limit_reached();
    SpatialTopology {
        doors,
        occupancy: evidence.occupancy,
        shared_walls: evidence.shared_walls,
        circulation: evidence.circulation,
        work_limit_reached,
    }
}

fn evaluate(
    portal: SpacePortal,
    host_id: u32,
    host: &[Mesh],
    rooms: &SpaceIndex<'_>,
    budget: &mut usize,
    evidence: &mut DoorEvidence,
) -> DoorStatus {
    match portal.probe_through_host_indexed(host_id, host, rooms, budget) {
        Err(PortalRefusal::BlockedAperture) => DoorStatus::BlockedAperture,
        Err(PortalRefusal::UnavailableHostGeometry) => DoorStatus::UnavailableHostGeometry,
        Err(PortalRefusal::WorkLimit) => DoorStatus::WorkLimit,
        Err(PortalRefusal::InvalidPortal) => DoorStatus::UnusableOpening,
        Ok(sides) => {
            evidence.sides = Some(sides.map(|side| match side {
                PortalSide::Room(id) => Some(id),
                PortalSide::NoRoom | PortalSide::Ambiguous => None,
            }));
            evidence.spaces = connected_rooms(sides);
            if evidence.spaces.is_some() {
                DoorStatus::Connected
            } else if sides.contains(&PortalSide::Ambiguous) {
                DoorStatus::Ambiguous
            } else {
                DoorStatus::Unresolved
            }
        }
    }
}

/// One body per space. A body split into several render meshes (by an
/// indexed colour map, say) is joined into one buffer; vertices are not
/// shared, and `SpaceVolume::new` still requires the joined body to close.
fn space_body(parts: Option<&Vec<Mesh>>) -> Option<Cow<'_, Mesh>> {
    match parts?.as_slice() {
        [] => None,
        [mesh] => Some(Cow::Borrowed(mesh)),
        parts => {
            // An index past its own part must not land in the next one.
            let vertices = |part: &Mesh| part.positions.len() / 3;
            let in_range = parts.iter().all(|part| {
                part.positions.len() % 3 == 0 && part.indices.iter().all(|&index| (index as usize) < vertices(part))
            });
            u32::try_from(parts.iter().map(vertices).sum::<usize>()).ok().filter(|_| in_range)?;
            let mut body = Mesh::default();
            body.merge_all(parts);
            Some(Cow::Owned(body))
        }
    }
}

/// A door-shaped plan fit: the width must clearly exceed the depth.
pub(crate) fn opening_portal(parts: &[Mesh]) -> Option<SpacePortal> {
    plan_fit(parts).filter(|fit| fit.width >= 1.25 * fit.depth)
}

/// Plan rectangle with `across` along its longer side, and its height.
pub(crate) fn plan_fit(parts: &[Mesh]) -> Option<SpacePortal> {
    let origin = parts.first()?.origin;
    // Express each part in the first part's frame before fitting the opening.
    let points = || {
        parts.iter().flat_map(|part| {
            let offset: [f64; 3] = std::array::from_fn(|axis| part.origin[axis] - origin[axis]);
            part.positions.chunks_exact(3).map(move |xyz| {
                std::array::from_fn::<_, 3, _>(|axis| f64::from(xyz[axis]) + offset[axis])
            })
        })
    };
    let plan: Vec<_> = points()
        .map(|point| point.iter().all(|value| value.is_finite()).then_some([point[0], point[1]]))
        .collect::<Option<_>>()?;
    if plan.is_empty() {
        return None;
    }
    // The minimum-area plan rectangle depends only on the hull, so a finely
    // subdivided face cannot outvote the corners and turn the fit.
    let hull = convex_hull(plan);
    let ([mut cos, mut sin], [along, across]) = min_area_rectangle(&hull);
    if along < across {
        [cos, sin] = [-sin, cos];
    }
    // Keep the width axis in the half-plane the earlier fit used, so the
    // side order of a plain box is unchanged.
    if cos < -1e-6 || (cos.abs() <= 1e-6 && sin < 0.) {
        [cos, sin] = [-cos, -sin];
    }
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for [x, y, z] in points() {
        let projected = [cos * x + sin * y, -sin * x + cos * y, z];
        for axis in 0..3 {
            low[axis] = low[axis].min(projected[axis]);
            high[axis] = high[axis].max(projected[axis]);
        }
    }
    let [width, depth, height] = std::array::from_fn(|i| high[i] - low[i]);
    if depth < 0.01 || height < 0.01 {
        return None;
    }
    let [x, y, z] = std::array::from_fn(|i| (high[i] + low[i]) / 2.);
    Some(SpacePortal {
        center: [
            origin[0] + cos * x - sin * y,
            origin[1] + sin * x + cos * y,
            origin[2] + z,
        ],
        across: [cos, sin],
        width,
        depth,
        height,
    })
}
