// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometric evidence for space occupancy, wall adjacency and circulation.

use std::collections::BTreeMap;

use ifc_lite_core::IfcType;
use ifc_lite_geometry::{
    space_index::SpaceIndex,
    space_portal::{connected_rooms, probe_point, PortalRefusal, PortalSide},
    space_volume::{SpaceMembership, SpaceVolume},
    Mesh,
};
use serde::Serialize;

use crate::door_topology::{analyze_topology, opening_portal, DoorTopology};

#[path = "spatial_run.rs"]
mod spatial_run;

#[derive(Debug, Serialize)]
pub struct SpatialTopology {
    pub doors: DoorTopology,
    pub occupancy: Vec<OccupancyEvidence>,
    pub shared_walls: Vec<SharedWall>,
    pub circulation: Vec<Circulation>,
    pub work_limit_reached: bool,
}

#[derive(Debug, Serialize)]
pub struct OccupancyEvidence {
    pub element: u32,
    pub space: u32,
    pub samples_inside: usize,
    pub samples_tested: usize,
}

#[derive(Debug, Serialize)]
pub struct SharedWall {
    pub wall: u32,
    pub spaces: [u32; 2],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CirculationKind {
    Stair,
    Ramp,
}

#[derive(Debug, Serialize)]
pub struct Circulation {
    pub element: u32,
    pub kind: CirculationKind,
    pub lower_space: Option<u32>,
    pub upper_space: Option<u32>,
}

#[derive(Clone, Copy)]
pub(crate) enum ProductKind {
    Occupant,
    Wall,
    Circulation(CirculationKind),
}

impl ProductKind {
    pub(crate) fn from_ifc_type(kind: &IfcType) -> Option<Self> {
        if kind.is_subtype_of(IfcType::IfcWall) {
            Some(Self::Wall)
        } else if matches!(kind, IfcType::IfcStair | IfcType::IfcStairFlight) {
            Some(Self::Circulation(CirculationKind::Stair))
        } else if matches!(kind, IfcType::IfcRamp | IfcType::IfcRampFlight) {
            Some(Self::Circulation(CirculationKind::Ramp))
        } else if kind.is_subtype_of(IfcType::IfcElement)
            && !kind.is_subtype_of(IfcType::IfcFeatureElement)
        {
            Some(Self::Occupant)
        } else {
            None
        }
    }
}

/// Evaluate space relationships over a single canonical STEP geometry pass.
/// The work limit covers room classification probes and stair and ramp section slicing.
pub fn analyze_spatial_topology(content: &[u8], triangle_budget: usize) -> SpatialTopology {
    analyze_topology(content, triangle_budget, true)
}

#[derive(Default)]
pub(crate) struct ProductEvidence {
    pub occupancy: Vec<OccupancyEvidence>,
    pub shared_walls: Vec<SharedWall>,
    pub circulation: Vec<Circulation>,
    pub work_limit_reached: bool,
}

type Rooms<'a> = SpaceIndex<'a>;

/// World bounds of space bodies that cannot classify points.
pub(crate) type Region = [[f64; 3]; 2];

/// Slack around a stair or ramp body that covers its landing probes, which
/// sit just past the run ends and a quarter metre above them.
const CIRCULATION_PROBE_REACH_M: f64 = 0.5;

/// The bounds of each unavailable space, or `None` when one of them has no
/// geometry at all, so its location is unknown.
pub(crate) fn unavailable_regions(
    spaces: &[u32],
    meshes: &BTreeMap<u32, Vec<Mesh>>,
) -> Option<Vec<Region>> {
    spaces
        .iter()
        .map(|id| world_bounds(meshes.get(id).map(Vec::as_slice).unwrap_or_default()))
        .collect()
}

fn world_bounds(parts: &[Mesh]) -> Option<Region> {
    let mut bounds = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
    for mesh in parts {
        for xyz in mesh.positions.chunks_exact(3) {
            for axis in 0..3 {
                let value = f64::from(xyz[axis]) + mesh.origin[axis];
                if value.is_finite() {
                    bounds[0][axis] = bounds[0][axis].min(value);
                    bounds[1][axis] = bounds[1][axis].max(value);
                }
            }
        }
    }
    (0..3).all(|axis| bounds[0][axis] <= bounds[1][axis]).then_some(bounds)
}

/// A landing next to an unavailable space could belong to it, so the stair
/// or ramp keeps no endpoints there. Unrelated unavailable spaces elsewhere
/// do not affect it; one with unknown location affects every run.
fn near_unavailable(parts: &[Mesh], unavailable: Option<&[Region]>) -> bool {
    let Some(regions) = unavailable else {
        return true;
    };
    let Some([low, high]) = world_bounds(parts) else {
        return !regions.is_empty();
    };
    regions.iter().any(|[a, b]| {
        (0..3).all(|axis| {
            low[axis] - CIRCULATION_PROBE_REACH_M <= b[axis]
                && a[axis] <= high[axis] + CIRCULATION_PROBE_REACH_M
        })
    })
}

pub(crate) fn analyze_products(
    products: BTreeMap<u32, ProductKind>,
    meshes: &BTreeMap<u32, Vec<Mesh>>,
    rooms: &Rooms<'_>,
    unavailable: Option<&[Region]>,
    budget: &mut usize,
) -> ProductEvidence {
    let mut result = ProductEvidence::default();
    let mut products: Vec<_> = products.into_iter().collect();
    products.sort_unstable_by_key(|&(id, kind)| {
        (
            match kind {
                ProductKind::Circulation(_) => 0,
                ProductKind::Wall => 1,
                ProductKind::Occupant => 2,
            },
            id,
        )
    });
    for (id, kind) in products {
        let parts = meshes.get(&id).map(Vec::as_slice).unwrap_or_default();
        let evidence = match kind {
            ProductKind::Occupant => {
                occupancy(id, parts, rooms, budget).map(|rows| result.occupancy.extend(rows))
            }
            ProductKind::Wall => {
                shared_wall(id, parts, rooms, budget).map(|row| result.shared_walls.extend(row))
            }
            ProductKind::Circulation(kind) => circulation(id, kind, parts, rooms, budget).map(|mut row| {
                if near_unavailable(parts, unavailable) {
                    [row.lower_space, row.upper_space] = [None, None];
                }
                result.circulation.push(row)
            }),
        };
        if evidence == Err(PortalRefusal::WorkLimit) {
            result.work_limit_reached = true;
            break;
        }
    }
    result
}

fn occupancy(
    element: u32,
    parts: &[Mesh],
    rooms: &Rooms<'_>,
    budget: &mut usize,
) -> Result<Vec<OccupancyEvidence>, PortalRefusal> {
    let total: usize = parts.iter().map(|mesh| mesh.indices.len() / 3).sum();
    let stride = total.div_ceil(256).max(1);
    let mut counts = BTreeMap::new();
    let mut samples_tested = 0;
    for (mesh, face) in parts
        .iter()
        .flat_map(|mesh| mesh.indices.chunks_exact(3).map(move |face| (mesh, face)))
        .step_by(stride)
    {
        let mut point = mesh.origin;
        for &index in face {
            let start = index as usize * 3;
            let Some(vertex) = mesh.positions.get(start..start + 3) else {
                return Ok(Vec::new());
            };
            for axis in 0..3 {
                point[axis] += f64::from(vertex[axis]) / 3.0;
            }
        }
        samples_tested += 1;
        if let PortalSide::Room(space) = probe_point(point, rooms, budget)? {
            *counts.entry(space).or_insert(0) += 1;
        }
    }
    Ok(counts
        .into_iter()
        .map(|(space, samples_inside)| OccupancyEvidence {
            element,
            space,
            samples_inside,
            samples_tested,
        })
        .collect())
}

fn shared_wall(
    wall: u32,
    parts: &[Mesh],
    rooms: &Rooms<'_>,
    budget: &mut usize,
) -> Result<Option<SharedWall>, PortalRefusal> {
    let [mesh] = parts else { return Ok(None) };
    let Some(volume) = SpaceVolume::new(mesh) else {
        return Ok(None);
    };
    let Some(portal) = opening_portal(parts) else {
        return Ok(None);
    };

    // A plan fit can span an empty part of a curved or segmented wall.
    // Require material at the center of all three cross sections.
    for lane in [-0.25, 0.0, 0.25] {
        let distance = portal.width * lane;
        let mut point = portal.center;
        for (coordinate, direction) in point.iter_mut().zip(portal.across) {
            *coordinate += direction * distance;
        }
        let triangle_tests = mesh.indices.len();
        *budget = budget
            .checked_sub(triangle_tests)
            .ok_or(PortalRefusal::WorkLimit)?;
        if volume.classify(point) != SpaceMembership::Inside {
            return Ok(None);
        }
    }

    Ok(connected_rooms(portal.probe(rooms, budget)?).map(|spaces| SharedWall { wall, spaces }))
}

fn circulation(
    element: u32,
    kind: CirculationKind,
    parts: &[Mesh],
    rooms: &Rooms<'_>,
    budget: &mut usize,
) -> Result<Circulation, PortalRefusal> {
    let mut result = Circulation {
        element,
        kind,
        lower_space: None,
        upper_space: None,
    };
    let Some((portal, heights)) = spatial_run::rising_run(parts, budget)? else {
        return Ok(result);
    };

    let mut ends = [None; 2];
    for (index, sign) in [-1.0, 1.0].into_iter().enumerate() {
        let along = sign * (portal.width / 2.0 + 0.05);
        let mut sides = [PortalSide::NoRoom; 3];
        for (lane, side) in [-0.25, 0.0, 0.25].into_iter().zip(&mut sides) {
            let across = lane * portal.depth;
            let [x, y] = portal.across;
            *side = probe_point(
                [
                    portal.center[0] + along * x - across * y,
                    portal.center[1] + along * y + across * x,
                    heights[index] + 0.25,
                ],
                rooms,
                budget,
            )?;
        }
        if let [PortalSide::Room(a), PortalSide::Room(b), PortalSide::Room(c)] = sides {
            if a == b && b == c {
                ends[index] = Some(a);
            }
        }
    }
    [result.lower_space, result.upper_space] = if heights[0] < heights[1] {
        ends
    } else {
        [ends[1], ends[0]]
    };
    Ok(result)
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum SpatialRoute {
    Found {
        status: &'static str,
        spaces: Vec<u32>,
        connectors: Vec<u32>,
        work_limit_reached: bool,
    },
    Unresolved(crate::topology_route::TopologyRoute),
}

impl SpatialTopology {
    /// Find a minimum-connector route through hosted doors, stairs and ramps.
    pub fn route(&self, from: u32, to: u32) -> SpatialRoute {
        use crate::topology_route::{shortest_path, TopologyRoute};
        if let Some(error) = self.doors.endpoint_error(from, to) {
            return SpatialRoute::Unresolved(error);
        }
        let vertical = self.circulation.iter().filter_map(|row| {
            let lower = row.lower_space?;
            let upper = row.upper_space?;
            (lower != upper).then_some((row.element, [lower, upper]))
        });
        shortest_path(from, to, self.doors.connections().chain(vertical)).map_or(
            SpatialRoute::Unresolved(TopologyRoute::NoKnownRoute {
                work_limit_reached: self.work_limit_reached,
            }),
            |(spaces, connectors)| SpatialRoute::Found {
                status: "found",
                spaces,
                connectors,
                work_limit_reached: self.work_limit_reached,
            },
        )
    }
}

#[cfg(test)]
#[path = "spatial_topology_tests.rs"]
mod tests;
