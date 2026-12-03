// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Read-only geometry evidence for room connections through hosted doors.

use std::collections::{BTreeMap, BTreeSet};

use ifc_lite_core::{EntityDecoder, IfcType};
use ifc_lite_geometry::{
    space_portal::{connected_rooms, PortalRefusal, PortalSide, SpacePortal},
    space_volume::SpaceVolume,
    Mesh,
};
use serde::Serialize;

use crate::{process, Features, ProcessingRequest, ProcessingSink};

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
    IncompleteSpaceCoverage,
    WorkLimit,
}

#[derive(Debug, Serialize)]
pub struct AuthoredBoundary {
    pub relationship: u32,
    pub space: u32,
}

pub(crate) fn is_space_boundary(keyword: &str) -> bool {
    [
        "IFCRELSPACEBOUNDARY",
        "IFCRELSPACEBOUNDARY1STLEVEL",
        "IFCRELSPACEBOUNDARY2NDLEVEL",
    ]
    .iter()
    .any(|name| keyword.eq_ignore_ascii_case(name))
}

#[doc(hidden)]
#[derive(Default)]
pub struct DoorTopologyInputs {
    spaces: BTreeSet<u32>,
    doors: BTreeMap<u32, BTreeSet<u32>>,
    openings: BTreeSet<u32>,
    hosts: BTreeMap<u32, BTreeSet<u32>>,
    authored: BTreeMap<u32, Vec<AuthoredBoundary>>,
}

impl DoorTopologyInputs {
    pub(crate) fn collect<'a>(
        &mut self,
        jobs: impl Iterator<Item = (u32, &'a IfcType)>,
        fills: &[(u32, usize, usize)],
        voids: &[(u32, usize, usize)],
        decoder: &mut EntityDecoder<'_>,
    ) {
        let mut opening_jobs = BTreeSet::new();
        for (id, kind) in jobs {
            if kind.is_subtype_of(IfcType::IfcSpace) {
                self.spaces.insert(id);
            } else if kind.is_subtype_of(IfcType::IfcDoor) {
                self.doors.entry(id).or_default();
            } else if kind.is_subtype_of(IfcType::IfcOpeningElement) {
                opening_jobs.insert(id);
            }
        }
        for &(id, start, end) in fills {
            if let Ok(relation) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(opening), Some(door)) = (relation.get_ref(4), relation.get_ref(5)) {
                    if let Some(openings) = self.doors.get_mut(&door) {
                        openings.insert(opening);
                    }
                }
            }
        }
        self.openings.extend(
            self.doors
                .values()
                .filter_map(unique_id)
                .filter(|id| opening_jobs.contains(id)),
        );
        for &(id, start, end) in voids {
            if let Ok(relation) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(host), Some(opening)) = (relation.get_ref(4), relation.get_ref(5)) {
                    if self.openings.contains(&opening)
                        && decoder.decode_by_id(host).is_ok_and(|entity| {
                            entity.ifc_type.is_subtype_of(IfcType::IfcElement)
                                && !entity.ifc_type.is_subtype_of(IfcType::IfcFeatureElement)
                        })
                    {
                        self.hosts.entry(opening).or_default().insert(host);
                    }
                }
            }
        }
    }

    pub(crate) fn collect_boundaries(
        &mut self,
        spans: &[crate::prepass::Span],
        decoder: &mut EntityDecoder<'_>,
    ) {
        for &(relationship, start, end) in spans {
            let Ok(boundary) = decoder.decode_at_with_id(relationship, start, end) else {
                continue;
            };
            let (Some(space), Some(door)) = (boundary.get_ref(4), boundary.get_ref(5)) else {
                continue;
            };
            if self.spaces.contains(&space) && self.doors.contains_key(&door) {
                self.authored
                    .entry(door)
                    .or_default()
                    .push(AuthoredBoundary {
                        relationship,
                        space,
                    });
            }
        }
        for boundaries in self.authored.values_mut() {
            boundaries.sort_unstable_by_key(|boundary| boundary.relationship);
        }
    }

    pub(crate) fn needs_mesh(&self, id: u32) -> bool {
        self.spaces.contains(&id) || self.openings.contains(&id)
    }
}

impl ProcessingSink for DoorTopologyInputs {
    fn on_door_topology_inputs(&mut self, inputs: Self) {
        *self = inputs;
    }
}

/// Analyze using the canonical processing pass. The triangle budget applies
/// across all door probes, in ascending EXPRESS ID order.
pub fn analyze_door_topology(content: &[u8], mut triangle_budget: usize) -> DoorTopology {
    let mut inputs = DoorTopologyInputs::default();
    let mut request = ProcessingRequest::default()
        .features(
            Features::default()
                .properties(false)
                .presentation_layers(false),
        )
        .retain_meshes(true);
    request.door_topology = true;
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
    for &id in &spaces {
        if let Some(solid) = unique_mesh(meshes.get(&id)).and_then(SpaceVolume::new) {
            rooms.push((id, solid));
        } else {
            unavailable_spaces.push(id);
        }
    }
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
            if host.is_none() {
                evidence.status = DoorStatus::MissingUniqueHost;
                return evidence;
            }
            let portal = meshes.get(&opening).and_then(|parts| opening_portal(parts));
            evidence.status = DoorStatus::UnusableOpening;
            if let Some(portal) = portal {
                evidence.status = if unavailable_spaces.is_empty() {
                    evaluate(portal, &rooms, &mut triangle_budget, &mut evidence)
                } else {
                    DoorStatus::IncompleteSpaceCoverage
                };
            }
            evidence.routing_eligible = evidence.routing_spaces().is_some();
            evidence
        })
        .collect();
    DoorTopology {
        spaces,
        doors,
        unavailable_spaces,
    }
}

fn evaluate(
    portal: SpacePortal,
    rooms: &[(u32, SpaceVolume<'_>)],
    budget: &mut usize,
    evidence: &mut DoorEvidence,
) -> DoorStatus {
    match portal.probe(rooms, budget) {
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

fn unique_id(ids: &BTreeSet<u32>) -> Option<u32> {
    if ids.len() == 1 {
        ids.first().copied()
    } else {
        None
    }
}

fn unique_mesh(meshes: Option<&Vec<Mesh>>) -> Option<&Mesh> {
    match meshes?.as_slice() {
        [mesh] => Some(mesh),
        _ => None,
    }
}

fn opening_portal(parts: &[Mesh]) -> Option<SpacePortal> {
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
    let mut count = 0;
    let mut sum = [0.; 2];
    for point in points() {
        if point.iter().any(|value| !value.is_finite()) {
            return None;
        }
        count += 1;
        sum[0] += point[0];
        sum[1] += point[1];
    }
    if count == 0 {
        return None;
    }

    let mean = sum.map(|value| value / f64::from(count));
    let (xx, xy, yy) = points().fold((0., 0., 0.), |(xx, xy, yy), p| {
        let x = p[0] - mean[0];
        let y = p[1] - mean[1];
        (xx + x * x, xy + x * y, yy + y * y)
    });
    let angle = 0.5 * (2. * xy).atan2(xx - yy);
    let (sin, cos) = angle.sin_cos();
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
    if width < 1.25 * depth || depth < 0.01 || height < 0.01 {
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
    })
}
